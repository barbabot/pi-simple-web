import type { SessionDetail, SessionStatus } from '@pi-simple-web/shared/sessions/types/sessions'
import type { Ref } from 'vue'

// Prefer a resumable observer. Idle/external sessions need only a file-version
// check, backing off to once a minute and doing no work in hidden tabs.
export function useSessionUpdates(id: Ref<string>, session: Ref<SessionDetail | undefined>, refetch: () => Promise<unknown>) {
  const { state, connect, disconnect, hasTransport } = useConversation()
  const cache = useQueryCache()
  const apiBase = useRuntimeConfig().public.apiBase
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | undefined
  let generation = 0
  let interval = 15_000
  let mounted = false

  function stopPolling() {
    generation++
    clearTimeout(timer)
    timer = undefined
    controller?.abort()
    controller = undefined
  }

  async function check(token: number, currentId: string) {
    if (!mounted || document.hidden || token !== generation)
      return
    try {
      if (!hasTransport(currentId))
        await connect(currentId)
      if (token !== generation || document.hidden || (state.value.id === currentId && state.value.busy))
        return
      if (!session.value)
        return
      controller = new AbortController()
      const latest = await $fetch<{ version: string, environment: Pick<SessionStatus, 'workspace' | 'gitBranch' | 'autoCompaction'> }>(`/api/sessions/${encodeURIComponent(currentId)}/version`, {
        baseURL: apiBase,
        credentials: 'include',
        signal: controller.signal,
      })
      if (token !== generation)
        return
      if (latest.version !== session.value?.version) {
        interval = 15_000
        await refetch()
      }
      else {
        interval = Math.min(60_000, interval * 2)
        const current = session.value
        if (current && Object.entries(latest.environment).some(([key, value]) => current.status[key as keyof SessionStatus] !== value)) {
          cache.setQueryData(['sessions', currentId], { ...current, status: { ...current.status, ...latest.environment } })
        }
      }
    }
    catch {
      interval = Math.min(60_000, interval * 2)
      // A transient version-check failure shouldn't hide already loaded history.
    }
    finally {
      if (mounted && !document.hidden && token === generation)
        timer = setTimeout(() => void check(token, currentId), interval)
    }
  }

  function startChecking() {
    stopPolling()
    if (!document.hidden) {
      interval = 15_000
      void check(generation, id.value)
    }
  }

  function onVisibilityChange() {
    if (document.hidden) {
      // Pause idle version polling in hidden tabs without killing an active live stream.
      stopPolling()
      return
    }
    startChecking()
  }

  function onOnline() {
    if (!document.hidden && !hasTransport(id.value))
      startChecking()
  }

  watch(id, (_value, previous) => {
    if (mounted) {
      stopPolling()
      if (previous)
        disconnect(previous)
      startChecking()
    }
  })

  onMounted(() => {
    mounted = true
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('online', onOnline)
    startChecking()
  })

  onBeforeUnmount(() => {
    mounted = false
    stopPolling()
    disconnect(id.value)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('online', onOnline)
  })
}
