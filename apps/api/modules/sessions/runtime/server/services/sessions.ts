import type { SessionEntry, SessionInfo } from '@earendil-works/pi-coding-agent'
import type { SessionDetail, SessionMetrics, SessionPage, SessionSummary, SessionUsage } from '@pi-simple-web/shared/sessions/types/sessions'
import type { ConversationBlock, ConversationEntry } from '@pi-simple-web/shared/types/conversation'
import type { Stats } from 'node:fs'
import type { CachedSessionMeta } from './session-usage.ts'
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { getAgentDir, parseSessionEntries, SessionManager } from '@earendil-works/pi-coding-agent'
import { readSessionMetadata, seedSessionMetadata } from './session-usage.ts'
import { recordedStatus, statusEnvironment } from './status.ts'
import { createTimedCache } from './timed-cache.ts'
import { createVersionedCache } from './versioned-cache.ts'

const indexes = new Map<string, { expires: number, value: Promise<Map<string, SessionInfo>> }>()
const details = createVersionedCache<SessionDetail | null>()
const history = createTimedCache<CachedSessionMeta[]>(5000)
const metrics = createTimedCache<SessionMetrics>(24 * 60 * 60 * 1000)

function expandSessionDir(sessionDir: string): string {
  if (sessionDir === '~')
    return homedir()
  if (sessionDir.startsWith('~/') || (process.platform === 'win32' && sessionDir.startsWith('~\\')))
    return join(homedir(), sessionDir.slice(2))
  return sessionDir
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, mapper: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await mapper(items[index]!, index)
    }
  }))
  return results
}

async function discoverSessionFiles(sessionDir?: string): Promise<string[]> {
  if (sessionDir) {
    const dir = resolve(expandSessionDir(sessionDir))
    try {
      const names = await readdir(dir)
      const files: string[] = []
      for (const name of names) {
        if (name.endsWith('.jsonl'))
          files.push(join(dir, name))
      }
      return files
    }
    catch {
      return []
    }
  }
  const sessionsDir = resolve(join(getAgentDir(), 'sessions'))
  try {
    const entries = await readdir(sessionsDir, { withFileTypes: true })
    const dirs = entries
      .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
      .map(entry => join(sessionsDir, entry.name))
    const nested = await mapWithConcurrency(dirs, 64, async (dir) => {
      try {
        const names = await readdir(dir)
        const files: string[] = []
        for (const name of names) {
          if (name.endsWith('.jsonl'))
            files.push(join(dir, name))
        }
        return files
      }
      catch {
        return [] as string[]
      }
    })
    return nested.flat()
  }
  catch {
    return []
  }
}

async function scanSessionsWithUsage(sessionDir?: string): Promise<CachedSessionMeta[]> {
  const files = await discoverSessionFiles(sessionDir)
  if (!files.length)
    return []
  const statted = await mapWithConcurrency(files, 64, async (file) => {
    try {
      return { file, stats: await stat(file) }
    }
    catch {
      return null
    }
  })
  const validFiles = statted.filter((item): item is { file: string, stats: Stats } => item !== null)
  const metas = await mapWithConcurrency(validFiles, 16, ({ file, stats }) => readSessionMetadata(file, stats))
  const items: CachedSessionMeta[] = []
  for (const meta of metas) {
    if (meta)
      items.push(meta)
  }
  return items.sort((a, b) => b.info.modified.getTime() - a.info.modified.getTime() || a.info.id.localeCompare(b.info.id))
}

export const sessionDiscovery = {
  scan: scanSessionsWithUsage,
}

function sessionDirKey(sessionDir?: string): string {
  return sessionDir || getAgentDir()
}

function getCachedHistory(sessionDir?: string): Promise<CachedSessionMeta[]> {
  return history.get(sessionDirKey(sessionDir), () => sessionDiscovery.scan(sessionDir))
}

// Discovery is shared across detail, list, and metrics requests; hits require only stat(), not a directory scan.
export async function findSessionInfo(id: string, sessionDir?: string): Promise<SessionInfo | undefined> {
  const key = sessionDirKey(sessionDir)
  let index = indexes.get(key)
  // Known IDs remain usable after the discovery TTL: stat() detects deletion
  // and file changes without rescanning every conversation on each idle check.
  if (index) {
    indexes.delete(key)
    indexes.set(key, index)
    const known = (await index.value).get(id)
    if (known)
      return known
  }
  if (!index || index.expires <= Date.now()) {
    const value = getCachedHistory(sessionDir).then((sessions) => {
      const byId = new Map<string, SessionInfo>()
      for (const { info } of sessions) {
        if (!byId.has(info.id))
          byId.set(info.id, info)
      }
      return byId
    })
    index = { expires: Date.now() + 5000, value }
    indexes.delete(key)
    indexes.set(key, index)
    if (indexes.size > 16)
      indexes.delete(indexes.keys().next().value!)
    void value.catch(() => {
      if (indexes.get(key) === index)
        indexes.delete(key)
    })
  }
  return (await index.value).get(id)
}

export function invalidateSessionIndex(sessionDir?: string) {
  const key = sessionDirKey(sessionDir)
  indexes.delete(key)
  history.invalidate(key)
  metrics.invalidate(key)
}

export async function sessionFile(id: string, sessionDir?: string, retry = true): Promise<{ info: SessionInfo, version: string, size: number, mtimeMs: number, stats: Stats } | null> {
  const info = await findSessionInfo(id, sessionDir)
  if (!info)
    return null
  try {
    const stats = await stat(info.path)
    const version = createHash('sha256').update(`${info.path}:${info.id}:${stats.ino}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}`).digest('hex')
    return { info, version, size: stats.size, mtimeMs: stats.mtimeMs, stats }
  }
  catch {
    invalidateSessionIndex(sessionDir)
    return retry ? sessionFile(id, sessionDir, false) : null
  }
}

export async function listSessions(sessionDir?: string): Promise<SessionInfo[]> {
  const items = await sessionDiscovery.scan(sessionDir)
  return items.map(item => item.info)
}

export async function listSessionSummaries(sessionDir?: string): Promise<SessionSummary[]> {
  const items = await sessionDiscovery.scan(sessionDir)
  return items.map(item => summarizeSession(item.info, item.usage))
}

export async function listSessionPage(options: { offset: number, limit: number, search: string }, sessionDir?: string): Promise<SessionPage> {
  const sessions = await getCachedHistory(sessionDir)
  const term = options.search.trim().toLowerCase()
  const filtered = term
    ? sessions.filter(({ info }) =>
        (info.name && info.name.toLowerCase().includes(term))
        || info.firstMessage.toLowerCase().includes(term)
        || info.cwd.toLowerCase().includes(term)
        || info.id.toLowerCase().includes(term),
      )
    : sessions
  const page = filtered.slice(options.offset, options.offset + options.limit)
  const items = page.map(({ info, usage }) => summarizeSession(info, usage))
  const next = options.offset + items.length
  return {
    items,
    total: filtered.length,
    nextOffset: next < filtered.length ? next : null,
  }
}

export function readSessionMetrics(sessionDir?: string): Promise<SessionMetrics> {
  return metrics.get(sessionDirKey(sessionDir), () => calculateSessionMetrics(sessionDir))
}

async function calculateSessionMetrics(sessionDir?: string): Promise<SessionMetrics> {
  const sessions = await getCachedHistory(sessionDir)
  const workspaceSet = new Set<string>()
  const result: SessionMetrics = {
    sessions: sessions.length,
    workspaces: 0,
    messages: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
    missingUsage: 0,
  }
  for (const { info, usage } of sessions) {
    if (info.cwd)
      workspaceSet.add(info.cwd)
    result.messages += info.messageCount
    result.usage.input += usage.input
    result.usage.output += usage.output
    result.usage.cacheRead += usage.cacheRead
    result.usage.cacheWrite += usage.cacheWrite
    result.usage.cost += usage.cost
  }
  result.workspaces = workspaceSet.size
  return result
}

function safeIsoString(date: Date, fallback?: Date): string {
  if (!Number.isNaN(date.getTime()))
    return date.toISOString()
  if (fallback && !Number.isNaN(fallback.getTime()))
    return fallback.toISOString()
  return new Date(0).toISOString()
}

export function summarizeSession(session: SessionInfo, usage: SessionUsage | null = null): SessionSummary {
  const modified = safeIsoString(session.modified)
  const created = safeIsoString(session.created, session.modified)
  return {
    id: session.id,
    name: session.name,
    cwd: session.cwd,
    created,
    modified,
    messageCount: session.messageCount,
    firstMessage: session.firstMessage,
    usage: usage ? { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, cost: usage.cost } : null,
  }
}

function formatData(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? ''
}

function contentBlocks(content: unknown): ConversationBlock[] {
  if (typeof content === 'string')
    return [{ type: 'text', text: content }]
  if (!Array.isArray(content))
    return []
  return content.map((block): ConversationBlock => {
    if (!block || typeof block !== 'object')
      return { type: 'data', text: formatData(block) }
    if (block.type === 'text')
      return { type: 'text', text: typeof block.text === 'string' ? block.text : '' }
    if (block.type === 'thinking')
      return { type: 'thinking', text: typeof block.thinking === 'string' && block.thinking ? block.thinking : 'Redacted thinking' }
    if (block.type === 'toolCall') {
      return {
        type: 'toolCall',
        name: typeof block.name === 'string' ? block.name : undefined,
        toolCallId: typeof block.id === 'string' ? block.id : undefined,
        arguments: block.arguments && typeof block.arguments === 'object' ? block.arguments : undefined,
        text: block.name === 'read' ? (typeof block.arguments?.path === 'string' ? block.arguments.path : '') : formatData(block.arguments),
      }
    }
    // Never render SVG or remote image URLs from a conversation.
    if (block.type === 'image' && typeof block.mimeType === 'string' && /^image\/(?:png|jpeg|gif|webp)$/.test(block.mimeType)
      && typeof block.data === 'string' && /^[A-Z0-9+/=\s]+$/i.test(block.data)) {
      return { type: 'image', src: `data:${block.mimeType};base64,${block.data}` }
    }
    return { type: 'data', text: formatData(block) }
  })
}

export function conversationEntry(entry: SessionEntry): ConversationEntry {
  const result: ConversationEntry = {
    id: entry.id,
    type: entry.type,
    role: entry.type,
    timestamp: entry.timestamp,
    isError: false,
    blocks: [],
  }
  if (entry.type === 'message') {
    const message = entry.message
    if (!message || typeof message !== 'object') {
      result.blocks = [{ type: 'data', text: formatData(entry) }]
      return result
    }
    result.role = message.role
    if (message.role === 'bashExecution') {
      result.blocks = [
        { type: 'toolCall', name: 'bash', text: typeof message.command === 'string' ? message.command : '' },
        { type: 'text', text: typeof message.output === 'string' ? message.output : '' },
      ]
      result.isError = message.exitCode !== undefined && message.exitCode !== 0
    }
    else if ('content' in message) {
      result.blocks = contentBlocks(message.content)
      if (message.role === 'toolResult') {
        result.role = `tool: ${message.toolName}`
        result.toolCallId = message.toolCallId
        result.isError = Boolean(message.isError)
        const details = message.details
        if (details && typeof details === 'object' && 'diff' in details && typeof details.diff === 'string') {
          result.diff = details.diff
        }
      }
      if (message.role === 'assistant') {
        result.model = `${message.provider}/${message.model}`
        result.isError = message.stopReason === 'error'
        if (message.errorMessage)
          result.blocks.push({ type: 'text', text: message.errorMessage })
      }
    }
    else {
      result.blocks = [{ type: 'data', text: formatData(message) }]
    }
  }
  else if (entry.type === 'custom_message') {
    result.role = entry.customType
    result.blocks = contentBlocks(entry.content)
  }
  else if (entry.type === 'compaction' || entry.type === 'branch_summary') {
    result.blocks = [{ type: 'text', text: typeof entry.summary === 'string' ? entry.summary : '' }]
  }
  else {
    result.blocks = [{ type: 'data', text: formatData(entry) }]
  }
  return result
}

export async function readSession(id: string, sessionDir?: string): Promise<SessionDetail | null> {
  // Only paths discovered by the SDK are eligible. User input is never a file path.
  const file = await sessionFile(id, sessionDir)
  if (!file)
    return null
  const { info, version, size, mtimeMs, stats } = file
  const detail = await details.get(info.path, version, size * 3, async () => {
    let raw: string
    try {
      raw = await readFile(info.path, 'utf8')
    }
    catch {
      invalidateSessionIndex(sessionDir)
      return null
    }
    const entries = parseSessionEntries(raw)
    if (!entries.some(entry => entry.type === 'session' && entry.id === id)) {
      invalidateSessionIndex(sessionDir)
      return null
    }
    seedSessionMetadata(info.path, raw, stats)
    // Open in memory: legacy migration must not rewrite the original file.
    const manager = SessionManager.inMemory(info.cwd, undefined, entries)
    const context = manager.buildSessionContext()
    const rawBranch = manager.getBranch()
    const status = await recordedStatus(manager, context.model, rawBranch)
    const branch = rawBranch.map(conversationEntry)
    let messageCount = 0
    let firstUser: SessionEntry | undefined
    for (const entry of entries) {
      if (entry.type === 'message') {
        messageCount++
        if (!firstUser && entry.message.role === 'user')
          firstUser = entry
      }
    }
    return {
      ...summarizeSession(info, status),
      version,
      // The discovery index may predate writes to this file.
      messageCount,
      modified: new Date(mtimeMs).toISOString(),
      name: manager.getSessionName(),
      firstMessage: firstUser?.type === 'message' ? conversationEntry(firstUser).blocks.filter(block => block.type === 'text').map(block => block.text || '').join(' ') : '',
      model: context.model,
      thinkingLevel: context.thinkingLevel,
      leafId: manager.getLeafId(),
      entryCount: manager.getEntryCount(),
      status,
      branch,
    }
  })
  if (!detail)
    return null
  // Git/settings can change without a session-file write. Never mutate cached data.
  return { ...detail, status: { ...detail.status, ...await statusEnvironment(info.cwd) } }
}
