<script setup lang="ts">
import { formatShortDate } from '@pi-simple-web/shared/utils/date'
import { formatCost, formatTokens } from '@pi-simple-web/shared/utils/status'
import { truncateTitle } from '@pi-simple-web/shared/utils/title'

const { search, total, filteredSessions, error, isPending, isLoading, refetch, hasNextPage, loadNextPage } = useSessions()
const { data: metrics, error: metricsError, refetch: refetchMetrics } = useSessionMetrics()
const preview = useSessionPreview()

const tipAnchor = shallowRef<HTMLElement | null>(null)
const tipText = ref('')
const tipWide = ref(false)
const tipOpen = ref(false)
const tipUi = computed(() => tipWide.value
  ? { content: 'max-w-sm', text: 'whitespace-normal break-all' }
  : undefined)

watch(filteredSessions, () => {
  tipOpen.value = false
  preview.close()
})

function showTip(target: EventTarget | null) {
  const element = target instanceof HTMLElement ? target.closest<HTMLElement>('[data-tip]') : null
  const text = element?.dataset.tip
  if (!element || !text)
    return
  tipAnchor.value = element
  tipText.value = text
  tipWide.value = 'tipWide' in element.dataset
  tipOpen.value = true
}

function hideTip(event: Event) {
  if (!tipOpen.value)
    return
  if (event instanceof MouseEvent && event.relatedTarget instanceof HTMLElement && tipAnchor.value?.contains(event.relatedTarget))
    return
  if (event instanceof FocusEvent && event.relatedTarget instanceof HTMLElement && tipAnchor.value?.contains(event.relatedTarget))
    return
  tipOpen.value = false
}

const totalUsage = computed(() => metrics.value?.usage || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 })
const missingUsage = computed(() => metrics.value?.missingUsage || 0)
const hasSessions = computed(() => !!metrics.value?.sessions || !!search.value)
function refresh() {
  void refetch()
  void refetchMetrics()
}
const stats = computed(() => [
  { label: 'Total sessions', value: metrics.value?.sessions.toLocaleString() ?? '—', detail: '' },
  { label: 'Workspaces', value: metrics.value?.workspaces.toLocaleString() ?? '—', detail: '' },
  { label: 'Messages', value: metrics.value?.messages.toLocaleString() ?? '—', detail: '' },
  { label: 'Input tokens', value: metrics.value ? formatTokens(totalUsage.value.input) : '—', detail: `Cache read: ${formatTokens(totalUsage.value.cacheRead)} · write: ${formatTokens(totalUsage.value.cacheWrite)}` },
  { label: 'Output tokens', value: metrics.value ? formatTokens(totalUsage.value.output) : '—', detail: '' },
  { label: 'Estimated cost', value: metrics.value ? formatCost(totalUsage.value.cost) : '—', detail: '' },
])
function workspaceName(cwd: string) {
  if (!cwd)
    return 'Unknown'
  return cwd.split(/[\\/]/).filter(Boolean).pop() || cwd
}
useHead({ title: 'Sessions · Autobots' })
</script>

<template>
  <UDashboardPanel id="sessions-overview" class="min-h-0" :ui="{ body: 'gap-6 p-4 sm:p-6 lg:p-8' }">
    <template #header>
      <UDashboardNavbar title="Sessions" icon="i-lucide-layout-dashboard" :ui="{ title: 'font-semibold', right: 'gap-2' }">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <UButton icon="i-lucide-refresh-cw" color="neutral" variant="outline" :loading="isLoading" aria-label="Refresh sessions" @click="refresh()">
            <span class="hidden sm:inline">Refresh</span>
          </UButton>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="grid gap-4 sm:grid-cols-3">
        <div v-for="stat in stats" :key="stat.label" class="rounded-lg border border-default p-5">
          <div>
            <p class="text-sm text-muted">
              {{ stat.label }}
            </p>
            <UTooltip v-if="stat.detail" :text="stat.detail">
              <p tabindex="0" class="mt-2 w-fit text-3xl font-semibold tracking-tight text-highlighted">
                {{ stat.value }}
              </p>
            </UTooltip>
            <p v-else class="mt-2 text-3xl font-semibold tracking-tight text-highlighted">
              {{ stat.value }}
            </p>
          </div>
        </div>
      </div>

      <UAlert v-if="metricsError" color="error" title="Unable to load metrics" description="Refresh to try again." />
      <p v-if="missingUsage" class="text-xs text-muted">
        Usage unavailable for {{ missingUsage }} session(s); totals include only available usage.
      </p>

      <section class="min-w-0 rounded-lg border border-default">
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-default p-4">
          <div class="flex items-center gap-2">
            <h2 class="text-sm font-semibold text-highlighted">
              Session history
            </h2>
            <UBadge color="neutral" variant="subtle" size="sm">
              {{ total }}
            </UBadge>
          </div>
          <div class="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <UInput v-model="search" icon="i-lucide-search" placeholder="Search sessions…" aria-label="Search session history" />
          </div>
        </div>

        <UAlert v-if="error" color="error" title="Unable to load sessions" description="Check access to your Pi session directory, then refresh." class="m-4" />
        <div v-if="isPending && !error" class="space-y-4 p-6" role="status" aria-label="Loading sessions">
          <USkeleton v-for="i in 4" :key="i" class="h-12 w-full" />
        </div>
        <div v-else-if="filteredSessions.length" class="overflow-x-auto" @scroll.passive="preview.close(); tipOpen = false">
          <table class="w-full min-w-[64rem] table-fixed text-left text-sm">
            <thead class="border-b border-default bg-muted/40 text-xs text-muted">
              <tr>
                <th scope="col" class="px-4 py-3 font-medium">
                  Conversation
                </th>
                <th scope="col" class="hidden w-40 px-4 py-3 font-medium md:table-cell">
                  Workspace
                </th>
                <th scope="col" class="w-24 px-4 py-3 text-right font-medium">
                  Messages
                </th>
                <th scope="col" class="w-28 px-4 py-3 text-right font-medium">
                  Input
                </th>
                <th scope="col" class="w-24 px-4 py-3 text-right font-medium">
                  Output
                </th>
                <th scope="col" class="w-24 px-4 py-3 text-right font-medium">
                  <UTooltip text="Recorded API estimate in USD, not necessarily actual subscription spending" :ui="{ content: 'max-w-xs', text: 'whitespace-normal' }">
                    <span tabindex="0">Est. cost</span>
                  </UTooltip>
                </th>
                <th scope="col" class="hidden w-32 px-4 py-3 font-medium sm:table-cell">
                  Last updated
                </th>
                <th scope="col" class="w-10">
                  <span class="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody
              class="divide-y divide-default"
              @mouseover="showTip($event.target)"
              @mouseout="hideTip"
              @focusin="showTip($event.target)"
              @focusout="hideTip"
              @keydown.escape="tipOpen = false"
            >
              <tr v-for="session in filteredSessions" :key="session.id" class="group transition hover:bg-muted/40">
                <td class="px-4 py-4">
                  <NuxtLink
                    :to="`/sessions/${encodeURIComponent(session.id)}`"
                    class="block min-w-0 rounded-md focus-visible:outline-2 focus-visible:outline-primary"
                    @click="preview.close()"
                    @mouseenter="preview.openFor(session, $event)"
                    @mouseleave="preview.leave()"
                    @focus="preview.openFor(session, $event)"
                    @blur="preview.leave()"
                  >
                    <p class="truncate font-medium text-highlighted group-hover:text-primary">
                      {{ truncateTitle(session.name || session.firstMessage || 'Untitled session') }}
                    </p>
                    <p v-if="session.name && session.firstMessage" class="mt-1 truncate text-xs text-muted">
                      {{ session.firstMessage }}
                    </p>
                  </NuxtLink>
                </td>
                <td class="hidden max-w-48 px-4 py-4 md:table-cell">
                  <span tabindex="0" class="block truncate text-muted" :data-tip="session.cwd || undefined" data-tip-wide>{{ workspaceName(session.cwd) }}</span>
                </td>
                <td class="px-4 py-4 text-right tabular-nums text-muted">
                  {{ session.messageCount }}
                </td>
                <td class="px-4 py-4 text-right tabular-nums text-muted">
                  <template v-if="session.usage">
                    <span tabindex="0" :data-tip="`${session.usage.input.toLocaleString()} input tokens (excluding cache)`">{{ formatTokens(session.usage.input) }}</span>
                    <p
                      v-if="session.usage.cacheRead || session.usage.cacheWrite"
                      tabindex="0"
                      class="mt-1 whitespace-nowrap text-xs"
                      :data-tip="`Cache read: ${session.usage.cacheRead.toLocaleString()} tokens; cache write: ${session.usage.cacheWrite.toLocaleString()} tokens`"
                    >
                      R {{ formatTokens(session.usage.cacheRead) }} · W {{ formatTokens(session.usage.cacheWrite) }}
                    </p>
                  </template>
                  <span v-else tabindex="0" data-tip="Usage unavailable">—</span>
                </td>
                <td class="px-4 py-4 text-right tabular-nums text-muted">
                  <span tabindex="0" :data-tip="session.usage ? `${session.usage.output.toLocaleString()} output tokens` : 'Usage unavailable'">{{ session.usage ? formatTokens(session.usage.output) : '—' }}</span>
                </td>
                <td class="px-4 py-4 text-right tabular-nums text-muted">
                  <span tabindex="0" :data-tip="session.usage ? `Recorded API estimate: $${session.usage.cost.toFixed(6)} USD` : 'Usage unavailable'">{{ session.usage ? formatCost(session.usage.cost) : '—' }}</span>
                </td>
                <td class="hidden whitespace-nowrap px-4 py-4 text-xs text-muted sm:table-cell">
                  <time :datetime="session.modified">{{ formatShortDate(session.modified) }}</time>
                </td>
                <td class="pe-3">
                  <NuxtLink
                    :to="`/sessions/${encodeURIComponent(session.id)}`"
                    :aria-label="`Open ${session.name || 'session'}`"
                    class="inline-flex size-6 items-center justify-center rounded-md text-muted transition hover:bg-elevated hover:text-highlighted focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    <UIcon name="i-lucide-chevron-right" class="size-4" />
                  </NuxtLink>
                </td>
              </tr>
            </tbody>
          </table>
          <UTooltip v-if="tipAnchor" v-model:open="tipOpen" :reference="tipAnchor" :text="tipText" :ui="tipUi">
            <span class="hidden" aria-hidden="true" />
          </UTooltip>
          <SessionPreviewPopover
            :session="preview.session.value"
            :anchor="preview.anchor.value"
            :open="preview.open.value"
            side="bottom"
            @update:open="preview.onUpdateOpen"
            @enter-content="preview.enterContent"
            @leave-content="preview.leaveContent"
          />
        </div>
        <div v-else-if="!error" class="flex flex-col items-center px-6 py-16 text-center">
          <UIcon name="i-lucide-messages-square" class="mb-4 size-10 text-dimmed" />
          <h3 class="font-semibold">
            {{ hasSessions ? 'No matching conversations' : 'No sessions yet' }}
          </h3>
          <p class="mt-2 max-w-sm text-sm text-muted">
            {{ hasSessions ? 'Try another search.' : 'Start a new conversation with Pi.' }}
          </p>
          <UButton v-if="!hasSessions" to="/new" icon="i-lucide-plus" class="mt-4">
            New conversation
          </UButton>
          <UButton v-if="hasSessions" class="mt-4" color="neutral" variant="outline" @click="search = ''">
            Clear search
          </UButton>
        </div>
        <SessionLoadMore :has-more="hasNextPage" :loading="isLoading" :failed="!!error" @load="loadNextPage({ cancelRefetch: false })" />
      </section>
    </template>
  </UDashboardPanel>
</template>
