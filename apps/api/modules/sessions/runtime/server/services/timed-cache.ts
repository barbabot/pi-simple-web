// Share in-flight reads, bound retained keys, and never retain rejected loads.
export function createTimedCache<T>(ttl: number, maxEntries = 16) {
  const entries = new Map<string, { expires: number, value: Promise<T> }>()
  return {
    get(key: string, load: () => Promise<T>): Promise<T> {
      const cached = entries.get(key)
      if (cached && cached.expires > Date.now())
        return cached.value
      const entry = { expires: Date.now() + ttl, value: Promise.resolve().then(load) }
      entries.delete(key)
      entries.set(key, entry)
      while (entries.size > maxEntries)
        entries.delete(entries.keys().next().value!)
      void entry.value.catch(() => {
        if (entries.get(key) === entry)
          entries.delete(key)
      })
      return entry.value
    },
    invalidate(key: string) {
      entries.delete(key)
    },
  }
}
