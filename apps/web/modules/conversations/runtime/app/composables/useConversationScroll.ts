import type { Ref } from 'vue'

export function useConversationScroll(entries: Ref<unknown[]>, resetKey?: Ref<string>) {
  const viewport = ref<HTMLElement>()
  const content = ref<HTMLElement>()
  const followTail = ref(true)
  let observer: ResizeObserver | undefined
  let rafId: number | undefined
  let preserving = false
  let programmaticScroll = false

  function scrollToLatestNow() {
    const element = viewport.value
    if (!element)
      return
    programmaticScroll = true
    element.scrollTop = element.scrollHeight
    queueMicrotask(() => {
      programmaticScroll = false
    })
  }

  function scheduleScrollToLatest() {
    if (!followTail.value || preserving || rafId !== undefined)
      return
    if (typeof requestAnimationFrame === 'undefined') {
      scrollToLatestNow()
      return
    }
    rafId = requestAnimationFrame(() => {
      rafId = undefined
      if (followTail.value && !preserving)
        scrollToLatestNow()
    })
  }

  async function preserveOnPrepend(update: () => void) {
    const element = viewport.value
    if (!element)
      return
    preserving = true
    followTail.value = false
    const height = element.scrollHeight
    const top = element.scrollTop
    update()
    await nextTick()
    element.scrollTop = top + element.scrollHeight - height
    preserving = false
  }

  function onScroll() {
    if (programmaticScroll || preserving)
      return
    const element = viewport.value
    if (element)
      followTail.value = element.scrollHeight - element.clientHeight - element.scrollTop < 64
  }

  function jumpToLatest() {
    followTail.value = true
    scrollToLatestNow()
  }

  onMounted(() => {
    observer = new ResizeObserver(() => {
      if (followTail.value && !preserving)
        scheduleScrollToLatest()
    })
    if (content.value)
      observer.observe(content.value)
    if (followTail.value)
      scrollToLatestNow()
  })

  onBeforeUnmount(() => {
    observer?.disconnect()
    if (rafId !== undefined && typeof cancelAnimationFrame !== 'undefined')
      cancelAnimationFrame(rafId)
  })

  if (resetKey) {
    watch(resetKey, async () => {
      followTail.value = true
      await nextTick()
      scrollToLatestNow()
    })
  }

  watch(entries, async () => {
    if (!followTail.value || preserving)
      return
    await nextTick()
    scheduleScrollToLatest()
  })

  return { viewport, content, followTail, onScroll, jumpToLatest, preserveOnPrepend }
}
