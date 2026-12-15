import type { AgentSession } from '@earendil-works/pi-coding-agent'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createAgentSession, SessionManager } from '@earendil-works/pi-coding-agent'
import { completionListener, pushStore } from '../../../../../server/services/notifications'
import { conversationEntry, findSessionInfo, invalidateSessionIndex } from '../../../../sessions/runtime/server/services/sessions'
import { liveStatus, workspaceStatus } from '../../../../sessions/runtime/server/services/status'
import { createConversationResourceLoader, disposeConversationSession } from '../services/agent'
import { createConversationRun, streamConversation, validateConversationInput } from '../services/conversation'
import { reserveConversation } from '../services/conversation-requests'
import { activeRuns, activeSessions, createLiveConversation, liveConversations, startingRuns } from '../services/live-conversations'
import { observeConversation } from '../services/observe-conversation'

type ConversationRun = ReturnType<typeof createConversationRun>

export default defineEventHandler(async (event) => {
  const mediaType = getHeader(event, 'content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (mediaType !== 'application/json') {
    throw createError({ statusCode: 415, statusMessage: 'Expected application/json.' })
  }
  let input
  try {
    input = validateConversationInput(await readBody(event))
  }
  catch (error) {
    throw createError({ statusCode: 400, statusMessage: error instanceof Error ? error.message : 'Invalid message.' })
  }
  const config = useRuntimeConfig(event)
  const sessionDir = config.piSessionDir || undefined
  const key = getHeader(event, 'idempotency-key')
  if (key !== undefined && (input.id || !/^[\w.:-]{1,128}$/.test(key) || !getHeader(event, 'accept')?.includes('application/json'))) {
    throw createError({ statusCode: 400, statusMessage: 'Idempotency-Key requires a new conversation, a valid key and a JSON receipt.' })
  }
  if (input.id && (activeRuns.has(input.id) || startingRuns.has(input.id))) {
    if (input.thinkingLevel !== undefined)
      throw createError({ statusCode: 409, statusMessage: 'Reasoning level cannot change during an active response.' })
    if (!input.streamingBehavior)
      throw createError({ statusCode: 409, statusMessage: 'Choose steering or follow-up for an active response.' })
    let run = activeRuns.get(input.id)
    if (!run) {
      try {
        run = await startingRuns.get(input.id)!
      }
      catch {
        throw createError({ statusCode: 409, statusMessage: 'This response is no longer active. Send a new message instead.' })
      }
    }
    invalidateSessionIndex(sessionDir)
    try {
      const disposition = await run.submit(input.message, input.streamingBehavior)
      return { disposition }
    }
    catch (error) {
      throw createError({ statusCode: 400, statusMessage: error instanceof Error ? error.message : 'Unable to queue your message.' })
    }
    finally {
      invalidateSessionIndex(sessionDir)
    }
  }
  if (input.streamingBehavior) {
    throw createError({ statusCode: 409, statusMessage: 'This response is no longer active. Send a new message instead.' })
  }
  invalidateSessionIndex(sessionDir)
  const lock = input.id || crypto.randomUUID()
  if (activeSessions.has(lock))
    throw createError({ statusCode: 409, statusMessage: 'This session is already responding.' })
  const reservation = key ? reserveConversation(sessionDir || join(homedir(), '.pi', 'agent'), key, input) : undefined
  if (reservation?.status === 'conflict')
    throw createError({ statusCode: 409, statusMessage: 'Idempotency key reused with different input.' })
  if (reservation?.status === 'pending')
    throw createError({ statusCode: 409, statusMessage: 'Conversation startup is unresolved.' })
  if (reservation?.status === 'accepted')
    return { status: reservation.status, id: reservation.id }

  activeSessions.add(lock)

  let resolveStarting: ((run: ConversationRun) => void) | undefined
  let rejectStarting: ((error: unknown) => void) | undefined
  if (input.id) {
    const starting = new Promise<ConversationRun>((resolve, reject) => {
      resolveStarting = resolve
      rejectStarting = reject
    })
    starting.catch(() => {})
    startingRuns.set(input.id, starting)
  }

  let session: AgentSession | undefined
  let live: ReturnType<typeof createLiveConversation>
  let run: ConversationRun
  let response: ReturnType<typeof observeConversation> | { status: 'accepted', id: string }
  let workspacePromise: ReturnType<typeof workspaceStatus>
  try {
    const info = input.id ? await findSessionInfo(input.id, sessionDir) : undefined
    if (input.id && !info)
      throw createError({ statusCode: 404, statusMessage: 'Session not found.' })
    const cwd = info?.cwd || homedir()
    workspacePromise = workspaceStatus(cwd)
    let sessionManager: SessionManager | undefined
    if (info) {
      try {
        await stat(info.path)
      }
      catch {
        invalidateSessionIndex(sessionDir)
        throw createError({ statusCode: 404, statusMessage: 'Session not found.' })
      }
      sessionManager = SessionManager.open(info.path, sessionDir)
      if (sessionManager.getSessionId() !== input.id) {
        invalidateSessionIndex(sessionDir)
        throw createError({ statusCode: 404, statusMessage: 'Session not found.' })
      }
    }
    else if (sessionDir) {
      sessionManager = SessionManager.create(cwd, sessionDir)
    }
    const resourceLoader = await createConversationResourceLoader(cwd)
    ;({ session } = await createAgentSession({ cwd, sessionManager, resourceLoader }))
    await session.bindExtensions({})
    if (input.thinkingLevel !== undefined)
      session.setThinkingLevel(input.thinkingLevel)
    // Also lock newly created sessions by their real ID so reopening the tab
    // cannot start a second run while the original continues in the background.
    activeSessions.add(session.sessionId)
    run = createConversationRun(session)
    live = createLiveConversation(session.sessionId, session.sessionManager.getCwd(), session.sessionManager.getBranch().map(conversationEntry))
    liveConversations.set(session.sessionId, live)
    invalidateSessionIndex(sessionDir)
    if (reservation?.status === 'reserved') {
      // The receipt acknowledges ownership, not completion. Do not attach an SSE observer.
      await workspacePromise
      response = { status: 'accepted', id: session.sessionId }
      setResponseStatus(event, 202)
      reservation.accept(session.sessionId)
    }
    else {
      // Attach before starting; losing this observer never cancels the owned agent.
      response = observeConversation(event, live)
    }
  }
  catch (error) {
    if (reservation?.status === 'reserved')
      reservation.cancel()
    rejectStarting?.(error)
    if (input.id)
      startingRuns.delete(input.id)
    try {
      if (session) {
        liveConversations.delete(session.sessionId)
        await disposeConversationSession(session)
      }
    }
    finally {
      activeSessions.delete(lock)
      if (session)
        activeSessions.delete(session.sessionId)
    }
    throw error
  }

  const agent = session
  const onCompletion = completionListener(failed => pushStore(config)?.notify(agent.sessionId, failed))
  const emit: typeof live.publish = (event) => {
    // Invalidate before notifying observers: their completion refresh must not
    // race a still-cached metrics response from this run.
    if (event.type === 'done')
      invalidateSessionIndex(sessionDir)
    onCompletion(event)
    live.publish(event)
  }
  let runActivated = false
  void (async () => {
    try {
      const workspace = await workspacePromise
      const getStatus = () => liveStatus(agent, workspace)
      emit({ type: 'status', status: getStatus() })
      await streamConversation(agent, input.message, emit, getStatus, run.finish, {
        onSubscribed: () => {
          runActivated = true
          activeRuns.set(agent.sessionId, run)
          resolveStarting?.(run)
          if (input.id)
            startingRuns.delete(input.id)
        },
      })
    }
    catch (error) {
      console.error('Background conversation failed:', error)
      if (!runActivated) {
        rejectStarting?.(error)
        if (input.id)
          startingRuns.delete(input.id)
      }
      emit({ type: 'error', message: error instanceof Error ? error.message : 'Pi could not complete this message.' })
      emit({ type: 'done', branch: agent.sessionManager.getBranch().map(conversationEntry) })
    }
    finally {
      if (!runActivated) {
        rejectStarting?.(new Error('Conversation ended before starting.'))
        if (input.id)
          startingRuns.delete(input.id)
      }
      activeRuns.delete(agent.sessionId)
      liveConversations.delete(agent.sessionId)
      invalidateSessionIndex(sessionDir)
      try {
        await disposeConversationSession(agent)
      }
      finally {
        activeSessions.delete(lock)
        activeSessions.delete(agent.sessionId)
      }
    }
  })().catch((error) => { console.error('Background conversation cleanup failed:', error) })
  return response
})
