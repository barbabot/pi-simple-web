import type { ConversationEvent, ConversationQueue, StreamingBehavior, ThinkingLevel } from '@pi-simple-web/shared/conversations/types/conversation'
import type { SessionDetail, SessionStatus } from '@pi-simple-web/shared/sessions/types/sessions'
import type { ConversationEntry } from '@pi-simple-web/shared/types/conversation'
import { readConversationStream } from '@pi-simple-web/shared/conversations/utils/stream'
import { useSessionRefresh } from '#sessions/app/composables/useSessionRefresh'

// A detached POST finishes in the background without owning the visible state.
// POSTs must never be replayed when a connection drops.
let transport: { id: string, kind: 'post' | 'get', controller: AbortController, received: boolean } | undefined

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout>
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted)
      finish()
  })
}

function waitForVisible(signal: AbortSignal) {
  if (!document.hidden || signal.aborted)
    return Promise.resolve()
  return new Promise<void>((resolve) => {
    function finish() {
      if (document.hidden && !signal.aborted)
        return
      document.removeEventListener('visibilitychange', finish)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    document.addEventListener('visibilitychange', finish)
    signal.addEventListener('abort', finish, { once: true })
  })
}

async function fetchStream(url: string, init: RequestInit & { signal: AbortSignal }) {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), init.method === 'POST' ? 60_000 : 20_000)
  try {
    return await fetch(url, { ...init, credentials: 'include', cache: 'no-store', signal: AbortSignal.any([init.signal, timeout.signal]) })
  }
  finally {
    // Only time out the handshake, never a healthy long-running response.
    clearTimeout(timer)
  }
}

export function useConversation() {
  const state = useState('pi-conversation', () => ({
    id: '',
    busy: false,
    connected: false,
    reconnecting: false,
    error: '',
    branch: null as ConversationEntry[] | null,
    status: null as SessionStatus | null,
    queue: { steering: [], followUp: [] } as ConversationQueue,
  }))
  const route = useRoute()
  const queryCache = useQueryCache()
  const refreshSessions = useSessionRefresh()
  const apiBase = useRuntimeConfig().public.apiBase.replace(/\/$/, '')

  function patchCachedSession(sessionId: string, branch: ConversationEntry[], status?: SessionStatus) {
    if (!sessionId)
      return
    const existing = queryCache.getQueryData<SessionDetail>(['sessions', sessionId])
    if (!existing)
      return
    const nextStatus = status ?? existing.status
    queryCache.setQueryData<SessionDetail>(['sessions', sessionId], {
      ...existing,
      branch,
      entryCount: Math.max(existing.entryCount, branch.length),
      modified: new Date().toISOString(),
      status: nextStatus,
      usage: {
        input: nextStatus.input,
        output: nextStatus.output,
        cacheRead: nextStatus.cacheRead,
        cacheWrite: nextStatus.cacheWrite,
        cost: nextStatus.cost,
      },
    })
  }

  async function consume(response: Response, current: NonNullable<typeof transport>) {
    const pending = new Map<string, ConversationEntry>()
    let frame: ReturnType<typeof setTimeout> | undefined
    function flush() {
      clearTimeout(frame)
      frame = undefined
      if (!pending.size || transport !== current)
        return
      const branch = [...(state.value.branch || [])]
      if (pending.size === 1) {
        const entry = pending.values().next().value!
        const lastIndex = branch.length - 1
        if (lastIndex >= 0 && branch[lastIndex]!.id === entry.id) {
          branch[lastIndex] = entry
        }
        else {
          const index = branch.findIndex(item => item.id === entry.id)
          if (index === -1)
            branch.push(entry)
          else
            branch[index] = entry
        }
      }
      else {
        const indexes = new Map(branch.map((entry, index) => [entry.id, index]))
        for (const entry of pending.values()) {
          const index = indexes.get(entry.id)
          if (index === undefined) {
            indexes.set(entry.id, branch.length)
            branch.push(entry)
          }
          else {
            branch[index] = entry
          }
        }
      }
      pending.clear()
      state.value.branch = markRaw(branch)
    }
    try {
      return await readConversationStream(response, (event: ConversationEvent) => {
        if (transport !== current) {
          if (event.type === 'started') {
            current.id = event.id
            current.received = true
          }
          return
        }
        if (event.type === 'message') {
          pending.set(event.entry.id, event.entry)
          frame ??= setTimeout(flush, 16)
          return
        }
        flush()
        if ('status' in event && event.status)
          state.value.status = event.status
        if (event.type === 'started') {
          const firstStart = !current.id
          current.id = event.id
          current.received = true
          state.value.error = ''
          state.value.id = event.id
          state.value.busy = true
          state.value.connected = true
          state.value.reconnecting = false
          state.value.branch = markRaw(event.branch)
          void refreshSessions().catch(() => {})
          if (current.kind === 'post' && firstStart && route.path === '/new')
            void navigateTo(`/sessions/${encodeURIComponent(event.id)}`)
        }
        else if (event.type === 'conversation' || event.type === 'done') {
          state.value.branch = markRaw(event.branch)
          if (event.type === 'done') {
            state.value.reconnecting = false
            patchCachedSession(state.value.id, event.branch, event.status)
          }
        }
        else if (event.type === 'queue') {
          state.value.queue = event.queue
        }
        else if (event.type === 'error') {
          state.value.error = event.message
        }
      })
    }
    finally {
      flush()
      clearTimeout(frame)
    }
  }

  async function recover(current: NonNullable<typeof transport>, isReconnect = false): Promise<boolean> {
    let attempt = 0
    if (isReconnect && transport === current)
      state.value.reconnecting = true
    while (!current.controller.signal.aborted) {
      if (transport !== current)
        return false
      // Keep the run alive server-side, but don't reconnect a hidden browser.
      if (document.hidden) {
        await waitForVisible(current.controller.signal)
        continue
      }
      try {
        const response = await fetchStream(`${apiBase}/api/conversations/${encodeURIComponent(current.id)}/events`, { signal: current.controller.signal })
        if (transport !== current)
          return false
        if ([204, 404, 405, 501].includes(response.status))
          return false // No owned agent (including sessions edited by an external CLI).
        if (!response.ok)
          throw new Error('Unable to reconnect to this response.')
        state.value.connected = true
        state.value.reconnecting = false
        const completed = await consume(response, current)
        if (transport !== current)
          return completed
        state.value.connected = false
        if (completed)
          return true
        // Stream dropped before done; mark reconnecting for subsequent attempts.
        state.value.reconnecting = true
      }
      catch {
        if (current.controller.signal.aborted || transport !== current)
          return false
        state.value.connected = false
        if (current.received || current.kind === 'post')
          state.value.reconnecting = true
      }
      if (attempt >= 4) {
        state.value.reconnecting = false
        if (current.received)
          state.value.error = 'Live updates are unavailable. The agent may still be running; this page will check saved progress.'
        return false // Fall back to the page's backed-off version checks.
      }
      await delay(Math.min(30_000, 500 * 2 ** Math.min(attempt++, 6)), current.controller.signal)
    }
    return false
  }

  function finish(current: NonNullable<typeof transport>, completed = false) {
    const shouldRefresh = !current.controller.signal.aborted && (current.received || (transport === current && state.value.busy))
    if (transport === current) {
      state.value.connected = false
      state.value.reconnecting = false
      state.value.busy = false
      state.value.queue = { steering: [], followUp: [] }
      if (completed && queryCache.getQueryData(['sessions', current.id]))
        state.value.branch = null
      transport = undefined
    }
    if (shouldRefresh) {
      // Refresh authoritative session state in the background without blocking
      // the composer or flashing reconnect UI after completion.
      void refreshSessions().then(() => {
        if (!state.value.busy && state.value.id === current.id && queryCache.getQueryData(['sessions', current.id]))
          state.value.branch = null
      }).catch(() => {})
    }
  }

  function hasTransport(id: string) {
    return transport?.id === id
  }

  async function connect(id: string) {
    if (transport?.id === id)
      return
    if (transport?.kind === 'get')
      transport.controller.abort()
    const current = { id, kind: 'get' as const, controller: new AbortController(), received: false }
    transport = current
    // Keep a known live snapshot while reconnecting to the same session.
    if (state.value.id !== id) {
      state.value = { id, busy: false, connected: false, reconnecting: false, error: '', branch: null, status: null, queue: { steering: [], followUp: [] } }
    }
    let completed = false
    try {
      completed = await recover(current, false)
    }
    finally {
      finish(current, completed)
    }
  }

  function disconnect(id: string) {
    if (transport?.id === id) {
      // Detach POST state, not the request: the submitted agent keeps running.
      if (transport.kind === 'get')
        transport.controller.abort()
      transport = undefined
      state.value.connected = false
      state.value.reconnecting = false
      state.value.busy = false
      state.value.branch = null
    }
    if (!state.value.busy && state.value.id === id && state.value.error)
      state.value.error = ''
  }

  async function send(message: string, id?: string, thinkingLevel?: ThinkingLevel) {
    if ((state.value.busy && state.value.id === (id || '')) || !message.trim())
      return false
    if (transport?.kind === 'get')
      transport.controller.abort()
    const current = { id: id || '', kind: 'post' as const, controller: new AbortController(), received: false }
    transport = current
    state.value = { id: id || '', busy: true, connected: false, reconnecting: false, error: '', branch: null, status: null, queue: { steering: [], followUp: [] } }
    void refreshSessions().catch(() => {})
    let completed = false
    try {
      const response = await fetchStream(`${apiBase}/api/conversations`, {
        method: 'POST',
        signal: current.controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, id, thinkingLevel }),
      })
      if (!response.ok) {
        const error = await response.json().catch(() => null)
        throw new Error(error?.statusMessage || 'Unable to send your message.')
      }
      try {
        completed = await consume(response, current)
      }
      catch {
        // The agent continues running; attach a GET observer below.
      }
      if (transport !== current)
        return true
      if (!completed) {
        if (!current.id)
          throw new Error('Connection lost before the session ID was received. Check session history before retrying.')
        state.value.connected = false
        completed = await recover(current, true)
      }
      return true
    }
    catch (error) {
      if (transport !== current)
        return false
      const networkError = error instanceof Error && ['TypeError', 'AbortError', 'TimeoutError'].includes(error.name)
      // A POST can be accepted even when its response headers never reach us.
      // For an existing ID, try observing it; never repeat the submission.
      if (networkError && current.id && !current.received) {
        completed = await recover(current, true)
        if (current.received)
          return true
      }
      if (transport !== current)
        return false
      state.value.error = networkError
        ? 'Connection lost before the response was confirmed. Check session history before retrying; the agent may still be running.'
        : error instanceof Error ? error.message : 'Unable to send your message.'
      return false
    }
    finally {
      finish(current, completed)
    }
  }

  async function queue(message: string, id: string, streamingBehavior: StreamingBehavior) {
    if (!message.trim() || !id)
      return false
    state.value.error = ''
    void refreshSessions().catch(() => {})
    try {
      await $fetch('/api/conversations', { baseURL: apiBase, credentials: 'include', method: 'POST', body: { message, id, streamingBehavior } })
      void refreshSessions().catch(() => {})
      return true
    }
    catch (error) {
      const failure = error as { data?: { statusMessage?: string }, message?: string }
      if (state.value.id === id)
        state.value.error = failure.data?.statusMessage || failure.message || 'Unable to queue your message.'
      return false
    }
  }
  return { state, send, queue, connect, disconnect, hasTransport }
}
