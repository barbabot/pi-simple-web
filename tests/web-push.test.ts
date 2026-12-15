import assert from 'node:assert/strict'
import { createECDH, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openPushStore, parseSubscription } from '../apps/api/server/services/web-push.ts'

const endpoint = 'https://web.push.apple.com/example'
const keys = {
  p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
  auth: randomBytes(16).toString('base64url'),
}

test('rejects invalid keys and non-provider endpoints', () => {
  for (const url of ['http://web.push.apple.com/a', 'https://web.push.apple.com.example.org/', 'https://localhost/', 'https://fcm.googleapis.com:444/'])
    assert.equal(parseSubscription({ endpoint: url, keys }), undefined)
  assert.equal(parseSubscription({ endpoint, keys: { ...keys, auth: '' } }), undefined)
  assert.equal(parseSubscription({ endpoint, keys: { ...keys, p256dh: 'A'.repeat(87) } }), undefined)
})

test('persists VAPID identity and devices, suppresses active views and retires gone subscriptions', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'pi-web-push-'))
  const deliveries: string[] = []
  const open = () => openPushStore(directory, 'https://example.org', async (url, init) => {
    deliveries.push(String(url))
    assert.equal(init?.redirect, 'error')
    const headers = new Headers(init?.headers)
    assert.match(headers.get('authorization')!, /^vapid t=/)
    assert.equal(headers.get('content-encoding'), 'aes128gcm')
    return new Response(null, { status: 410 })
  })
  let store = open()
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const key = store.publicKey
  const subscription = parseSubscription({ endpoint, keys })!
  const device = store.subscribe(subscription)!
  assert.equal(store.subscribe(subscription), device)
  store.close()
  store = open()
  assert.equal(store.publicKey, key)
  store.view(device, 'one', 'reading')
  store.view(device, 'two', 'reading')
  store.view(device, 'one', null)
  await store.notify('reading', false)
  assert.deepEqual(deliveries, [])
  await store.notify('other', true)
  await store.notify('other', true)
  assert.deepEqual(deliveries, [endpoint])
  store.subscribe(subscription)
  store.remove(device)
  await store.notify('other', false)
  assert.deepEqual(deliveries, [endpoint])
})
