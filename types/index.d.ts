export type Bucket = 'blocked' | 'failed' | 'review' | 'working' | 'done' | 'other'
export type InboxSession = {
  id: string
  title: string
  bucket: Bucket
  note: string
  origin: string
  where: string
  updatedAt: string
  unread: boolean
  archived: boolean
  link: string
}
export type InboxSnapshot = {
  sessions: InboxSession[]
  fetchedAt: number
  error: string
}

declare module 'claude-code' {
  interface PluginState {
    'session-inbox': { snapshot: Shaped<InboxSnapshot>; showDone: boolean }
  }
}
