import type { SessionPage } from '@pi-simple-web/shared/sessions/types/sessions'
import { useInfiniteQuery } from '@pinia/colada'

export function useSessions() {
  const search = useState('session-search', () => '')
  const debouncedSearch = useState('session-search-debounced', () => '')
  const apiBase = useRuntimeConfig().public.apiBase

  let searchTimer: ReturnType<typeof setTimeout> | undefined
  watch(search, (value) => {
    clearTimeout(searchTimer)
    const trimmed = value.trim()
    if (!trimmed) {
      debouncedSearch.value = ''
      return
    }
    searchTimer = setTimeout(() => {
      debouncedSearch.value = trimmed
    }, 150)
  })
  onScopeDispose(() => clearTimeout(searchTimer))

  const query = useInfiniteQuery<SessionPage, Error, number>(() => {
    // Capture filters with the key so an in-flight page cannot use newer filters.
    const term = debouncedSearch.value
    return {
      key: ['sessions', 'list', term],
      initialPageParam: 0,
      staleTime: 5000,
      query: ({ pageParam, signal }) => $fetch<SessionPage>('/api/sessions', {
        baseURL: apiBase,
        credentials: 'include',
        signal,
        query: { offset: pageParam, limit: 10, search: term },
      }),
      getNextPageParam: page => page.nextOffset,
    }
  })
  const data = computed(() => {
    const pages = query.data.value?.pages
    if (!pages || !pages.length)
      return []
    if (pages.length === 1)
      return pages[0]!.items
    // Sessions can move between offset pages when updated externally.
    const unique = new Map(pages.flatMap(page => page.items).map(session => [session.id, session]))
    return [...unique.values()]
  })
  const total = computed(() => query.data.value?.pages[0]?.total || 0)
  return { ...query, data, total, search, filteredSessions: data }
}
