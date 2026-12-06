import { validateConversationInput } from '../services/conversation'
import { activeRuns } from '../services/live-conversations'
import { observeConversation } from '../services/observe-conversation'
import { prepareConversation } from '../services/start-conversation'

export default defineEventHandler(async (event) => {
  if (!getHeader(event, 'content-type')?.startsWith('application/json')) {
    throw createError({ statusCode: 415, statusMessage: 'Expected application/json.' })
  }
  let input
  try {
    input = validateConversationInput(await readBody(event))
  }
  catch (error) {
    throw createError({ statusCode: 400, statusMessage: error instanceof Error ? error.message : 'Invalid message.' })
  }
  if (input.id && activeRuns.has(input.id)) {
    if (!input.streamingBehavior)
      throw createError({ statusCode: 409, statusMessage: 'Choose steering or follow-up for an active response.' })
    try {
      const disposition = await activeRuns.get(input.id)!.submit(input.message, input.streamingBehavior)
      return { disposition }
    }
    catch (error) {
      throw createError({ statusCode: 400, statusMessage: error instanceof Error ? error.message : 'Unable to queue your message.' })
    }
  }
  if (input.streamingBehavior) {
    throw createError({ statusCode: 409, statusMessage: 'This response is no longer active. Send a new message instead.' })
  }
  const sessionDir = useRuntimeConfig(event).piSessionDir || undefined
  const conversation = await prepareConversation(input, sessionDir)
  // Attach before starting; losing this observer never cancels the owned agent.
  const response = observeConversation(event, conversation.live)
  conversation.start()
  return response
})
