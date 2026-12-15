import assert from 'node:assert/strict'
import { test } from 'node:test'
import { completionListener } from '../apps/api/server/services/notifications.ts'

test('only final completion triggers a notification, not individual messages or queue changes', async () => {
  const results: boolean[] = []
  const listen = completionListener(async (failed) => {
    results.push(failed)
  })
  const entry = { id: 'm', timestamp: '', type: 'message', role: 'assistant', blocks: [], isError: false }
  listen({ type: 'queue', queue: { steering: [], followUp: ['more'] } })
  listen({ type: 'message', entry })
  listen({ type: 'queue', queue: { steering: [], followUp: [] } })
  await Promise.resolve()
  assert.deepEqual(results, [])
  listen({ type: 'done', branch: [{ ...entry, isError: true }, entry] })
  listen({ type: 'done', branch: [] })
  await Promise.resolve()
  assert.deepEqual(results, [false])
})

test('reports both thrown errors and failed assistant responses', async () => {
  const results: boolean[] = []
  const listener = () => completionListener(async (failed) => {
    results.push(failed)
  })
  const listen = listener()
  listen({ type: 'error', message: 'private error' })
  listen({ type: 'done', branch: [] })
  listener()({ type: 'done', branch: [{ id: 'm', timestamp: '', type: 'message', role: 'assistant', blocks: [], isError: true }] })
  await Promise.resolve()
  assert.deepEqual(results, [true, true])
})
