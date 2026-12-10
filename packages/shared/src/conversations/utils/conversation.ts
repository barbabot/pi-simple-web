import type { ConversationBlock, ConversationEntry } from '@pi-simple-web/shared/types/conversation'

interface GroupedEntryCacheRecord {
  results: Array<ConversationEntry | undefined>
  view: ConversationEntry
}

function sameResults(a: Array<ConversationEntry | undefined>, b: Array<ConversationEntry | undefined>): boolean {
  if (a.length !== b.length)
    return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i])
      return false
  }
  return true
}

function groupToolResultsInternal(
  entries: ConversationEntry[],
  cache?: WeakMap<ConversationEntry, GroupedEntryCacheRecord>,
): ConversationEntry[] {
  const length = entries.length
  if (!length)
    return []

  const lastCallEntryById = new Map<string, number>()
  const toolResultsById = new Map<string, ConversationEntry>()

  for (let i = 0; i < length; i++) {
    const entry = entries[i]!
    const toolCallId = entry.toolCallId
    if (toolCallId && entry.role.startsWith('tool:'))
      toolResultsById.set(toolCallId, entry)
    const blocks = entry.blocks
    for (let j = 0; j < blocks.length; j++) {
      const block = blocks[j]!
      if (block.type === 'toolCall' && block.toolCallId)
        lastCallEntryById.set(block.toolCallId, i)
    }
  }

  if (!toolResultsById.size || !lastCallEntryById.size)
    return entries.slice()

  let entryHasMatchedCall: Uint8Array | undefined
  for (const callId of toolResultsById.keys()) {
    const ownerIndex = lastCallEntryById.get(callId)
    if (ownerIndex !== undefined) {
      entryHasMatchedCall ??= new Uint8Array(length)
      entryHasMatchedCall[ownerIndex] = 1
    }
  }

  if (!entryHasMatchedCall)
    return entries.slice()

  const output: ConversationEntry[] = []
  for (let i = 0; i < length; i++) {
    const entry = entries[i]!
    if (entry.toolCallId && entry.role.startsWith('tool:') && lastCallEntryById.has(entry.toolCallId))
      continue

    if (!entryHasMatchedCall[i]) {
      output.push(entry)
      continue
    }

    const blocks = entry.blocks
    if (cache) {
      const matchedResults: Array<ConversationEntry | undefined> = Array.from({ length: blocks.length })
      for (let j = 0; j < blocks.length; j++) {
        const block = blocks[j]!
        if (block.type === 'toolCall' && block.toolCallId && lastCallEntryById.get(block.toolCallId) === i)
          matchedResults[j] = toolResultsById.get(block.toolCallId)
      }
      const cached = cache.get(entry)
      if (cached && sameResults(cached.results, matchedResults)) {
        output.push(cached.view)
        continue
      }
      const nextBlocks: ConversationBlock[] = Array.from({ length: blocks.length })
      for (let j = 0; j < blocks.length; j++) {
        const block = blocks[j]!
        const resultEntry = matchedResults[j]
        nextBlocks[j] = resultEntry
          ? { ...block, result: { blocks: resultEntry.blocks, isError: resultEntry.isError, diff: resultEntry.diff } }
          : block
      }
      const view: ConversationEntry = { ...entry, blocks: nextBlocks }
      cache.set(entry, { results: matchedResults, view })
      output.push(view)
    }
    else {
      const nextBlocks: ConversationBlock[] = Array.from({ length: blocks.length })
      for (let j = 0; j < blocks.length; j++) {
        const block = blocks[j]!
        if (block.type === 'toolCall' && block.toolCallId && lastCallEntryById.get(block.toolCallId) === i) {
          const resultEntry = toolResultsById.get(block.toolCallId)
          nextBlocks[j] = resultEntry
            ? { ...block, result: { blocks: resultEntry.blocks, isError: resultEntry.isError, diff: resultEntry.diff } }
            : block
        }
        else {
          nextBlocks[j] = block
        }
      }
      output.push({ ...entry, blocks: nextBlocks })
    }
  }

  return output
}

// Pair by ID, never by adjacency: parallel tools may complete out of order.
// Never mutates the input entries or blocks; preserves references for unchanged entries.
export function groupToolResults(entries: ConversationEntry[]): ConversationEntry[] {
  return groupToolResultsInternal(entries)
}

// Preserve object identity for unchanged messages so token updates do not
// re-render historical Markdown. The WeakMap releases replaced snapshots.
export function createToolResultGrouper() {
  const cache = new WeakMap<ConversationEntry, GroupedEntryCacheRecord>()
  let lastInput: ConversationEntry[] | undefined
  let lastOutput: ConversationEntry[] | undefined
  return (entries: ConversationEntry[]): ConversationEntry[] => {
    if (entries === lastInput && lastOutput)
      return lastOutput
    const output = groupToolResultsInternal(entries, cache)
    lastInput = entries
    lastOutput = output
    return output
  }
}

export function previewLines(text: string, limit: number, tail = false) {
  const trimmed = text.trimEnd()
  if (!trimmed)
    return { text: '', hidden: 0 }

  if (limit <= 0) {
    let newlines = 0
    let pos = trimmed.indexOf('\n')
    while (pos !== -1) {
      newlines++
      pos = trimmed.indexOf('\n', pos + 1)
    }
    return { text: tail ? trimmed : '', hidden: Math.max(0, newlines + 1 - limit) }
  }

  if (!tail) {
    let newlines = 0
    let cutPos = -1
    let pos = trimmed.indexOf('\n')
    while (pos !== -1) {
      newlines++
      if (newlines === limit)
        cutPos = pos
      pos = trimmed.indexOf('\n', pos + 1)
    }
    const totalLines = newlines + 1
    if (totalLines <= limit)
      return { text: trimmed, hidden: 0 }
    return { text: trimmed.slice(0, cutPos), hidden: totalLines - limit }
  }

  // Locate the start of the last `limit` lines using at most `limit` backward scans,
  // then count preceding newlines forward via SIMD indexOf.
  let tailNewlines = 0
  let startPos = 0
  let pos = trimmed.length - 1
  while (pos >= 0 && tailNewlines < limit) {
    const idx = trimmed.lastIndexOf('\n', pos)
    if (idx === -1)
      break
    tailNewlines++
    if (tailNewlines === limit) {
      startPos = idx + 1
      break
    }
    if (idx === 0)
      break
    pos = idx - 1
  }
  if (tailNewlines < limit)
    return { text: trimmed, hidden: 0 }

  let hidden = 1
  const limitEnd = startPos - 1
  let scanPos = trimmed.indexOf('\n')
  while (scanPos !== -1 && scanPos < limitEnd) {
    hidden++
    scanPos = trimmed.indexOf('\n', scanPos + 1)
  }
  return { text: trimmed.slice(startPos), hidden }
}
