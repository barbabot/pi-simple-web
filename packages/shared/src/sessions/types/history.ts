// Positions refer to the append-only entry list at this exact file version.
// Legacy sessions don't have stable entry IDs until Pi upgrades them on write.
export interface HistoryMessage {
  position: number
  role: 'user' | 'assistant'
  text: string
  depth: number
  fork: 'sibling' | 'last' | null
}

export interface SessionHistory {
  version: string
  current: number | null
  messages: HistoryMessage[]
}
