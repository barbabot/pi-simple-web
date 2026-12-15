import type { ConversationEvent } from '@pi-simple-web/shared/conversations/types/conversation'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openPushStore } from './web-push.ts'

interface PushConfig {
  piSessionDir: string
  allowedOrigins: string
  pushSubject: string
}

let store: ReturnType<typeof openPushStore> | undefined

export function pushStore(config: PushConfig) {
  // Use the operator's configured public origin, never an incoming Host header.
  const subject = config.pushSubject || config.allowedOrigins.split(',').map(origin => origin.trim()).find(origin => origin.startsWith('https://'))
  if (!subject)
    return
  store ??= openPushStore(config.piSessionDir || join(homedir(), '.pi', 'agent'), subject)
  return store
}

// Attach to the owned run, not to an SSE observer: disconnects, reconnects and
// queued prompts must not create additional completion notifications.
export function completionListener(notify: (failed: boolean) => Promise<void> | undefined) {
  let failed = false
  let finished = false
  return (event: ConversationEvent) => {
    if (event.type === 'error')
      failed = true
    if (event.type !== 'done' || finished)
      return
    finished = true
    const assistant = event.branch.findLast(entry => entry.role === 'assistant')
    void Promise.resolve().then(() => notify(failed || !!assistant?.isError)).catch(() => {
      console.warn('Pi notifications are unavailable.')
    })
  }
}
