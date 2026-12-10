<script setup lang="ts">
import type { SessionSummary } from '@pi-simple-web/shared/sessions/types/sessions'

defineProps<{ collapsed: boolean }>()

const route = useRoute()
const queryCache = useQueryCache()
const preview = useSessionPreview()
const activeId = computed(() => String(route.params.id ?? ''))

let preloadTimer: ReturnType<typeof setTimeout> | undefined

function cancelPreload() {
  if (preloadTimer !== undefined) {
    clearTimeout(preloadTimer)
    preloadTimer = undefined
  }
}

function preloadSession(id: string) {
  // Refresh only stale entries and reuse any request already in flight.
  void queryCache.refresh(queryCache.ensure(sessionQueryOptions(id))).catch(() => {
    // Prefetch failures should not interrupt navigation; the page handles errors.
  })
}

function schedulePreload(id: string) {
  cancelPreload()
  preloadTimer = setTimeout(() => {
    preloadTimer = undefined
    preloadSession(id)
  }, 80)
}

function onItemMouseEnter(session: SessionSummary, event: MouseEvent) {
  schedulePreload(session.id)
  preview.openFor(session, event)
}

function onItemMouseLeave() {
  cancelPreload()
  preview.leave()
}

function onItemFocus(session: SessionSummary, event: FocusEvent) {
  preloadSession(session.id)
  preview.openFor(session, event)
}

onBeforeUnmount(cancelPreload)

const { data: sessions, filteredSessions, search, error, isPending, isLoading, refetch, hasNextPage, loadNextPage } = useSessions()
watch(filteredSessions, preview.close)

const groups = computed(() => {
  const named: SessionSummary[] = []
  const other: SessionSummary[] = []
  for (const session of filteredSessions.value) {
    if (session.name)
      named.push(session)
    else
      other.push(session)
  }
  const result: Array<{ label: string, sessions: SessionSummary[] }> = []
  if (named.length)
    result.push({ label: 'Named sessions', sessions: named })
  if (other.length)
    result.push({ label: 'Conversations', sessions: other })
  return result
})
</script>

<template>
  <UButton to="/new" color="primary" class="shrink-0" icon="i-lucide-plus" :label="collapsed ? undefined : 'New conversation'" :block="!collapsed" :square="collapsed" aria-label="New conversation" />
  <UNavigationMenu
    :items="[{ label: 'All sessions', icon: 'i-lucide-layout-dashboard', to: '/', exact: true }]"
    :collapsed="collapsed"
    orientation="vertical"
    class="shrink-0"
  />
  <template v-if="!collapsed">
    <div class="flex shrink-0 flex-col gap-2">
      <UInput v-model="search" icon="i-lucide-search" placeholder="Search sessions…" aria-label="Search sessions" class="w-full" />
    </div>
    <div class="flex shrink-0 items-center justify-between px-2">
      <span class="text-xs font-medium text-muted">SESSION HISTORY</span>
      <UButton icon="i-lucide-refresh-cw" size="xs" color="neutral" variant="ghost" :loading="isLoading" aria-label="Refresh session history" @click="refetch()" />
    </div>
    <p v-if="error" class="px-2 text-xs text-error" role="alert">
      Unable to load sessions. Try refreshing.
    </p>
    <p v-if="isPending && !error" class="px-2 text-xs text-muted" role="status">
      Loading sessions…
    </p>
    <nav v-if="!isPending || sessions.length" aria-label="Session history" class="min-h-0 flex-1 space-y-6 overflow-y-auto" @scroll.passive="preview.close()">
      <div v-for="group in groups" :key="group.label">
        <h2 v-if="group.label !== 'Conversations'" class="mb-2 px-2 text-xs font-medium text-muted">
          {{ group.label }}
        </h2>
        <div class="space-y-0.5">
          <NuxtLink
            v-for="session in group.sessions"
            :key="session.id"
            :to="`/sessions/${encodeURIComponent(session.id)}`"
            :aria-current="activeId === session.id ? 'page' : undefined"
            class="group flex min-w-0 items-center gap-2 rounded-md px-2 py-2 text-sm transition focus-visible:outline-2 focus-visible:outline-primary"
            :class="activeId === session.id ? 'bg-primary/10 text-primary' : 'text-toned hover:bg-elevated hover:text-highlighted'"
            @click="preview.close()"
            @mouseenter="onItemMouseEnter(session, $event)"
            @mouseleave="onItemMouseLeave"
            @focus="onItemFocus(session, $event)"
            @blur="preview.leave()"
          >
            <UIcon name="i-lucide-message-square" class="size-4 shrink-0 opacity-60" />
            <span class="truncate">{{ session.name || session.firstMessage || 'Untitled session' }}</span>
          </NuxtLink>
        </div>
      </div>
      <p v-if="!groups.length" class="px-2 text-xs text-muted">
        {{ search ? 'No matching sessions.' : 'No sessions yet.' }}
      </p>
      <SessionLoadMore :has-more="hasNextPage" :loading="isLoading" :failed="!!error" @load="loadNextPage({ cancelRefetch: false })" />
    </nav>
    <SessionPreviewPopover
      :session="preview.session.value"
      :anchor="preview.anchor.value"
      :open="preview.open.value"
      side="right"
      @update:open="preview.onUpdateOpen"
      @enter-content="preview.enterContent"
      @leave-content="preview.leaveContent"
    />
  </template>
</template>
