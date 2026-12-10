import type { AgentSession } from '@earendil-works/pi-coding-agent'
import type { ConversationEvent, StreamingBehavior, ThinkingLevel } from '@pi-simple-web/shared/conversations/types/conversation'
import type { SessionStatus } from '@pi-simple-web/shared/sessions/types/sessions'
import { thinkingLevels } from '@pi-simple-web/shared/conversations/types/conversation'
import { conversationEntry } from '../../../../sessions/runtime/server/services/sessions.ts'

export interface StreamConversationOptions {
  coalesceMs?: number
  onSubscribed?: () => void
}

export function validateConversationInput(body: unknown): { message: string, id?: string, streamingBehavior?: StreamingBehavior, thinkingLevel?: ThinkingLevel } {
  if (!body || typeof body !== 'object')
    throw new Error('A message is required.')
  const { message, id, streamingBehavior, thinkingLevel } = body as Record<string, unknown>
  if (typeof message !== 'string' || !message.trim())
    throw new Error('A message is required.')
  if (message.length > 100_000)
    throw new Error('Message is too long (maximum 100,000 characters).')
  if (id !== undefined && (typeof id !== 'string' || !id || id.length > 200))
    throw new Error('Invalid session ID.')
  if (streamingBehavior !== undefined && streamingBehavior !== 'steer' && streamingBehavior !== 'followUp') {
    throw new Error('Invalid streaming behavior.')
  }
  if (streamingBehavior !== undefined && !id)
    throw new Error('Queued messages require a session ID.')
  if (thinkingLevel !== undefined && !thinkingLevels.includes(thinkingLevel as ThinkingLevel))
    throw new Error('Invalid reasoning level.')
  if (thinkingLevel !== undefined && streamingBehavior !== undefined)
    throw new Error('Reasoning level cannot change during an active response.')
  return { message: message.trim(), id: id as string | undefined, ...(streamingBehavior ? { streamingBehavior } : {}), ...(thinkingLevel !== undefined ? { thinkingLevel: thinkingLevel as ThinkingLevel } : {}) }
}

// Keep the session and its observer alive if an input hook finishes just as the
// original run settles. prompt() can then start another run on the same session.
export function createConversationRun(session: Pick<AgentSession, 'prompt'>) {
  const pending = new Set<Promise<unknown>>()
  let accepting = true
  return {
    async submit(message: string, streamingBehavior: StreamingBehavior) {
      if (!accepting)
        throw new Error('This response has finished. Send a new message instead.')
      const request = session.prompt(message, { streamingBehavior })
      pending.add(request)
      try {
        return await request
      }
      finally {
        pending.delete(request)
      }
    },
    async finish() {
      while (pending.size) await Promise.allSettled([...pending])
      accepting = false
    },
  }
}

// The browser stream is only an observer; disconnecting must not stop the agent.
export function createConversationEmitter(stream: { push: (data: string) => Promise<unknown>, onClosed: (callback: () => void) => unknown }) {
  let closed = false
  let writing = false
  const pending = new Map<string, ConversationEvent>()
  const waiters = new Set<() => void>()
  function settle() {
    for (const resolve of waiters)
      resolve()
    waiters.clear()
  }
  function stop() {
    closed = true
    pending.clear()
    settle()
  }
  stream.onClosed(stop)
  async function pump() {
    writing = true
    try {
      while (pending.size) {
        if (closed)
          break
        const [key, message] = pending.entries().next().value!
        pending.delete(key)
        // Await backpressure. Slow observers retain only the latest unsent
        // version of each message/status, not a queue of serialized histories.
        await stream.push(JSON.stringify(message))
      }
    }
    catch {
      stop()
    }
    finally {
      writing = false
      settle()
    }
  }
  function emit(message: ConversationEvent) {
    if (closed)
      return
    if (message.type === 'done') {
      // The authoritative final snapshot supersedes unsent deltas and queues.
      for (const key of pending.keys()) {
        if (key !== 'error')
          pending.delete(key)
      }
    }
    const key = message.type === 'message' ? `message:${message.entry.id}` : message.type
    pending.set(key, message)
    if (!writing)
      void pump()
  }
  return Object.assign(emit, {
    drain() {
      if (!writing || closed)
        return Promise.resolve()
      return new Promise<void>((resolve) => {
        waiters.add(resolve)
      })
    },
  })
}

export async function streamConversation(
  session: Pick<AgentSession, 'subscribe' | 'prompt' | 'sessionManager'>,
  message: string,
  emit: (event: ConversationEvent) => void,
  getStatus?: () => SessionStatus,
  finish?: () => Promise<void>,
  options?: StreamConversationOptions,
) {
  const coalesceMs = options?.coalesceMs ?? 24
  let currentId = ''
  let sequence = 0
  let ended = false
  let lastEmitAt = 0
  const pending = new Map<string, Parameters<typeof conversationEntry>[0]>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function flush() {
    clearTimeout(timer)
    timer = undefined
    if (!pending.size)
      return
    lastEmitAt = Date.now()
    for (const entry of pending.values())
      emit({ type: 'message', entry: conversationEntry(entry) })
    pending.clear()
  }

  const unsubscribe = session.subscribe((event) => {
    if (ended)
      return
    if (event.type === 'queue_update') {
      emit({ type: 'queue', queue: { steering: [...event.steering], followUp: [...event.followUp] } })
    }
    if (getStatus && ['message_end', 'auto_compaction_end', 'agent_settled'].includes(event.type)) {
      // Pi dispatches message_end before appending it to the manager.
      queueMicrotask(() => {
        if (!ended)
          emit({ type: 'status', status: getStatus() })
      })
    }
    if (event.type !== 'message_start' && event.type !== 'message_update' && event.type !== 'message_end')
      return
    if (event.type === 'message_start') {
      flush()
      currentId = `live-${++sequence}`
    }
    else if (!currentId) {
      currentId = `live-${++sequence}`
    }
    const rawTimestamp = event.message.timestamp
    const timestamp = typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp)
      ? new Date(rawTimestamp).toISOString()
      : new Date().toISOString()
    const entry = {
      type: 'message' as const,
      id: currentId,
      parentId: null,
      timestamp,
      message: event.message,
    }
    pending.set(currentId, entry)
    // Leading+trailing batching: first token after idle emits immediately,
    // rapid token bursts coalesce without delaying message boundaries.
    if (event.type === 'message_update' && coalesceMs > 0) {
      const elapsed = Date.now() - lastEmitAt
      if (timer === undefined && elapsed >= coalesceMs)
        flush()
      else
        timer ??= setTimeout(flush, Math.max(1, coalesceMs - elapsed))
    }
    else {
      flush()
    }
  })
  options?.onSubscribed?.()
  try {
    await session.prompt(message)
  }
  catch (error) {
    flush()
    emit({ type: 'error', message: error instanceof Error ? error.message : 'Pi could not complete this message.' })
  }
  finally {
    try {
      await finish?.()
    }
    finally {
      ended = true
      unsubscribe()
      flush()
      emit({ type: 'done', branch: session.sessionManager.getBranch().map(conversationEntry), ...(getStatus ? { status: getStatus() } : {}) })
    }
  }
}
