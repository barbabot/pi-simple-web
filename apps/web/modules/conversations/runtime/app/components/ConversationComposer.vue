<script setup lang="ts">
import type { StreamingBehavior, ThinkingLevel } from '@pi-simple-web/shared/conversations/types/conversation'
import { thinkingLevels } from '@pi-simple-web/shared/conversations/types/conversation'
import { messageShortcut } from '@pi-simple-web/shared/conversations/utils/conversation-input'

const props = defineProps<{ sessionId?: string, disabled?: boolean, thinkingLevel?: string }>()
const selectedThinkingLevel = ref<ThinkingLevel | 'default'>('default')
const reasoningOptions = computed(() => [
  { label: props.thinkingLevel ? `Session default (${props.thinkingLevel})` : 'Default reasoning', value: 'default' },
  ...thinkingLevels.map(value => ({ label: value, value })),
])
const draft = ref('')
const queuing = ref(false)
const windows = ref(false)
onMounted(() => {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  windows.value = /Win/i.test(nav.userAgentData?.platform || navigator.platform || navigator.userAgent)
})
const { state, send, queue } = useConversation()
const sameSession = computed(() => state.value.id === (props.sessionId || ''))
const responding = computed(() => sameSession.value && state.value.busy && !!props.sessionId)
const blocked = computed(() => props.disabled || queuing.value || (sameSession.value && state.value.busy && !responding.value))
const error = computed(() => sameSession.value ? state.value.error : '')
const pending = computed(() => sameSession.value ? state.value.queue : { steering: [], followUp: [] })

async function submit(behavior: StreamingBehavior = 'steer') {
  const message = draft.value.trim()
  if (!message || blocked.value)
    return
  draft.value = ''
  let accepted = false
  if (responding.value) {
    queuing.value = true
    try {
      accepted = await queue(message, props.sessionId!, behavior)
    }
    finally {
      queuing.value = false
    }
  }
  else {
    accepted = await send(message, props.sessionId, selectedThinkingLevel.value === 'default' ? undefined : selectedThinkingLevel.value)
  }
  if (!accepted)
    draft.value = draft.value ? `${message}\n${draft.value}` : message
}

function onKeydown(event: KeyboardEvent) {
  if (!(event.target instanceof HTMLTextAreaElement))
    return
  const behavior = messageShortcut(event, windows.value)
  if (!behavior)
    return
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat)
    void submit(behavior)
}
</script>

<template>
  <div class="w-full space-y-3" @keydown.capture="onKeydown">
    <UAlert v-if="error" color="error" title="Unable to complete your message" :description="error" />
    <div v-if="pending.steering.length || pending.followUp.length" class="space-y-1 px-3 text-xs text-muted" role="status" aria-live="polite">
      <p v-for="(message, index) in pending.steering" :key="`steer-${index}`" class="whitespace-pre-wrap break-words">
        <span class="font-semibold text-default">Steering:</span> {{ message }}
      </p>
      <p v-for="(message, index) in pending.followUp" :key="`follow-${index}`" class="whitespace-pre-wrap break-words">
        <span class="font-semibold text-default">Follow-up:</span> {{ message }}
      </p>
    </div>
    <UChatPrompt v-model="draft" :placeholder="responding ? 'Steer Pi or queue a follow-up…' : 'Ask Pi anything…'" :disabled="blocked" :rows="2" :maxrows="10" variant="naked" class="rounded-none border-y border-violet-400/60 px-3 py-2" :ui="{ base: 'font-mono text-sm', footer: 'pt-1' }" autofocus aria-label="Message Pi" @submit="submit()">
      <template #footer>
        <UFieldGroup size="sm" class="ml-auto rounded-none font-mono" role="group" aria-label="Message controls">
          <UTooltip text="Applies to the next message. Pi adapts the level to the model’s capabilities.">
            <USelect id="reasoning-level" v-model="selectedThinkingLevel" :items="reasoningOptions" :disabled="blocked || responding" color="neutral" variant="outline" class="h-8 min-w-0 rounded-none font-mono text-xs font-medium" :ui="{ content: 'font-mono text-xs font-medium' }" aria-label="Reasoning level" />
          </UTooltip>
          <UTooltip v-if="responding" text="Queue follow-up">
            <UButton type="button" icon="i-lucide-list-plus" :disabled="!draft.trim() || blocked" aria-label="Queue follow-up" color="neutral" variant="outline" class="h-8 rounded-none font-mono text-xs font-medium" @click="submit('followUp')" />
          </UTooltip>
          <UButton type="submit" icon="i-lucide-arrow-up" :loading="queuing" :disabled="!draft.trim() || blocked" :aria-label="responding ? 'Steer response' : 'Send message'" color="neutral" variant="outline" class="h-8 rounded-none font-mono text-xs font-medium" />
        </UFieldGroup>
      </template>
    </UChatPrompt>
  </div>
</template>
