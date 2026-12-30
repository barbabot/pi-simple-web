<script setup lang="ts">
import type { HistoryMessage, SessionHistory } from '@pi-simple-web/shared/sessions/types/history'
import type { SessionDetail } from '@pi-simple-web/shared/sessions/types/sessions'

const props = defineProps<{ sessionId: string, responding: boolean, draft: string }>()
const emit = defineEmits<{ navigate: [session: SessionDetail, editorText: string | null], edit: [] }>()
const open = defineModel<boolean>('open', { required: true })
const baseURL = useRuntimeConfig().public.apiBase
const autofocus = import.meta.client && window.matchMedia('(pointer: fine)').matches
const url = computed(() => `/api/conversations/${encodeURIComponent(props.sessionId)}/history`)
const history = shallowRef<SessionHistory>()
const search = ref('')
const selected = ref(0)
const list = useTemplateRef<HTMLElement>('list')
const loading = ref(false)
const navigating = ref(false)
const error = ref('')
const retry = ref(0)
const replaceDraft = shallowRef<HistoryMessage>()
let focusEditor = false

const matches = computed(() => {
  const messages = history.value?.messages ?? []
  const term = search.value.trim().toLowerCase()
  return term ? messages.filter(message => message.text.toLowerCase().includes(term)) : messages
})

function preview(message: HistoryMessage) {
  const term = search.value.trim().toLowerCase()
  const offset = term ? Math.max(0, message.text.toLowerCase().indexOf(term) - 24) : 0
  return (offset ? '…' : '') + message.text.slice(offset, offset + 240)
}

function reveal(block: ScrollLogicalPosition) {
  list.value?.children[selected.value]?.scrollIntoView({ block })
}

watch(matches, async (messages) => {
  const current = messages.findIndex(message => message.position === history.value?.current)
  selected.value = search.value.trim() ? 0 : Math.max(0, current)
  await nextTick()
  reveal('center')
})

watch([open, () => props.responding, retry], async ([show], _, onCleanup) => {
  replaceDraft.value = undefined
  error.value = ''
  history.value = undefined
  if (!show) {
    search.value = ''
    return
  }
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  loading.value = true
  try {
    const data = await $fetch<SessionHistory>(url.value, { baseURL, credentials: 'include', signal: controller.signal })
    if (!controller.signal.aborted)
      history.value = data
  }
  catch {
    if (!controller.signal.aborted)
      error.value = 'Unable to load conversation history.'
  }
  finally {
    if (!controller.signal.aborted)
      loading.value = false
  }
})

async function select(message: HistoryMessage, confirmed = false) {
  if (!history.value || props.responding || navigating.value || error.value)
    return
  if (message.role === 'assistant' && message.position === history.value.current) {
    open.value = false
    return
  }
  if (message.role === 'user' && props.draft.trim() && props.draft !== message.text && !confirmed) {
    replaceDraft.value = message
    return
  }
  navigating.value = true
  replaceDraft.value = undefined
  try {
    const { session, editorText } = await $fetch<{ session: SessionDetail, editorText: string | null }>(url.value, {
      baseURL,
      method: 'POST',
      credentials: 'include',
      retry: 0,
      body: { version: history.value.version, position: message.position },
    })
    emit('navigate', session, editorText)
    focusEditor = editorText !== null
    open.value = false
  }
  catch (cause) {
    error.value = (cause as { data?: { statusMessage?: string } }).data?.statusMessage || 'Unable to switch branches. Reload history to try again.'
  }
  finally {
    navigating.value = false
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || !matches.value.length || navigating.value)
    return
  if (event.key === 'Enter') {
    event.preventDefault()
    if (!event.repeat)
      void select(matches.value[selected.value]!)
    return
  }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
    return
  event.preventDefault()
  const next = selected.value + (event.key === 'ArrowUp' ? -1 : 1)
  selected.value = Math.max(0, Math.min(matches.value.length - 1, next))
  reveal('nearest')
}

function onClosed() {
  if (focusEditor)
    emit('edit')
  focusEditor = false
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Conversation history"
    description="Select your message to edit it, or a reply to continue from there."
    :dismissible="!navigating"
    :close="!navigating"
    :ui="{ content: 'sm:max-w-2xl max-sm:max-h-[92dvh]', body: 'flex min-h-0 flex-col gap-3 p-3 sm:p-4' }"
    @after:enter="reveal('center')"
    @after:leave="onClosed"
  >
    <template #body>
      <template v-if="replaceDraft">
        <p class="text-sm">
          Replace your unsent draft with this message?
        </p>
        <p class="line-clamp-4 whitespace-pre-wrap break-words rounded-md bg-elevated p-3 text-sm text-muted">
          {{ replaceDraft.text }}
        </p>
        <div class="flex justify-end gap-2">
          <UButton label="Cancel" color="neutral" variant="ghost" @click="replaceDraft = undefined" />
          <UButton label="Replace draft" @click="select(replaceDraft, true)" />
        </div>
      </template>
      <template v-else>
        <UInput
          v-model="search"
          icon="i-lucide-search"
          placeholder="Search messages…"
          aria-label="Search messages"
          role="combobox"
          aria-controls="history-messages"
          aria-expanded="true"
          :aria-activedescendant="matches.length ? `history-message-${selected}` : undefined"
          class="w-full shrink-0"
          :disabled="navigating"
          :autofocus="autofocus"
          @keydown="onKeydown"
        />
        <p v-if="history?.current === null && matches.length" class="text-xs text-primary">
          Current position: before the first message
        </p>
        <p v-if="responding" role="status" class="text-sm text-muted">
          You can switch branches when Pi finishes responding.
        </p>
        <div v-if="error" class="flex items-center justify-between gap-2">
          <p role="alert" class="text-sm text-error">
            {{ error }}
          </p>
          <UButton label="Reload" color="neutral" variant="outline" @click="retry++" />
        </div>
        <p v-else-if="loading || navigating" role="status" class="text-sm text-muted">
          {{ loading ? 'Loading history…' : 'Switching branches…' }}
        </p>
        <p v-else-if="!matches.length" role="status" class="text-sm text-muted">
          {{ search.trim() ? 'No matching messages.' : 'No messages yet.' }}
        </p>
        <div id="history-messages" ref="list" role="listbox" aria-label="Conversation messages" class="max-h-[60dvh] min-h-0 overflow-y-auto overscroll-contain">
          <button
            v-for="(message, index) in matches"
            :id="`history-message-${index}`"
            :key="message.position"
            type="button"
            role="option"
            tabindex="-1"
            :aria-selected="selected === index"
            :disabled="responding || navigating || !!error"
            class="flex w-full items-center gap-2 rounded-md py-2 pe-2 text-start text-sm enabled:cursor-pointer enabled:hover:bg-elevated"
            :class="selected === index ? 'bg-primary/10' : ''"
            :style="{ paddingInlineStart: `${0.5 + (search.trim() ? 0 : Math.min(message.depth, 6))}rem` }"
            @mousedown.prevent
            @click="select(message)"
          >
            <span aria-hidden="true" class="shrink-0 font-mono text-dimmed">
              {{ search.trim() || !message.fork ? '│' : message.fork === 'last' ? '└' : '├' }}
            </span>
            <span class="min-w-0 flex-1">
              <span class="flex items-center gap-2 text-xs font-medium">
                <span :class="message.role === 'user' ? 'text-primary' : 'text-muted'">{{ message.role === 'user' ? 'You' : 'Assistant' }}</span>
                <span v-if="message.position === history?.current" class="text-primary">● Current</span>
              </span>
              <span class="block truncate text-toned">{{ preview(message) }}</span>
            </span>
          </button>
        </div>
        <p class="hidden text-xs text-muted sm:block">
          ↑ ↓ Navigate · Enter Select · Esc Close
        </p>
      </template>
    </template>
  </UModal>
</template>
