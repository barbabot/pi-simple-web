import type { SessionInfo } from '@earendil-works/pi-coding-agent'
import type { SessionUsage } from '@pi-simple-web/shared/sessions/types/sessions'
import type { Stats } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'

export interface CachedSessionMeta {
  info: SessionInfo
  usage: SessionUsage
  version: string
}

// Cache only compact metadata and billing totals, never conversation entries.
// Bound memory with LRU eviction and share concurrent reads for the same file revision.
const cache = new Map<string, { version: string, entry: Promise<CachedSessionMeta | null> }>()
const MAX_CACHE_ENTRIES = 2000

export function statVersion(stats: Stats): string {
  return `${stats.ino}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}`
}

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function extractTextContent(message: Record<string, unknown>): string {
  const content = message.content
  if (typeof content === 'string')
    return content
  if (!Array.isArray(content))
    return ''
  let text = ''
  for (const block of content) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
      text = text ? `${text} ${block.text}` : block.text
  }
  return text
}

function getMessageActivityTime(entry: Record<string, unknown>, message: Record<string, unknown>): number | undefined {
  if (typeof message.timestamp === 'number' && Number.isFinite(message.timestamp))
    return message.timestamp
  if (typeof entry.timestamp === 'string') {
    const parsed = Date.parse(entry.timestamp)
    if (!Number.isNaN(parsed))
      return parsed
  }
  return undefined
}

function addUsage(totals: SessionUsage, usage: unknown) {
  if (!usage || typeof usage !== 'object')
    return
  const record = usage as Record<string, unknown>
  totals.input += finiteOrZero(record.input)
  totals.output += finiteOrZero(record.output)
  totals.cacheRead += finiteOrZero(record.cacheRead)
  totals.cacheWrite += finiteOrZero(record.cacheWrite)
  const cost = record.cost
  if (cost && typeof cost === 'object')
    totals.cost += finiteOrZero((cost as Record<string, unknown>).total)
}

export function parseSessionMetadata(content: string, filePath: string, stats: Stats): CachedSessionMeta | null {
  let header: Record<string, unknown> | null = null
  let messageCount = 0
  let firstMessage = ''
  let name: string | undefined
  let lastActivityTime: number | undefined
  const usage: SessionUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }

  let start = 0
  const length = content.length
  while (start < length) {
    let end = content.indexOf('\n', start)
    if (end === -1)
      end = length
    let lineEnd = end
    if (lineEnd > start && content.charCodeAt(lineEnd - 1) === 13)
      lineEnd--
    if (lineEnd > start) {
      const line = content.slice(start, lineEnd)
      if (line.trim()) {
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        }
        catch {
          parsed = null
        }
        if (parsed && typeof parsed === 'object') {
          const entry = parsed as Record<string, unknown>
          if (!header) {
            if (entry.type !== 'session' || typeof entry.id !== 'string' || !entry.id)
              return null
            header = entry
          }
          else {
            const type = entry.type
            if (type === 'session_info') {
              name = typeof entry.name === 'string' ? entry.name.trim() || undefined : undefined
            }
            else if (type === 'usage' || type === 'compaction' || type === 'branch_summary') {
              addUsage(usage, entry.usage)
            }
            else if (type === 'message') {
              const message = entry.message
              if (message && typeof message === 'object') {
                const msg = message as Record<string, unknown>
                messageCount++
                const role = msg.role
                if (role === 'assistant' || role === 'toolResult')
                  addUsage(usage, msg.usage)
                if (typeof role === 'string' && 'content' in msg && (role === 'user' || role === 'assistant')) {
                  const activityTime = getMessageActivityTime(entry, msg)
                  if (typeof activityTime === 'number')
                    lastActivityTime = lastActivityTime === undefined ? activityTime : Math.max(lastActivityTime, activityTime)
                  if (!firstMessage && role === 'user') {
                    const text = extractTextContent(msg)
                    if (text)
                      firstMessage = text
                  }
                }
              }
            }
          }
        }
      }
    }
    start = end + 1
  }

  if (!header)
    return null

  const cwd = typeof header.cwd === 'string' ? header.cwd : ''
  const parentSessionPath = typeof header.parentSession === 'string' ? header.parentSession : undefined
  const headerTime = typeof header.timestamp === 'string' ? Date.parse(header.timestamp) : Number.NaN
  const modified = typeof lastActivityTime === 'number' && lastActivityTime > 0
    ? new Date(lastActivityTime)
    : !Number.isNaN(headerTime)
        ? new Date(headerTime)
        : stats.mtime
  const created = !Number.isNaN(headerTime) ? new Date(headerTime) : modified

  return {
    version: statVersion(stats),
    info: {
      path: filePath,
      id: header.id as string,
      cwd,
      name,
      parentSessionPath,
      created,
      modified,
      messageCount,
      firstMessage: firstMessage || '(no messages)',
      allMessagesText: '',
    },
    usage,
  }
}

export const sessionMetadataReader = {
  readFile: (filePath: string) => readFile(filePath, 'utf8'),
}

export function seedSessionMetadata(filePath: string, content: string, stats: Stats): CachedSessionMeta | null {
  const version = statVersion(stats)
  const meta = parseSessionMetadata(content, filePath, stats)
  cache.delete(filePath)
  cache.set(filePath, { version, entry: Promise.resolve(meta) })
  if (cache.size > MAX_CACHE_ENTRIES)
    cache.delete(cache.keys().next().value!)
  return meta
}

export async function readSessionMetadata(filePath: string, preloadedStats?: Stats): Promise<CachedSessionMeta | null> {
  try {
    const stats = preloadedStats ?? await stat(filePath)
    const version = statVersion(stats)
    const cached = cache.get(filePath)
    if (cached?.version === version) {
      cache.delete(filePath)
      cache.set(filePath, cached)
      return await cached.entry
    }
    const entry = (async () => {
      const content = await sessionMetadataReader.readFile(filePath)
      return parseSessionMetadata(content, filePath, stats)
    })()
    const item = { version, entry }
    cache.delete(filePath)
    cache.set(filePath, item)
    if (cache.size > MAX_CACHE_ENTRIES)
      cache.delete(cache.keys().next().value!)
    try {
      return await entry
    }
    catch (error) {
      if (cache.get(filePath) === item)
        cache.delete(filePath)
      throw error
    }
  }
  catch {
    return null
  }
}

export async function readSessionUsage(info: SessionInfo): Promise<SessionUsage | null> {
  const meta = await readSessionMetadata(info.path)
  if (!meta || meta.info.id !== info.id)
    return null
  return meta.usage
}
