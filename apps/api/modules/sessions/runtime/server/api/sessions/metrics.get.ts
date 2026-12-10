import { readSessionMetrics } from '../../services/sessions'

export default defineEventHandler(async (event) => {
  const { piSessionDir } = useRuntimeConfig(event)
  return readSessionMetrics(piSessionDir || undefined)
})
