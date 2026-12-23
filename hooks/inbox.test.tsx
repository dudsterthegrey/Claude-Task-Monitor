import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'session-inbox',
  component: 'Pane',
  requestId: 'session-inbox',
  props: {
    title: 'Inbox',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const rows = (bucket: string) => ({
  ccr: {
    data: [
      { id: 'session_a', title: 'Draft the newsletter', session_status: 'SESSION_STATUS_IDLE', status_bucket: bucket,
        origin: 'mobile_app', environment_kind: 'anthropic_cloud', updated_at: '2026-12-18T21:18:03Z',
        post_turn_summary: { needs_action: 'Should I send the first draft?' } },
      { id: 'session_b', title: 'Build the app', session_status: 'SESSION_STATUS_RUNNING',
        status_bucket: 'SESSION_STATUS_BUCKET_WORKING', origin: 'desktop_app', environment_kind: 'anthropic_cloud',
        updated_at: '2026-12-18T22:05:27Z', task_summary: 'building the import screen' },
      { id: 'session_c', title: 'Old thing', session_status: 'SESSION_STATUS_ARCHIVED',
        status_bucket: 'SESSION_STATUS_BUCKET_COMPLETED', origin: 'claude_code_cli', environment_kind: 'bridge' },
    ],
  },
})

test('groups sessions and pings when one starts waiting on you', { options: { board: 'test-board' } }, async ($, on) => {
  let bucket = 'SESSION_STATUS_BUCKET_WORKING'
  const pings: string[] = []
  on('command.register', () => ({ value: { command: 'inbox' } }))
  on('clock.every', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.now', () => ({ value: Date.parse('2026-12-18T22:20:00Z') }))
  let boardStatus = 'working'
  on('mcp.call', (_, e) => {
    if (e.tool === 'db_list') {
      const doc = { data: { title: 'Plan the trip', status: boardStatus, needs: 'Pick a hotel', source: 'chat',
        link: 'https://claude.ai/chat/abc', updatedAt: Date.parse('2026-12-18T22:00:00Z') }, id: 'trip', version: 1 }
      return { value: { isError: false, content: [{ type: 'text', text: `{"count":1}<untrusted-x>\n${JSON.stringify(doc)}\n</untrusted-x>` }] } }
    }
    return { value: { isError: false, content: [{ type: 'text', text: `<wrap>${JSON.stringify(rows(bucket))}</wrap>` }] } }
  })
  on('ui.notify', (_, e) => {
    pings.push(e.title ?? '')
    return { value: { isSent: true as const, channel: 'client' as const } }
  })
  on('command.run', () => ({ text: '' }))

  await $.session.start({ cwd: '/', surface: 'mobile', isInteractive: true })
  const first = await $.command.run({ command: 'inbox', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect(first.text).toBe('Inbox opened. 0 session(s) need you.')

  bucket = 'SESSION_STATUS_BUCKET_BLOCKED'
  boardStatus = 'waiting'
  const ui = await $.ui.mount({ ...PANE, surface: 'mobile' })
  await ui.press({ key: 'refresh' })
  expect(pings).toEqual(['Draft the newsletter needs you', 'Plan the trip needs you'])

  expect((await ui.find({ type: 'Text', text: /Waiting on you/ }))?.text).toBe('Waiting on you (2)')
  expect((await ui.find({ type: 'Text', text: /Working/ }))?.text).toBe('Working (1)')
  expect(await ui.find({ type: 'Text', text: /Pick a hotel/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /from chat/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Should I send/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Old thing/ })).toBeFalsy()
  await ui.unmount()
})

test('the button row above the prompt shows the count and opens the inbox', { options: { board: 'test-board' } }, async ($, on) => {
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('clock.now', () => ({ value: Date.parse('2026-12-18T22:20:00Z') }))
  on('command.register', () => ({ value: { command: 'inbox' } }))
  on('mcp.call', (_, e) => {
    const doc = { id: 'trip', data: { title: 'Plan the trip', status: 'waiting', needs: 'Pick a hotel', source: 'chat' } }
    const text = e.tool === 'db_list' ? `{"count":1}\n${JSON.stringify(doc)}\n` : '{"ccr":{"data":[]}}'
    return { value: { isError: false, content: [{ type: 'text', text }] } }
  })
  await $.command.run({ command: 'inbox', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  opened.length = 0

  for (const surface of ['mobile', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'session-inbox', component: 'AbovePrompt', surface,
      props: { bodyColumns: 60, hasSurvey: false, view: {} },
    } as never)
    expect((await ui.find({ type: 'Text', text: /waiting/ }))?.text).toBe('1 waiting on you · 0 working')
    await ui.press({ key: 'open-inbox' })
    await ui.unmount()
  }
  expect(opened).toEqual(['session-inbox', 'session-inbox'])
})
