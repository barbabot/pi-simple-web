import { createMarkdownParser } from '@comark/nuxt/parse'
import { conversationMarkdownOptions } from '@pi-simple-web/shared/conversations/utils/markdown'

type ConversationMarkdownParser = ReturnType<typeof createMarkdownParser>
export type ConversationMarkdownDocument = Awaited<ReturnType<ConversationMarkdownParser>>

const EMPTY_DOCUMENT: ConversationMarkdownDocument = {
  nodes: [],
  frontmatter: {},
  meta: {},
}

const MAX_CACHE_ENTRIES = 500
const MAX_CACHEABLE_LENGTH = 50_000

let sharedParser: ConversationMarkdownParser | undefined
const parsedCache = new Map<string, ConversationMarkdownDocument>()

function getSharedParser(): ConversationMarkdownParser {
  sharedParser ??= createMarkdownParser(conversationMarkdownOptions)
  return sharedParser
}

export function getCachedConversationMarkdown(text: string): ConversationMarkdownDocument | undefined {
  const trimmed = text.trim()
  if (!trimmed)
    return EMPTY_DOCUMENT
  const cached = parsedCache.get(trimmed)
  if (!cached)
    return undefined
  parsedCache.delete(trimmed)
  parsedCache.set(trimmed, cached)
  return cached
}

export async function parseConversationMarkdown(text: string): Promise<ConversationMarkdownDocument> {
  const trimmed = text.trim()
  if (!trimmed)
    return EMPTY_DOCUMENT
  const cached = getCachedConversationMarkdown(trimmed)
  if (cached)
    return cached
  const doc = await getSharedParser()(trimmed)
  if (trimmed.length <= MAX_CACHEABLE_LENGTH) {
    parsedCache.delete(trimmed)
    parsedCache.set(trimmed, doc)
    if (parsedCache.size > MAX_CACHE_ENTRIES)
      parsedCache.delete(parsedCache.keys().next().value!)
  }
  return doc
}

export function createStreamingConversationMarkdownParser() {
  const parser = createMarkdownParser(conversationMarkdownOptions)
  return (text: string) => {
    const trimmed = text.trim()
    if (!trimmed)
      return Promise.resolve(EMPTY_DOCUMENT)
    return parser(trimmed, { streaming: true })
  }
}
