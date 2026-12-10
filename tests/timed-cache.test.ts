import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTimedCache } from '../apps/api/modules/sessions/runtime/server/services/timed-cache.ts'

test('shares reads until expiry and isolates invalidation by session directory', async (t) => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const cache = createTimedCache<object>(5000)
  const load = async () => ({})
  const first = cache.get('a', load)
  assert.equal(cache.get('a', load), first)
  const other = cache.get('b', load)
  now += 4999
  assert.equal(cache.get('a', load), first)
  now++
  assert.notEqual(cache.get('a', load), first)
  cache.invalidate('a')
  const fresh = cache.get('a', load)
  cache.invalidate('a')
  assert.notEqual(cache.get('a', load), fresh)
  // Refresh b, then invalidating a must leave b intact.
  const refreshedOther = cache.get('b', load)
  cache.invalidate('a')
  assert.equal(cache.get('b', load), refreshedOther)
  assert.notEqual(refreshedOther, other)
})

test('metrics stay cached for one day, unless a message invalidates them', (t) => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const cache = createTimedCache<number>(86_400_000)
  const first = cache.get('sessions', async () => 1)
  now += 86_399_999
  assert.equal(cache.get('sessions', async () => 2), first)
  now++
  const expired = cache.get('sessions', async () => 2)
  assert.notEqual(expired, first)
  cache.invalidate('sessions')
  assert.notEqual(cache.get('sessions', async () => 3), expired)
})

test('invalidating an in-flight read cannot repopulate the cache', async () => {
  const cache = createTimedCache<number>(86_400_000)
  let resolve!: (value: number) => void
  const pending = cache.get('a', () => new Promise<number>((done) => {
    resolve = done
  }))
  await Promise.resolve()
  cache.invalidate('a')
  const next = cache.get('a', async () => 2)
  resolve(1)
  assert.equal(await pending, 1)
  assert.equal(await next, 2)
  assert.equal(cache.get('a', async () => 3), next)
})

test('retries rejected reads and bounds retained keys', async () => {
  const cache = createTimedCache<number>(5000, 1)
  await assert.rejects(cache.get('a', async () => {
    throw new Error('Read failed')
  }))
  assert.equal(await cache.get('a', async () => 1), 1)
  await cache.get('b', async () => 2)
  assert.equal(await cache.get('a', async () => 3), 3)
})
