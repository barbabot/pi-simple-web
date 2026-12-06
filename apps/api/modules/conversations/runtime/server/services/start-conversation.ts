import type { AgentSession } from '@earendil-works/pi-coding-agent'
import { homedir } from 'node:os'
import { createAgentSession, SessionManager } from '@earendil-works/pi-coding-agent'
import { createError } from 'h3'
import { conversationEntry, findSessionInfo, invalidateSessionIndex } from '../../../../sessions/runtime/server/services/sessions'
import { liveStatus, workspaceStatus } from '../../../../sessions/runtime/server/services/status'
import { createConversationResourceLoader, disposeConversationSession } from './agent'
import { createConversationRun, streamConversation } from './conversation'
import { activeRuns, activeSessions, createLiveConversation, liveConversations } from './live-conversations'

// Prepare ownership before attaching an observer or handing back a session link.
// Call start() after attaching any initial observer; the run outlives that observer.
export async function prepareConversation(input: { message: string, id?: string }, sessionDir?: string) {
  const lock = input.id || crypto.randomUUID()
  if (activeSessions.has(lock))
    throw createError({ statusCode: 409, statusMessage: 'This session is already responding.' })
  activeSessions.add(lock)
  let session: AgentSession | undefined
  try {
    const info = input.id ? await findSessionInfo(input.id, sessionDir) : undefined
    if (input.id && !info)
      throw createError({ statusCode: 404, statusMessage: 'Session not found.' })
    const cwd = info?.cwd || homedir()
    const sessionManager = info
      ? SessionManager.open(info.path, sessionDir)
      : sessionDir ? SessionManager.create(cwd, sessionDir) : undefined
    const resourceLoader = await createConversationResourceLoader(cwd)
    ;({ session } = await createAgentSession({ cwd, sessionManager, resourceLoader }))
    await session.bindExtensions({})
  }
  catch (error) {
    try {
      if (session)
        await disposeConversationSession(session)
    }
    finally {
      activeSessions.delete(lock)
    }
    throw error
  }

  const agent = session
  const run = createConversationRun(agent)
  // Also lock newly created sessions by their real ID so reopening the tab
  // cannot start a second run while the original continues in the background.
  activeSessions.add(agent.sessionId)
  const live = createLiveConversation(agent.sessionId, agent.sessionManager.getCwd(), agent.sessionManager.getBranch().map(conversationEntry))
  liveConversations.set(agent.sessionId, live)
  activeRuns.set(agent.sessionId, run)
  invalidateSessionIndex(sessionDir)
  const emit = live.publish
  let started = false
  function start() {
    if (started)
      return
    started = true
    void (async () => {
      try {
        const workspace = await workspaceStatus(agent.sessionManager.getCwd())
        const getStatus = () => liveStatus(agent, workspace)
        emit({ type: 'status', status: getStatus() })
        await streamConversation(agent, input.message, emit, getStatus, run.finish)
      }
      catch (error) {
        console.error('Background conversation failed:', error)
        emit({ type: 'error', message: error instanceof Error ? error.message : 'Pi could not complete this message.' })
        emit({ type: 'done', branch: agent.sessionManager.getBranch().map(conversationEntry) })
      }
      finally {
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
  }
  return { id: agent.sessionId, live, start }
}
