import { atom, read, update } from 'claude-code'
import type { EngineInterface, McpContentBlock, Register } from 'claude-code'

import type { Bucket, InboxSession, InboxSnapshot } from '../types'

const PANE = 'session-inbox'
const SERVER = 'claude-code-remote'
const POLL_MS = 60_000
const BOARD_SERVER = 'claude-artifacts'
// Set from the `board` option (pluginConfigs) when the module registers.
let boardSlug = ''
let boardUrl = ''

const snapshot = atom(
  { plugin: 'session-inbox', key: 'snapshot' } as const,
  { sessions: [], fetchedAt: 0, error: '' } as InboxSnapshot,
  { shape: 'snapshot-2' },
)
const showDone = atom({ plugin: 'session-inbox', key: 'showDone' } as const, false)

const BUCKETS: Record<string, Bucket> = {
  SESSION_STATUS_BUCKET_BLOCKED: 'blocked',
  SESSION_STATUS_BUCKET_FAILED: 'failed',
  SESSION_STATUS_BUCKET_REVIEW_READY: 'review',
  SESSION_STATUS_BUCKET_WORKING: 'working',
  SESSION_STATUS_BUCKET_COMPLETED: 'done',
}

const ORIGINS: Record<string, string> = {
  desktop_app: 'desktop',
  claude_code_cli: 'terminal',
  mobile_app: 'phone',
  ios_app: 'phone',
  android_app: 'phone',
  web: 'web',
}

type Raw = {
  id?: string
  title?: string
  session_status?: string
  status_bucket?: string
  updated_at?: string
  origin?: string
  environment_kind?: string
  unread?: boolean
  task_summary?: string
  post_turn_summary?: { needs_action?: string; recent_action?: string }
}

/** Pulls the JSON object out of the tool's text (it arrives inside a wrapper). */
function parseRows(text: string): Raw[] {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) return []
  const body = JSON.parse(text.slice(start, end + 1)) as {
    ccr?: { data?: Raw[] }
    data?: Raw[]
  }

  return body.ccr?.data ?? body.data ?? []
}

function toSession(r: Raw): InboxSession {
  const bucket = BUCKETS[r.status_bucket ?? ''] ?? 'other'
  const needs = r.post_turn_summary?.needs_action ?? ''
  const recent = r.post_turn_summary?.recent_action ?? ''

  return {
    id: r.id ?? '',
    title: (r.title ?? 'Untitled').slice(0, 120),
    bucket,
    note: (needs || r.task_summary || recent || '').slice(0, 240),
    origin: ORIGINS[r.origin ?? ''] ?? r.origin ?? '',
    where: r.environment_kind === 'anthropic_cloud' ? 'cloud' : 'your computer',
    updatedAt: r.updated_at ?? '',
    unread: r.unread === true,
    archived: r.session_status === 'SESSION_STATUS_ARCHIVED',
    link: `https://claude.ai/code/${r.id ?? ''}`,
  }
}

type BoardRow = {
  id?: string
  data?: {
    title?: string
    status?: string
    needs?: string
    source?: string
    link?: string
    updatedAt?: number
  }
}

const BOARD_BUCKETS: Record<string, Bucket> = {
  waiting: 'blocked',
  failed: 'failed',
  review: 'review',
  working: 'working',
  done: 'done',
}
const SOURCES: Record<string, string> = { chat: 'chat', cowork: 'Cowork', code: 'Claude Code' }

/** db_list answers a summary, then one JSON document per line. */
function parseBoard(text: string): InboxSession[] {
  const out: InboxSession[] = []
  for (const line of text.split('\n')) {
    const l = line.trim()
    if (!l.startsWith('{"data"') && !l.startsWith('{"id"')) continue
    try {
      const row = JSON.parse(l) as BoardRow
      const d = row.data ?? {}
      if (!row.id) continue
      const link = typeof d.link === 'string' && d.link.startsWith('https://') ? d.link : boardUrl
      out.push({
        id: `board:${row.id}`,
        title: String(d.title ?? 'Untitled task').slice(0, 120),
        bucket: BOARD_BUCKETS[String(d.status ?? 'working')] ?? 'working',
        note: String(d.needs ?? '').slice(0, 240),
        origin: SOURCES[String(d.source ?? '')] ?? String(d.source ?? ''),
        where: 'task board',
        updatedAt: typeof d.updatedAt === 'number' ? new Date(d.updatedAt).toISOString() : '',
        unread: false,
        archived: false,
        link,
      })
    } catch {
      // A malformed line is skipped, not fatal.
    }
  }

  return out
}

function textOf(res: { content: McpContentBlock[] }): string {
  return res.content
    .map((b: McpContentBlock) => (b.type === 'text' ? (b as { text: string }).text : ''))
    .join('')
}

function age(iso: string, now: number): string {
  const t = Date.parse(iso)
  if (!t || !now) return ''
  const m = Math.max(0, Math.round((now - t) / 60_000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.round(m / 60)
  if (h < 48) return `${h}h ago`

  return `${Math.round(h / 24)}d ago`
}

const NEEDS_YOU: Bucket[] = ['blocked', 'failed', 'review']

let busy = false

async function refresh($: EngineInterface, notify: boolean) {
  if (busy) return
  busy = true
  try {
    const before = await read($, snapshot)
    const res = await $.mcp.call(SERVER, 'list_sessions', { mine: true, limit: 50 })
    const text = textOf(res)
    if (res.isError) throw new Error(text.slice(0, 200) || 'list_sessions failed')
    const sessions = parseRows(text).map(toSession).filter(s => s.id)
    // The board is optional: if it cannot be read, the sessions still show.
    let boardError = ''
    if (boardSlug) try {
      if (!boardUrl) {
        const info = await $.mcp.call(BOARD_SERVER, 'get_artifact', { slug: boardSlug })
        const found = /"url"\s*:\s*"(https:\/\/[^"]+)"/.exec(textOf(info))
        if (found?.[1]) boardUrl = found[1]
      }
      const board = await $.mcp.call(BOARD_SERVER, 'db_list', { slug: boardSlug, collection: 'tasks' })
      const boardText = textOf(board)
      if (board.isError) boardError = boardText.slice(0, 160) || 'task board unavailable'
      else sessions.push(...parseBoard(boardText))
    } catch (err) {
      boardError = err instanceof Error ? err.message : String(err)
    }
    const now = await $.clock.now()

    // Ping only on a change into a state that needs the person.
    if (notify && before.fetchedAt > 0) {
      const old = new Map(before.sessions.map(s => [s.id, s.bucket]))
      for (const s of sessions) {
        if (!NEEDS_YOU.includes(s.bucket) || old.get(s.id) === s.bucket) continue
        const verb =
          s.bucket === 'blocked' ? 'needs you' : s.bucket === 'failed' ? 'failed' : 'is ready to review'
        void $.ui.notify(s.note || `${s.title} ${verb}`, {
          title: `${s.title} ${verb}`,
          key: `inbox-${s.id}`,
        })
      }
    }

    await update($, snapshot, () => ({
      sessions,
      fetchedAt: now,
      error: boardError ? `Task board: ${boardError}` : '',
    }))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await update($, snapshot, s => ({ ...s, error: message }))
  } finally {
    busy = false
  }
}

async function openInbox($: EngineInterface) {
  await $.ui.open({ id: PANE, title: 'Inbox', focus: true })
  void refresh($, false)
}

export const register: Register = (on, options) => {
  const board = options.board
  boardSlug = typeof board === 'string' ? board.trim() : ''
  boardUrl = ''

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'inbox',
      description: 'Open the session inbox: every Claude session and what it needs',
    })
    void $.ui.open({ id: PANE, title: 'Inbox' })
    void refresh($, false)
    $.clock.every(POLL_MS, () => refresh($, true))

    return next(e)
  })

  on('command.run', { command: 'inbox' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Inbox' })
    await refresh($, false)
    const { sessions } = await read($, snapshot)
    const waiting = sessions.filter(s => !s.archived && NEEDS_YOU.includes(s.bucket)).length

    return { text: `Inbox opened. ${waiting} session(s) need you.` }
  })

  // One-tap button above the prompt: counts, and opens the Inbox pane.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const snap = await read($, snapshot)
    const live = snap.sessions.filter(s => !s.archived)
    const waiting = live.filter(s => NEEDS_YOU.includes(s.bucket)).length
    const working = live.filter(s => s.bucket === 'working').length
    const summary = !snap.fetchedAt
      ? 'Inbox loading…'
      : waiting > 0
        ? `${waiting} waiting on you · ${working} working`
        : `Nothing waiting · ${working} working`

    return (
      <Box flexDirection="row" gap={1} alignItems="center">
        <Text bold={waiting > 0} color={waiting > 0 ? 'warning' : undefined} dimColor={waiting === 0}>
          {summary}
        </Text>
        <Button key="open-inbox" variant={waiting > 0 ? 'primary' : 'secondary'} onPress={() => openInbox($)}>
          Inbox
        </Button>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const snap = await read($, snapshot)
    const doneOpen = await read($, showDone)
    const live = snap.sessions.filter(s => !s.archived)
    const now = snap.fetchedAt

    const row = (s: InboxSession) => (
      <Box key={s.id} flexDirection="column" paddingBottom={1}>
        <Text bold={s.bucket !== 'done'}>
          <Link href={s.link}>{s.title}</Link>
        </Text>
        {s.note ? <Text>{s.note}</Text> : null}
        <Text dimColor>
          {[s.where === 'task board' ? `from ${s.origin || 'a chat'}` : s.where, s.where !== 'task board' && s.origin && `started on ${s.origin}`, age(s.updatedAt, now)]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </Box>
    )

    const section = (label: string, color: string, list: InboxSession[]) =>
      list.length === 0 ? null : (
        <Box flexDirection="column" gap={0}>
          <Text bold color={color}>
            {label} ({list.length})
          </Text>
          {list.map(row)}
        </Box>
      )

    const pick = (...b: Bucket[]) => live.filter(s => b.includes(s.bucket))
    const done = pick('done', 'other')

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text dimColor>
            {snap.fetchedAt ? `Updated ${age(new Date(snap.fetchedAt).toISOString(), now) || 'just now'}` : 'Loading…'}
          </Text>
          <Box flexDirection="row" gap={1}>
            {boardUrl ? <Link href={boardUrl}>Task board</Link> : null}
            <Button key="refresh" onPress={() => refresh($, true)}>Refresh</Button>
          </Box>
        </Box>
        {snap.error ? <Text color="error">{snap.error}</Text> : null}
        {snap.fetchedAt > 0 && pick('blocked', 'failed', 'review').length === 0 ? (
          <Text color="success">Nothing is waiting on you.</Text>
        ) : null}
        {section('Waiting on you', 'warning', pick('blocked'))}
        {section('Failed', 'error', pick('failed'))}
        {section('Ready to review', 'suggestion', pick('review'))}
        {section('Working', 'permission', pick('working'))}
        {done.length > 0 ? (
          <Box flexDirection="column">
            <Button key="toggle-done" plain onPress={() => update($, showDone, v => !v)}>
              <Text dimColor>
                {doneOpen ? '▾' : '▸'} Done ({done.length})
              </Text>
            </Button>
            {doneOpen ? done.slice(0, 15).map(row) : null}
          </Box>
        ) : null}
      </Box>
    )
  })
}
