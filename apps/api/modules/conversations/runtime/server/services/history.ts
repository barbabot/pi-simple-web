import { readFile } from 'node:fs/promises'
import { parseSessionEntries, SessionManager } from '@earendil-works/pi-coding-agent'
import { navigateHistory, sessionHistory } from '../../../../sessions/runtime/server/services/session-history.ts'
import { invalidateSessionIndex, readSession, sessionFile } from '../../../../sessions/runtime/server/services/sessions.ts'
import { activeSessions } from './live-conversations.ts'

export async function readHistory(id: string, sessionDir?: string) {
  const file = await sessionFile(id, sessionDir)
  if (!file)
    return null
  const entries = parseSessionEntries(await readFile(file.info.path, 'utf8'))
  // Browsing, including while streaming, must never migrate the file on disk.
  const manager = SessionManager.inMemory(file.info.cwd, undefined, entries)
  if (manager.getSessionId() !== id)
    return null
  return sessionHistory(manager, file.version)
}

export async function selectHistory(id: string, version: string, position: number, sessionDir?: string) {
  // Share the run-start lock. Acquire it before any asynchronous discovery.
  if (activeSessions.has(id))
    return { error: 'busy' } as const
  activeSessions.add(id)
  try {
    const file = await sessionFile(id, sessionDir)
    if (!file)
      return { error: 'missing' } as const
    if (file.version !== version)
      return { error: 'stale' } as const
    const manager = SessionManager.open(file.info.path, sessionDir)
    if (manager.getSessionId() !== id)
      return { error: 'missing' } as const
    const result = navigateHistory(manager, position)
    if (!result)
      return { error: 'invalid' } as const
    invalidateSessionIndex(sessionDir)
    const session = await readSession(id, sessionDir)
    if (!session)
      return { error: 'missing' } as const
    return { session, ...result }
  }
  finally {
    activeSessions.delete(id)
  }
}
