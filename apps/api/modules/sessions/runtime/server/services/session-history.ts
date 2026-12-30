import type { SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent'
import type { HistoryMessage, SessionHistory } from '@pi-simple-web/shared/sessions/types/history'
import { appendFileSync, closeSync, fstatSync, openSync, readSync } from 'node:fs'

const cursorType = 'pi-simple-web:history'

function visibleMessage(entry: SessionEntry) {
  if (entry.type !== 'message')
    return
  if (entry.message.role !== 'user' && entry.message.role !== 'assistant')
    return
  const { role, content } = entry.message
  const text = typeof content === 'string'
    ? content
    : content.filter(block => block.type === 'text').map(block => block.text).join('')
  if (!text.trim())
    return
  return { role, text } as const
}

interface Node {
  position: number
  role: HistoryMessage['role']
  text: string
  children: Node[]
}

export function sessionHistory(manager: SessionManager, version: string): SessionHistory {
  const roots: Node[] = []
  const visible = new Map<string, Node | undefined>()
  // Pi appends parents before children. Connect across hidden entries without
  // turning tool runs or navigation markers into branches of their own.
  for (const [position, entry] of manager.getEntries().entries()) {
    const parent = entry.parentId ? visible.get(entry.parentId) : undefined
    const message = visibleMessage(entry)
    if (!message) {
      visible.set(entry.id, parent)
      continue
    }
    const node: Node = { position, ...message, children: [] }
    const siblings = parent?.children ?? roots
    siblings.push(node)
    visible.set(entry.id, node)
  }

  const messages: HistoryMessage[] = []
  const stack: { node: Node, depth: number, fork: HistoryMessage['fork'] }[] = []
  function pushChildren(nodes: Node[], depth: number) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const fork = nodes.length === 1 ? null : i === nodes.length - 1 ? 'last' : 'sibling'
      stack.push({ node: nodes[i]!, depth: fork ? depth + 1 : depth, fork })
    }
  }
  // Iterative traversal keeps very long linear conversations at constant depth.
  pushChildren(roots, 0)
  while (stack.length) {
    const { node, depth, fork } = stack.pop()!
    const { children, ...message } = node
    messages.push({ ...message, depth, fork })
    pushChildren(children, depth)
  }
  const current = visible.get(manager.getLeafId() ?? '')?.position ?? null
  return { version, current, messages }
}

// Pi appends JSONL records without a leading separator. Imported files may
// lack a final newline, in which case appending would lose the last message.
function ensureLineBreak(path: string) {
  const fd = openSync(path, 'r')
  try {
    const { size } = fstatSync(fd)
    const last = new Uint8Array(1)
    if (size && readSync(fd, last, 0, 1, size - 1) && last[0] !== 10)
      appendFileSync(path, '\n')
  }
  finally {
    closeSync(fd)
  }
}

export function navigateHistory(manager: SessionManager, position: number) {
  const entry = manager.getEntries()[position]
  if (!entry)
    return null
  const message = visibleMessage(entry)
  if (!message)
    return null

  // Match Pi's direct /tree navigation without creating an agent or requesting
  // a summary. Re-edit a user prompt from its parent; keep an assistant reply.
  const target = message.role === 'user' ? entry.parentId : entry.id
  const leaf = manager.getLeafEntry()
  if (target !== manager.getLeafId() && !(leaf?.type === 'custom' && leaf.customType === cursorType && leaf.parentId === target)) {
    if (target === null)
      manager.resetLeaf()
    else
      manager.branch(target)
    // branch/resetLeaf are in-memory only. A non-message entry persists the
    // cursor for the next SDK open, without adding anything to model context.
    const path = manager.getSessionFile()
    if (path)
      ensureLineBreak(path)
    manager.appendCustomEntry(cursorType, {})
  }
  return { editorText: message.role === 'user' ? message.text : null }
}
