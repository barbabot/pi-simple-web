import { readHistory } from '../services/history'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id || !/^[\w-]{1,128}$/.test(id))
    throw createError({ statusCode: 400, statusMessage: 'Invalid session ID' })
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const history = await readHistory(id, useRuntimeConfig(event).piSessionDir || undefined)
  if (!history)
    throw createError({ statusCode: 404, statusMessage: 'Session not found' })
  return history
})
