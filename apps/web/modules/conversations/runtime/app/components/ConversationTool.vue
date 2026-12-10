<script setup lang="ts">
import type { ConversationBlock } from '@pi-simple-web/shared/types/conversation'

const props = defineProps<{ block: ConversationBlock, busy?: boolean }>()
const expanded = ref(false)
const expandedDiff = ref(false)
const args = computed(() => props.block.arguments || {})
const name = computed(() => props.block.name || 'tool')
const isShell = computed(() => name.value === 'bash' || name.value === 'powershell')
const isFile = computed(() => name.value === 'read' || name.value === 'edit' || name.value === 'write')
const path = computed(() => String(args.value.path || args.value.file_path || (name.value === 'read' ? props.block.text : '') || '…'))
const range = computed(() => {
  if (name.value !== 'read' || (args.value.offset == null && args.value.limit == null))
    return ''
  const start = args.value.offset == null ? 1 : Number(args.value.offset)
  if (!Number.isFinite(start))
    return ''
  if (args.value.limit == null)
    return `:${start}`
  const limit = Number(args.value.limit)
  if (!Number.isFinite(limit))
    return `:${start}`
  return `:${start}-${start + limit - 1}`
})
const command = computed(() => String(args.value.command || props.block.text || '…'))
const state = computed(() => props.block.result ? (props.block.result.isError ? 'error' : 'success') : props.busy ? 'pending' : 'unknown')
const hideRead = computed(() => name.value === 'read' && !props.block.result?.isError && !expanded.value)
const diffLines = computed(() => {
  if (props.block.result?.isError || !props.block.result?.diff)
    return []
  return props.block.result.diff.split('\n')
})
const visibleDiff = computed(() => expandedDiff.value ? diffLines.value : diffLines.value.slice(0, 40))
</script>

<template>
  <section class="pi-tool" :class="`pi-tool-${state}`" :aria-label="`${name} tool ${state}`">
    <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <strong v-if="isShell" class="min-w-0 whitespace-pre-wrap break-words">{{ name === 'bash' ? '$' : 'PS>' }} {{ command }}</strong>
      <template v-else>
        <strong>{{ name }}</strong>
        <span v-if="isFile" class="pi-path break-all">{{ path }}<span class="pi-range">{{ range }}</span></span>
      </template>
      <span v-if="isShell && args.timeout" class="pi-tool-muted">(timeout {{ args.timeout }}s)</span>
      <span v-if="state === 'pending'" class="pi-tool-muted" role="status">running…</span>
      <span v-else-if="state === 'error'" class="pi-tool-error-label">failed</span>
      <button v-if="name === 'read' && block.result" type="button" class="pi-expand" :aria-expanded="expanded" @click="expanded = !expanded">
        ({{ expanded ? 'click to collapse' : 'click to expand' }})
      </button>
    </div>
    <ConversationText v-if="!isFile && !isShell" :text="block.text || ''" preformatted :preview="10" class="mt-3 pi-tool-muted" />
    <ConversationText v-if="name === 'write' && typeof args.content === 'string'" :text="args.content" preformatted :preview="10" class="mt-3 pi-tool-muted" />
    <div v-if="diffLines.length" class="mt-3 overflow-x-auto" aria-label="Edit diff">
      <pre v-for="(line, index) in visibleDiff" :key="index" :class="line.startsWith('+') ? 'pi-diff-added' : line.startsWith('-') ? 'pi-diff-removed' : 'pi-tool-muted'">{{ line || ' ' }}</pre>
      <button v-if="diffLines.length > 40" type="button" class="pi-expand mt-2" :aria-expanded="expandedDiff" @click="expandedDiff = !expandedDiff">
        {{ expandedDiff ? 'Collapse diff' : `Show ${diffLines.length - 40} more lines` }}
      </button>
    </div>
    <div v-else-if="block.result && !hideRead" class="mt-3 space-y-3 pi-tool-muted">
      <template v-for="(result, index) in block.result.blocks" :key="index">
        <img v-if="result.type === 'image'" :src="result.src" alt="Tool attachment" loading="lazy" class="max-h-96 max-w-full object-contain">
        <ConversationText v-else :text="result.text || ''" preformatted :preview="name === 'read' && expanded ? undefined : isShell ? 5 : 10" :tail="isShell" />
      </template>
    </div>
  </section>
</template>
