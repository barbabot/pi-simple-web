import { defineMcpTool } from '@nuxtjs/mcp-toolkit/server'
import { z } from 'zod'
import { useRuntimeConfig } from '#imports'
import { validateConversationInput } from '../../../modules/conversations/runtime/server/services/conversation'
import { prepareConversation } from '../../../modules/conversations/runtime/server/services/start-conversation'

export default defineMcpTool({
  name: 'start_run',
  description: 'Start a new background Pi coding-agent run. Returns a link to follow the conversation immediately, without waiting for completion. Each call creates a new conversation and may execute commands or modify files.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    message: z.string().trim().min(1).max(100_000).describe('The task instructions to send to Pi.'),
  },
  handler: async ({ message }) => {
    const config = useRuntimeConfig()
    // Validate the configured frontend URL before allocating an agent.
    const url = new URL(config.piWebBaseUrl)
    if (!['http:', 'https:'].includes(url.protocol))
      throw new Error('Pi Web base URL must use HTTP or HTTPS.')
    const conversation = await prepareConversation(validateConversationInput({ message }), config.piSessionDir || undefined)
    url.pathname = `${url.pathname.replace(/\/$/, '')}/sessions/${encodeURIComponent(conversation.id)}`
    url.search = ''
    url.hash = ''
    conversation.start()
    return url.href
  },
})
