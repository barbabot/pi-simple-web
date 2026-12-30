import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseSessionEntries, SessionManager } from '@earendil-works/pi-coding-agent'
import { readHistory, selectHistory } from '../apps/api/modules/conversations/runtime/server/services/history.ts'
import { activeSessions } from '../apps/api/modules/conversations/runtime/server/services/live-conversations.ts'
import { navigateHistory, sessionHistory } from '../apps/api/modules/sessions/runtime/server/services/session-history.ts'

const timestamp = new Date(0).toISOString()
const entries = [
  { type: 'session', id: 'history', cwd: '/test', version: 3, timestamp },
  { type: 'message', id: 'a', parentId: null, message: { role: 'user', content: 'Start' } },
  { type: 'message', id: 'b', parentId: 'a', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hidden' }] } },
  { type: 'message', id: 'c', parentId: 'b', message: { role: 'toolResult', content: 'tool output' } },
  { type: 'message', id: 'd', parentId: 'c', message: { role: 'assistant', content: [{ type: 'text', text: 'Ready' }] } },
  { type: 'message', id: 'e', parentId: 'd', message: { role: 'user', content: 'Old branch' } },
  { type: 'message', id: 'f', parentId: 'e', message: { role: 'assistant', content: [{ type: 'text', text: 'Old answer' }] } },
  { type: 'compaction', id: 'g', parentId: 'd', summary: 'hidden' },
  { type: 'message', id: 'h', parentId: 'g', message: { role: 'user', content: [{ type: 'text', text: 'New\nbranch' }] } },
  { type: 'custom', id: 'i', parentId: 'h', customType: 'other' },
]
const raw = `${entries.map(entry => JSON.stringify({ timestamp, ...entry })).join('\n')}\n`

test('only visible prose creates history rows, indentation and a current position', () => {
  const manager = SessionManager.inMemory('/test', undefined, parseSessionEntries(raw))
  const history = sessionHistory(manager, 'v1')
  assert.equal(history.current, 7)
  assert.deepEqual(history.messages.map(m => [m.position, m.text, m.depth, m.fork]), [
    [0, 'Start', 0, null],
    [3, 'Ready', 0, null],
    [4, 'Old branch', 1, 'sibling'],
    [5, 'Old answer', 1, null],
    [7, 'New\nbranch', 1, 'last'],
  ])
  for (const invalid of [-1, 1, 2, 6, 8, 9])
    assert.equal(navigateHistory(manager, invalid), null)
  assert.equal(manager.getLeafId(), 'i')
})

test('history navigation requires an idle session, a current snapshot and a visible target', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-web-select-'))
  try {
    const path = join(dir, 'history.jsonl')
    await writeFile(path, raw.trimEnd())
    const history = await readHistory('history', dir)
    assert.ok(history)
    const select = (position: number) => selectHistory('history', history.version, position, dir)
    activeSessions.add('history')
    assert.deepEqual(await select(0), { error: 'busy' })
    activeSessions.delete('history')
    assert.deepEqual(await select(2), { error: 'invalid' })
    assert.equal(await readFile(path, 'utf8'), raw.trimEnd())
    const result = await select(4)
    assert.ok('session' in result)
    assert.equal(result.editorText, 'Old branch')
    assert.equal(result.session.branch.at(-2)?.id, 'd')
    assert.equal(activeSessions.has('history'), false)
    assert.deepEqual(await select(5), { error: 'stale' })
    assert.ok((await readFile(path, 'utf8')).startsWith(raw))
  }
  finally {
    activeSessions.delete('history')
    await rm(dir, { recursive: true, force: true })
  }
})

test('re-opening keeps the chosen branch, supports editing the first prompt and preserves later replies', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-web-history-'))
  try {
    const path = join(dir, 'history.jsonl')
    await writeFile(path, raw)
    const open = () => SessionManager.open(path, dir)
    assert.deepEqual(navigateHistory(open(), 7), { editorText: 'New\nbranch' })
    assert.equal(open().getLeafEntry()?.parentId, 'g')
    assert.deepEqual(navigateHistory(open(), 5), { editorText: null })
    assert.equal(sessionHistory(open(), 'v2').current, 5)
    const before = await readFile(path, 'utf8')
    navigateHistory(open(), 5)
    assert.equal(await readFile(path, 'utf8'), before)

    assert.deepEqual(navigateHistory(open(), 0), { editorText: 'Start' })
    const manager = open()
    assert.equal(sessionHistory(manager, 'v3').current, null)
    assert.deepEqual(manager.buildSessionContext().messages, [])
    manager.appendMessage({ role: 'user', content: 'Different start', timestamp: 1 })
    assert.deepEqual(open().buildSessionContext().messages.map(message => message.role), ['user'])
    assert.equal(sessionHistory(open(), 'v4').messages.length, 6)
    assert.ok((await readFile(path, 'utf8')).startsWith(raw))
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})
