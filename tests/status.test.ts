import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { formatCost, formatTokens } from '@pi-simple-web/shared/utils/status'
import { recordedContext, recordedStatus, sessionUsage, workspaceStatus } from '../apps/api/modules/sessions/runtime/server/services/status.ts'

function assistant(input = 18, output = 704, cacheRead = 14000, cacheWrite = 5700, cost = 0.023) {
  return {
    role: 'assistant' as const,
    content: [{ type: 'text' as const, text: 'Reply' }],
    api: 'openai-completions' as const,
    provider: 'test',
    model: 'test-model',
    timestamp: 1,
    stopReason: 'stop' as const,
    usage: { input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost } },
  }
}

test('cost formatting preserves small nonzero estimates', () => {
  assert.deepEqual([0, 0.0012, 0.01, 1.234, 1234].map(formatCost), ['$0.00', '$0.0012', '$0.01', '$1.23', '$1,234.00'])
})

test('compact token formatting matches the terminal footer', () => {
  assert.deepEqual([0, 18, 704, 1000, 5700, 14000, 999999, 1100000, 10000000].map(formatTokens), ['0', '18', '704', '1.0k', '5.7k', '14k', '1000k', '1.1M', '10M'])
})

test('usage includes abandoned branches, summaries, tools and cache warming without double counting', () => {
  const manager = SessionManager.inMemory('/test')
  const user = manager.appendMessage({ role: 'user', content: 'Hi', timestamp: 1 })
  manager.appendMessage(assistant())
  manager.branch(user)
  manager.appendMessage(assistant(10, 20, 90, 0, 0.01))
  const usage = assistant(1, 2, 3, 4, 0.001).usage
  manager.appendUsage('cache_warm', 'test', 'test-model', usage)
  manager.appendMessage({ role: 'toolResult', toolName: 'nested', toolCallId: 'call', isError: false, content: [], timestamp: 2, usage })
  manager.appendCompaction('Summary', user, 100, undefined, false, usage)
  manager.branchWithSummary(null, 'Branch summary', undefined, false, usage)
  const totals = sessionUsage(manager)
  assert.equal(totals.input, 32)
  assert.equal(totals.output, 732)
  assert.equal(totals.cacheRead, 14102)
  assert.equal(totals.cacheWrite, 5716)
  assert.equal(totals.cacheHitRate, 90)
  assert.ok(Math.abs(totals.cost - 0.037) < 1e-10)
})

test('live usage reuses unchanged totals and adds only persisted entries without leaking mutable cache data', (t) => {
  const manager = SessionManager.inMemory('/test')
  const user = manager.appendMessage({ role: 'user', content: 'Hi', timestamp: 1 })
  manager.appendMessage(assistant(10, 20, 30, 40, 0.01))
  const initial = sessionUsage(manager)
  const reads = t.mock.method(manager, 'getEntries')
  initial.input = 999
  assert.equal(sessionUsage(manager).input, 10)
  assert.equal(reads.mock.callCount(), 0)
  manager.branch(user)
  assert.equal(sessionUsage(manager).input, 10)
  assert.equal(reads.mock.callCount(), 0)
  manager.appendMessage(assistant(1, 2, 3, 4, 0.02))
  const next = sessionUsage(manager)
  assert.equal(next.input, 11)
  assert.equal(next.output, 22)
  assert.equal(next.cacheRead, 33)
  assert.equal(next.cacheWrite, 44)
  assert.equal(next.cost, 0.03)
  assert.equal(reads.mock.callCount(), 1)
})

test('context follows the active branch, includes trailing tools, and invalidates old usage after compaction/edits', () => {
  const manager = SessionManager.inMemory('/test')
  const user = manager.appendMessage({ role: 'user', content: 'Hi', timestamp: 1 })
  const reply = manager.appendMessage(assistant(10, 20, 70, 0))
  manager.appendMessage({ role: 'toolResult', toolName: 'bash', toolCallId: 'call', isError: false, content: [{ type: 'text', text: '12345678' }], timestamp: 2 })
  assert.deepEqual(recordedContext(manager, 1000), { tokens: 102, contextWindow: 1000, percent: 10.2 })
  manager.appendCompaction('Summary', user, 102)
  assert.equal(recordedContext(manager, 1000)?.tokens, null)
  manager.appendMessage({ ...assistant(10, 10, 30, 0), stopReason: 'error' })
  assert.equal(recordedContext(manager, 1000)?.tokens, null)
  manager.appendMessage(assistant(10, 10, 30, 0))
  assert.equal(recordedContext(manager, 1000)?.tokens, 50)
  manager.appendContextEdit(reply, null)
  assert.equal(recordedContext(manager, 1000)?.tokens, null)
  manager.appendMessage(assistant(10, 10, 10, 0))
  assert.equal(recordedContext(manager, 1000)?.tokens, 30)
  manager.branch(user)
  assert.equal(recordedContext(manager, 1000)?.tokens, null)
  assert.equal(recordedContext(manager, 0), null)
})

test('unknown models and missing workspaces remain browsable', async () => {
  const manager = SessionManager.inMemory('/nonexistent/pi-web-status-test')
  manager.appendModelChange('unknown-provider', 'unknown-model')
  const status = await recordedStatus(manager)
  assert.equal(status.workspace, manager.getCwd())
  assert.equal(status.gitBranch, null)
  assert.equal(status.context, null)
  assert.equal(status.cacheHitRate, null)
  assert.equal(status.cost, 0)
})

test('workspace status shares Git lookups and refreshes changed branches after its TTL', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'pi-status-git-'))
  try {
    await promisify(execFile)('git', ['init', '-b', 'status-test', cwd])
    // rev-parse requires a first commit; no user identity or hooks needed.
    await promisify(execFile)('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-m', 'Test'])
    assert.equal((await workspaceStatus(cwd)).gitBranch, 'status-test')
    await promisify(execFile)('git', ['-C', cwd, 'checkout', '-b', 'changed'])
    assert.equal((await workspaceStatus(cwd)).gitBranch, 'status-test')
    const now = Date.now()
    t.mock.method(Date, 'now', () => now + 5001)
    assert.equal((await workspaceStatus(cwd)).gitBranch, 'changed')

    // Nested subdirectory, slash branch, packed refs, and detached HEAD resolve accurately.
    const nested = join(cwd, 'packages', 'sub')
    await mkdir(nested, { recursive: true })
    assert.equal((await workspaceStatus(nested)).gitBranch, 'changed')
    await promisify(execFile)('git', ['-C', cwd, 'checkout', '-b', 'feat/nested-branch'])
    await promisify(execFile)('git', ['-C', cwd, 'pack-refs', '--all'])
    t.mock.method(Date, 'now', () => now + 10_002)
    assert.equal((await workspaceStatus(cwd)).gitBranch, 'feat/nested-branch')
    await promisify(execFile)('git', ['-C', cwd, 'checkout', '--detach', 'HEAD'])
    t.mock.method(Date, 'now', () => now + 15_003)
    assert.equal((await workspaceStatus(cwd)).gitBranch, 'HEAD')
  }
  finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('workspace status handles unborn repos and non-git directories', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'pi-status-nogit-'))
  try {
    assert.equal((await workspaceStatus(cwd)).gitBranch, null)
    const unborn = join(cwd, 'unborn')
    await promisify(execFile)('git', ['init', '-b', 'main', unborn])
    assert.equal((await workspaceStatus(unborn)).gitBranch, null)
  }
  finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

test('sessionUsage ignores non-finite or partial usage fields without producing NaN', () => {
  const manager = SessionManager.inMemory('/test')
  manager.appendMessage({
    ...assistant(10, 20, 30, 40, 0.05),
    usage: { input: 10, output: Number.NaN, cacheRead: 30, cacheWrite: undefined as unknown as number, totalTokens: 40, cost: undefined as unknown as { input: number, output: number, cacheRead: number, cacheWrite: number, total: number } },
  })
  const totals = sessionUsage(manager)
  assert.equal(totals.input, 10)
  assert.equal(totals.output, 0)
  assert.equal(totals.cacheRead, 30)
  assert.equal(totals.cacheWrite, 0)
  assert.equal(totals.cost, 0)
  assert.equal(totals.cacheHitRate, 75)
})
