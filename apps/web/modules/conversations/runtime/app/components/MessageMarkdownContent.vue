<script setup lang="ts">
import type { ConversationMarkdownDocument } from '#conversations/app/utils/markdown'
import {
  createStreamingConversationMarkdownParser,
  getCachedConversationMarkdown,
  parseConversationMarkdown,
} from '#conversations/app/utils/markdown'

const props = withDefaults(defineProps<{
  text: string
  streaming?: boolean
}>(), { streaming: false })

let streamingParser: ((text: string) => Promise<ConversationMarkdownDocument>) | undefined
let parseSeq = 0

function parseCurrent(text: string, streaming: boolean): Promise<ConversationMarkdownDocument> {
  if (streaming) {
    streamingParser ??= createStreamingConversationMarkdownParser()
    return streamingParser(text)
  }
  streamingParser = undefined
  const cached = getCachedConversationMarkdown(text)
  if (cached)
    return Promise.resolve(cached)
  return parseConversationMarkdown(text)
}

const initialCached = !props.streaming ? getCachedConversationMarkdown(props.text) : undefined
const parsed = shallowRef<ConversationMarkdownDocument>(
  initialCached ?? await parseCurrent(props.text, props.streaming),
)

watch(() => [props.text, props.streaming] as const, ([text, streaming]) => {
  if (!streaming) {
    const cached = getCachedConversationMarkdown(text)
    if (cached) {
      parseSeq++
      streamingParser = undefined
      parsed.value = cached
      return
    }
  }
  const currentSeq = ++parseSeq
  void parseCurrent(text, streaming).then((result) => {
    if (currentSeq === parseSeq)
      parsed.value = result
  })
})
</script>

<template>
  <MarkdownDocument :value="parsed" :streaming="streaming" :class="streaming ? 'comark-stream' : ''" />
</template>
