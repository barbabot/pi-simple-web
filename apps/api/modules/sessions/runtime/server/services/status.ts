import type { AgentSession, SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent'
import type { SessionStatus } from '@pi-simple-web/shared/sessions/types/sessions'
import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { calculateContextTokens, estimateTokens, getAgentDir, ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent'

import { createVersionedCache } from './versioned-cache.ts'

const exec = promisify(execFile)
const workspaces = createVersionedCache<Pick<SessionStatus, 'workspace' | 'gitBranch'>>(64, 64 * 1024, 5000)
const compactionSettings = createVersionedCache<boolean>(64, 64, 5000)
const runtimes = createVersionedCache<ModelRuntime>(4, 4, 60_000)
type UsageTotals = Pick<SessionStatus, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cacheHitRate' | 'cost'>
const usageTotals = new WeakMap<SessionManager, { count: number, last: ReturnType<SessionManager['getEntries']>[number] | undefined, totals: UsageTotals }>()

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

async function resolveGitDirs(cwd: string): Promise<{ gitDir: string, commonDir: string } | null> {
  let current = resolve(cwd)
  while (true) {
    const dotGit = join(current, '.git')
    try {
      const info = await stat(dotGit)
      if (info.isDirectory())
        return { gitDir: dotGit, commonDir: dotGit }
      if (info.isFile()) {
        const content = await readFile(dotGit, 'utf8')
        const firstLine = content.split(/\r?\n/, 1)[0] ?? ''
        if (!firstLine.startsWith('gitdir:'))
          return null
        const target = firstLine.slice('gitdir:'.length).trim()
        if (!target)
          return null
        const gitDir = resolve(current, target)
        let commonDir = gitDir
        try {
          const commonContent = (await readFile(join(gitDir, 'commondir'), 'utf8')).trim()
          if (commonContent)
            commonDir = resolve(gitDir, commonContent)
        }
        catch { /* Regular submodule/gitfile without separate commondir. */ }
        return { gitDir, commonDir }
      }
    }
    catch { /* No .git entry at this level; walk up. */ }
    const parent = dirname(current)
    if (parent === current)
      return null
    current = parent
  }
}

async function refExists(commonDir: string, fullRef: string): Promise<boolean> {
  if (!fullRef.includes('..') && !fullRef.includes('\0')) {
    try {
      const refStat = await stat(join(commonDir, fullRef))
      if (refStat.isFile())
        return true
    }
    catch { /* May live in packed-refs instead of a loose ref file. */ }
  }
  try {
    const packed = await readFile(join(commonDir, 'packed-refs'), 'utf8')
    const suffix = ` ${fullRef}`
    let start = 0
    while (start < packed.length) {
      let end = packed.indexOf('\n', start)
      if (end === -1)
        end = packed.length
      const lineEnd = end > start && packed.charCodeAt(end - 1) === 13 ? end - 1 : end
      if (lineEnd > start && packed.charCodeAt(start) !== 35 && packed.charCodeAt(start) !== 94) {
        if (lineEnd - start > suffix.length && packed.slice(lineEnd - suffix.length, lineEnd) === suffix)
          return true
      }
      start = end + 1
    }
  }
  catch { /* No packed-refs file. */ }
  return false
}

async function readGitBranchFast(cwd: string): Promise<string | null | undefined> {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE)
    return undefined
  const dirs = await resolveGitDirs(cwd)
  if (!dirs)
    return null
  try {
    const head = (await readFile(join(dirs.gitDir, 'HEAD'), 'utf8')).trim()
    if (head.startsWith('ref: refs/heads/')) {
      const branch = head.slice('ref: refs/heads/'.length).trim()
      if (branch && await refExists(dirs.commonDir, `refs/heads/${branch}`))
        return branch
      return undefined
    }
    if (/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(head))
      return 'HEAD'
  }
  catch { /* Defer to git on unreadable HEAD. */ }
  return undefined
}

export async function workspaceStatus(cwd: string): Promise<Pick<SessionStatus, 'workspace' | 'gitBranch'>> {
  return workspaces.get(cwd, '', 1024, () => readWorkspaceStatus(cwd))
}

async function readWorkspaceStatus(cwd: string): Promise<Pick<SessionStatus, 'workspace' | 'gitBranch'>> {
  const path = relative(homedir(), cwd)
  const workspace = !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`)
    ? path ? `~${sep}${path}` : '~'
    : cwd
  let gitBranch: string | null = null
  try {
    const dirInfo = await stat(cwd)
    if (!dirInfo.isDirectory())
      return { workspace, gitBranch: null }
    const fastBranch = await readGitBranchFast(cwd)
    if (fastBranch !== undefined)
      return { workspace, gitBranch: fastBranch }
    const { stdout } = await exec('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 1000, maxBuffer: 4096 })
    gitBranch = stdout.trim() || null
  }
  catch { /* Missing workspaces, git, or repositories are valid for browsing. */ }
  return { workspace, gitBranch }
}

export async function statusEnvironment(cwd: string) {
  const settingsKey = `${getAgentDir()}\0${cwd}`
  const [workspace, autoCompaction] = await Promise.all([
    workspaceStatus(cwd),
    compactionSettings.get(settingsKey, '', 1, async () => SettingsManager.create(cwd).getCompactionEnabled()),
  ])
  return { ...workspace, autoCompaction }
}

// Match Pi's footer: billing totals include every branch and pre-compaction history.
export function sessionUsage(manager: SessionManager): UsageTotals {
  const cached = usageTotals.get(manager)
  if (cached && cached.count === manager.getEntryCount() && (!cached.last || manager.getEntry(cached.last.id) === cached.last))
    return { ...cached.totals }
  const entries = manager.getEntries()
  // Persisted entries are immutable and append-only during a run. Branch moves
  // don't affect billing totals; reload/truncation falls back to a full sum.
  const reusable = cached && cached.count <= entries.length && (cached.count === 0 || entries[cached.count - 1] === cached.last)
  const totals: UsageTotals = reusable ? { ...cached.totals } : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheHitRate: null, cost: 0 }
  for (let index = reusable ? cached.count : 0; index < entries.length; index++) {
    const entry = entries[index]!
    const usage = entry.type === 'usage' || entry.type === 'compaction' || entry.type === 'branch_summary'
      ? entry.usage
      : entry.type === 'message' && (entry.message.role === 'assistant' || entry.message.role === 'toolResult')
        ? entry.message.usage
        : undefined
    if (!usage)
      continue
    const input = finiteOrZero(usage.input)
    const output = finiteOrZero(usage.output)
    const cacheRead = finiteOrZero(usage.cacheRead)
    const cacheWrite = finiteOrZero(usage.cacheWrite)
    totals.input += input
    totals.output += output
    totals.cacheRead += cacheRead
    totals.cacheWrite += cacheWrite
    totals.cost += finiteOrZero(usage.cost?.total)
    if (entry.type === 'message' && entry.message.role === 'assistant') {
      const prompt = input + cacheRead + cacheWrite
      totals.cacheHitRate = prompt > 0 ? cacheRead / prompt * 100 : null
    }
  }
  usageTotals.set(manager, { count: entries.length, last: entries.at(-1), totals: { ...totals } })
  return totals
}

export function recordedContext(manager: SessionManager, contextWindow: number, precomputedBranch?: SessionEntry[]): SessionStatus['context'] {
  if (contextWindow <= 0)
    return null
  const branch = precomputedBranch ?? manager.getBranch()
  const projection = manager.buildSessionProjection()
  const invalidation = branch.findLastIndex(entry => entry.type === 'compaction' || entry.type === 'context_edit')
  let branchIndexes: Map<string, number> | undefined
  if (invalidation >= 0) {
    branchIndexes = new Map()
    for (let index = 0; index < branch.length; index++)
      branchIndexes.set(branch[index]!.id, index)
  }
  // Trust only a projected, successful response after the most recent context change.
  for (let i = projection.entries.length - 1; i >= 0; i--) {
    const entry = projection.entries[i]!
    const assistant = entry.messages.find(message => message.role === 'assistant'
      && message.stopReason !== 'error' && message.stopReason !== 'aborted'
      && message.usage && calculateContextTokens(message.usage) > 0)
    if (assistant?.role !== 'assistant')
      continue
    if (branchIndexes && (branchIndexes.get(entry.sourceEntry.id) ?? -1) <= invalidation)
      break
    let trailingTokens = 0
    for (let j = i + 1; j < projection.entries.length; j++) {
      for (const message of projection.entries[j]!.messages)
        trailingTokens += estimateTokens(message)
    }
    const tokens = calculateContextTokens(assistant.usage) + trailingTokens
    return { tokens, contextWindow, percent: tokens / contextWindow * 100 }
  }
  return { tokens: null, contextWindow, percent: null }
}

export async function recordedStatus(
  manager: SessionManager,
  selected = manager.buildSessionContext().model,
  precomputedBranch?: SessionEntry[],
): Promise<SessionStatus> {
  const runtimeKey = `${getAgentDir()}\0${process.env.PI_OFFLINE ?? ''}`
  const [environment, runtime] = await Promise.all([
    statusEnvironment(manager.getCwd()),
    selected
      ? runtimes.get(runtimeKey, '', 1, () => ModelRuntime.create({ refreshOnCreate: false, allowModelNetwork: false })).catch(() => null)
      : Promise.resolve(null),
  ])
  const status: SessionStatus = {
    ...environment,
    ...sessionUsage(manager),
    context: null,
    subscription: false,
  }
  if (selected && runtime) {
    try {
      const model = runtime.getModel(selected.provider, selected.modelId)
      status.context = recordedContext(manager, model?.contextWindow ?? 0, precomputedBranch)
      status.subscription = selected.provider === 'kimi-coding' || runtime.isUsingSubscription(selected.provider)
    }
    catch { /* A missing/broken model catalog must not prevent conversation browsing. */ }
  }
  return status
}

export function liveStatus(session: Pick<AgentSession, 'sessionManager' | 'getContextUsage' | 'autoCompactionEnabled' | 'model' | 'modelRuntime'>, workspace: Pick<SessionStatus, 'workspace' | 'gitBranch'>): SessionStatus {
  return {
    ...workspace,
    ...sessionUsage(session.sessionManager),
    context: session.getContextUsage() ?? null,
    autoCompaction: session.autoCompactionEnabled,
    subscription: !!session.model && (session.model.provider === 'kimi-coding' || session.modelRuntime.isUsingSubscription(session.model.provider)),
  }
}
