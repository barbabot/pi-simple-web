import type { H3Event } from 'h3'
import type { createLiveConversation } from './live-conversations'
import { createConversationEmitter } from './conversation'

export function observeConversation(event: H3Event, live: ReturnType<typeof createLiveConversation>) {
  setResponseHeader(event, 'Cache-Control', 'no-store, no-transform')
  setResponseHeader(event, 'X-Accel-Buffering', 'no')
  // Disable Node's default request/response timeouts for long-running SSE streams.
  event.node.req.setTimeout(0)
  event.node.res.setTimeout(0)
  event.node.res.socket?.setNoDelay(true)

  // h3's default autoclose listens on req 'close', which fires as soon as a POST
  // body finishes reading rather than when the response stream disconnects.
  const stream = createEventStream(event, { autoclose: false })
  const emit = createConversationEmitter(stream)
  let unsubscribe: (() => void) | undefined
  let closed = false
  const heartbeat = setInterval(() => {
    void stream.push({ event: 'ping', data: '' }).catch(close)
  }, 10_000)

  function cleanup() {
    clearInterval(heartbeat)
    unsubscribe?.()
    unsubscribe = undefined
  }
  function close() {
    if (closed)
      return
    closed = true
    cleanup()
    void emit.drain().then(() => stream.close()).catch(() => {})
  }
  function onResponseClose() {
    if (!event.node.res.writableEnded) {
      cleanup()
      void stream.close().catch(() => {})
    }
  }
  event.node.res.once('close', onResponseClose)
  stream.onClosed(() => {
    event.node.res.off('close', onResponseClose)
    cleanup()
  })

  try {
    const response = stream.send()
    unsubscribe = live.subscribe(emit, close)
    return response
  }
  catch (error) {
    event.node.res.off('close', onResponseClose)
    cleanup()
    throw error
  }
}
