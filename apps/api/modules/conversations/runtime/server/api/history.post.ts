import { selectHistory } from '../services/history'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id || !/^[\w-]{1,128}$/.test(id))
    throw createError({ statusCode: 400, statusMessage: 'Invalid session ID' })
  if (getHeader(event, 'content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json')
    throw createError({ statusCode: 415, statusMessage: 'Expected application/json.' })
  const body = await readBody(event)
  if (typeof body?.version !== 'string' || !/^[a-f0-9]{64}$/.test(body.version) || !Number.isSafeInteger(body.position) || body.position < 0)
    throw createError({ statusCode: 400, statusMessage: 'Invalid history selection.' })

  setResponseHeader(event, 'Cache-Control', 'no-store')
  const result = await selectHistory(id, body.version, body.position, useRuntimeConfig(event).piSessionDir || undefined)
  if ('error' in result) {
    if (result.error === 'busy')
      throw createError({ statusCode: 409, statusMessage: 'Wait for the current response to finish.' })
    if (result.error === 'stale')
      throw createError({ statusCode: 409, statusMessage: 'The conversation changed. Reload history and select again.' })
    if (result.error === 'missing')
      throw createError({ statusCode: 404, statusMessage: 'Session not found.' })
    throw createError({ statusCode: 400, statusMessage: 'Select a user or assistant message.' })
  }
  return result
})
