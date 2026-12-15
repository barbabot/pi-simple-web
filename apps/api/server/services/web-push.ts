import type { PushSubscription } from '@block65/webcrypto-web-push'
import { createECDH, createHash, ECDH } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { buildPushPayload } from '@block65/webcrypto-web-push'

// A subscription is client input, not permission to POST to an arbitrary URL.
const providers = new Set([
  'web.push.apple.com',
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
])

export function parseSubscription(value: unknown): PushSubscription | undefined {
  if (!value || typeof value !== 'object')
    return
  const { endpoint, keys } = value as Partial<PushSubscription>
  if (typeof endpoint !== 'string' || endpoint.length > 2048 || !keys)
    return
  const url = URL.parse(endpoint)
  if (!url || url.protocol !== 'https:' || !providers.has(url.hostname) || url.port || url.username || url.password || url.hash)
    return
  const { auth, p256dh } = keys
  if (typeof auth !== 'string' || !/^[\w-]{22}$/.test(auth) || typeof p256dh !== 'string' || !/^[\w-]{87}$/.test(p256dh))
    return
  try {
    const point = Buffer.from(p256dh, 'base64url')
    if (point[0] !== 4)
      return
    ECDH.convertKey(point, 'prime256v1')
  }
  catch {
    return
  }
  return { endpoint: url.href, keys: { auth, p256dh }, expirationTime: null }
}

export function openPushStore(directory: string, subject: string, send = fetch) {
  const path = join(directory, 'web-push')
  mkdirSync(path, { mode: 0o700, recursive: true })
  const db = new DatabaseSync(join(path, 'subscriptions.sqlite'))
  db.exec(`
    CREATE TABLE IF NOT EXISTS vapid (id INTEGER PRIMARY KEY, secret TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, subscription TEXT NOT NULL);
  `)
  const key = createECDH('prime256v1')
  const row = db.prepare('SELECT secret FROM vapid WHERE id = 1').get()
  if (row)
    key.setPrivateKey(Buffer.from(String(row.secret), 'base64url'))
  else {
    key.generateKeys()
    db.prepare('INSERT INTO vapid VALUES (1, ?)').run(key.getPrivateKey().toString('base64url'))
  }
  const vapid = {
    subject,
    publicKey: key.getPublicKey().toString('base64url'),
    privateKey: key.getPrivateKey().toString('base64url'),
  }

  // Safari requires every received push to be displayed. Suppress delivery
  // here instead, using short leases in case iOS suspends a tab without notice.
  const views = new Map<string, { device: string, session: string, expires: number }>()
  function expireViews() {
    for (const [id, view] of views) {
      if (view.expires <= Date.now())
        views.delete(id)
    }
  }

  function remove(device: string) {
    db.prepare('DELETE FROM devices WHERE id = ?').run(device)
    for (const [id, view] of views) {
      if (view.device === device)
        views.delete(id)
    }
  }

  return {
    publicKey: vapid.publicKey,
    subscribe(subscription: PushSubscription) {
      const device = createHash('sha256').update(subscription.endpoint).digest('hex')
      if (!db.prepare('SELECT 1 FROM devices WHERE id = ?').get(device)
        && Number(db.prepare('SELECT count(*) AS n FROM devices').get()?.n) >= 32)
        return
      db.prepare('INSERT OR REPLACE INTO devices VALUES (?, ?)').run(device, JSON.stringify(subscription))
      return device
    },
    remove,
    view(device: string, tab: string, session: string | null) {
      const id = `${device}:${tab}`
      if (!session)
        return views.delete(id)
      if (!db.prepare('SELECT 1 FROM devices WHERE id = ?').get(device))
        return
      expireViews()
      if (views.size < 256 || views.has(id))
        views.set(id, { device, session, expires: Date.now() + 35_000 })
    },
    async notify(session: string, failed: boolean) {
      expireViews()
      const reading = new Set([...views.values()].filter(view => view.session === session).map(view => view.device))
      const devices = db.prepare('SELECT id, subscription FROM devices').all()
      await Promise.all(devices.map(async (row) => {
        const device = String(row.id)
        if (reading.has(device))
          return
        try {
          const subscription = parseSubscription(JSON.parse(String(row.subscription)))
          if (!subscription)
            return
          // Keep prompts, titles, output and raw errors off the lock screen.
          const payload = await buildPushPayload({
            data: { session, failed },
            options: { ttl: 3600, urgency: 'normal' },
          }, subscription, vapid)
          const response = await send(subscription.endpoint, {
            ...payload,
            redirect: 'error',
            signal: AbortSignal.timeout(10_000),
          })
          if (response.status === 404 || response.status === 410)
            remove(device)
          else if (!response.ok)
            console.warn('Push service rejected notification:', response.status)
          await response.body?.cancel()
        }
        catch {
          // Transport errors can contain the private endpoint URL.
          console.warn('Could not deliver a Pi notification.')
        }
      }))
    },
    close: () => db.close(),
  }
}
