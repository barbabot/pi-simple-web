import type { SessionSummary } from '@pi-simple-web/shared/sessions/types/sessions'

export function useSessionPreview() {
  const route = useRoute()
  const open = ref(false)
  const session = shallowRef<SessionSummary | null>(null)
  const anchor = shallowRef<HTMLElement | null>(null)

  let openTimer: ReturnType<typeof setTimeout> | undefined
  let closeTimer: ReturnType<typeof setTimeout> | undefined

  function clearTimers() {
    if (openTimer !== undefined) {
      clearTimeout(openTimer)
      openTimer = undefined
    }
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer)
      closeTimer = undefined
    }
  }

  function close() {
    clearTimers()
    open.value = false
  }

  function scheduleClose() {
    if (openTimer !== undefined) {
      clearTimeout(openTimer)
      openTimer = undefined
    }
    if (closeTimer !== undefined)
      clearTimeout(closeTimer)
    closeTimer = setTimeout(() => {
      closeTimer = undefined
      open.value = false
    }, 150)
  }

  function openFor(targetSession: SessionSummary, event: Event) {
    const element = event.currentTarget as HTMLElement | null
    if (!element)
      return
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer)
      closeTimer = undefined
    }
    if (open.value) {
      session.value = targetSession
      anchor.value = element
      return
    }
    if (openTimer !== undefined)
      clearTimeout(openTimer)
    openTimer = setTimeout(() => {
      openTimer = undefined
      if (!element.isConnected)
        return
      session.value = targetSession
      anchor.value = element
      open.value = true
    }, 350)
  }

  function enterContent() {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer)
      closeTimer = undefined
    }
  }

  function onUpdateOpen(value: boolean) {
    if (!value)
      close()
    else
      open.value = true
  }

  watch(() => route.fullPath, close)
  onBeforeUnmount(clearTimers)

  return {
    open,
    session,
    anchor,
    openFor,
    leave: scheduleClose,
    enterContent,
    leaveContent: scheduleClose,
    close,
    onUpdateOpen,
  }
}
