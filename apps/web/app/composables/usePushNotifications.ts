export function usePushNotifications() {
  const toast = useToast()
  const route = useRoute()
  const baseURL = useRuntimeConfig().public.apiBase
  const available = ref(false)
  const busy = ref(false)
  const device = ref('')
  const enabled = computed(() => !!device.value)
  let registration: ServiceWorkerRegistration | undefined
  let applicationServerKey: Uint8Array<ArrayBuffer> | undefined

  function post<T>(body: Record<string, unknown>, keepalive = false) {
    return $fetch<T>('/api/push', { baseURL, method: 'POST', credentials: 'include', body, keepalive, timeout: 10_000 })
  }

  async function save(subscription: PushSubscription) {
    const result = await post<{ device: string }>({ action: 'subscribe', subscription: subscription.toJSON() })
    if (!result.device)
      throw new Error('Subscription was not saved')
    device.value = result.device
  }

  async function prepare() {
    const worker = await navigator.serviceWorker.register('/sw.js')
    if (!('pushManager' in worker) || !('Notification' in window))
      return
    available.value = true
    registration = await navigator.serviceWorker.ready
    const { publicKey } = await post<{ publicKey: string }>({ action: 'key' })
    const raw = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/'))
    const key = Uint8Array.from(raw, char => char.charCodeAt(0))
    const subscription = await registration.pushManager.getSubscription()
    const previousKey = subscription?.options.applicationServerKey
    if (subscription && previousKey && new Uint8Array(previousKey).some((byte, i) => byte !== key[i])) {
      // A server restore may have replaced the signing key. Require a fresh opt-in.
      await subscription.unsubscribe()
    }
    else if (subscription && Notification.permission === 'granted') {
      await save(subscription)
    }
    applicationServerKey = key
  }

  async function toggle() {
    if (busy.value)
      return
    busy.value = true
    try {
      if (!registration || !applicationServerKey) {
        await prepare()
        if (!enabled.value)
          toast.add({ title: 'Notifications are ready. Tap again to enable them.' })
        return
      }
      if (enabled.value) {
        const subscription = await registration.pushManager.getSubscription()
        if (subscription && !await subscription.unsubscribe() && await registration.pushManager.getSubscription())
          throw new Error('Could not revoke notification permission')
        const previous = device.value
        device.value = ''
        // The provider already revoked this endpoint. If offline, the next
        // delivery will also remove it from the server on HTTP 404/410.
        void post({ action: 'unsubscribe', device: previous }, true).catch(() => {})
        toast.add({ title: 'Notifications disabled on this device.' })
        return
      }

      // On iOS the permission request must run directly inside the tap.
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') {
        toast.add({ title: 'Notifications are off', description: 'Allow notifications for Pi in your device settings to continue.' })
        return
      }
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
      await save(subscription)
      toast.add({ title: 'Notifications enabled', description: 'Pi will notify this device when a response finishes or fails.' })
    }
    catch {
      toast.add({ title: 'Could not change notifications', description: 'Check your connection and notification settings, then try again.', color: 'error' })
    }
    finally {
      busy.value = false
    }
  }

  onMounted(() => {
    if (import.meta.dev || !('serviceWorker' in navigator))
      return
    busy.value = true
    prepare().catch(() => {
      console.warn('Could not initialize Pi notifications or the offline fallback.')
    }).finally(() => {
      busy.value = false
    })
  })

  watch(device, (id, _, onCleanup) => {
    if (!id)
      return
    const tab = crypto.randomUUID()
    let timer: ReturnType<typeof setInterval> | undefined
    let visible: string | null = null

    function report(session: string | null) {
      visible = session
      void post({ action: 'view', device: id, tab, session }, !session).catch(() => {
        // The server expires abandoned views even if iOS kills the app.
      })
    }

    function hide() {
      clearInterval(timer)
      if (visible)
        report(null)
    }

    function sync() {
      const session = route.params.id
      if (document.hidden || typeof session !== 'string')
        return hide()
      clearInterval(timer)
      report(session)
      timer = setInterval(() => report(session), 15_000)
    }

    const stop = watch(() => route.params.id, sync, { immediate: true })
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', sync)
    onCleanup(() => {
      stop()
      hide()
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', sync)
    })
  })

  return { available, busy, enabled, toggle }
}
