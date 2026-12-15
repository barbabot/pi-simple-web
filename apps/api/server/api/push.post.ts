import { pushStore } from '../services/notifications'
import { parseSubscription } from '../services/web-push'

export default defineEventHandler(async (event) => {
  // The API's CORS middleware enforces the configured origins.
  if (!getHeader(event, 'origin'))
    throw createError({ statusCode: 403, statusMessage: 'A browser origin is required.' })
  if (getHeader(event, 'content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    throw createError({ statusCode: 415, statusMessage: 'Expected application/json.' })
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const store = pushStore(useRuntimeConfig(event))
  if (!store)
    throw createError({ statusCode: 503, statusMessage: 'Configure an HTTPS origin or NUXT_PUSH_SUBJECT to enable push.' })

  const body = await readBody<Record<string, unknown>>(event)
  const invalid = createError({ statusCode: 400, statusMessage: 'Invalid notification request.' })
  if (body?.action === 'key')
    return { publicKey: store.publicKey }

  if (body?.action === 'subscribe') {
    const subscription = parseSubscription(body.subscription)
    if (!subscription)
      throw invalid
    const device = store.subscribe(subscription)
    if (!device)
      throw createError({ statusCode: 409, statusMessage: 'Notification device limit reached.' })
    return { device }
  }

  const device = body?.device
  if (typeof device !== 'string' || !/^[a-f0-9]{64}$/.test(device))
    throw invalid
  if (body.action === 'unsubscribe') {
    store.remove(device)
  }
  else if (body.action === 'view') {
    const { tab, session } = body
    if (typeof tab !== 'string' || !/^[\w-]{1,64}$/.test(tab)
      || (session !== null && (typeof session !== 'string' || !session || session.length > 200)))
      throw invalid
    store.view(device, tab, session)
  }
  else {
    throw invalid
  }
  return { ok: true }
})
