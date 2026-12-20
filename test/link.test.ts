import { expect, mock, test } from 'claude-code/testing'

const ROW = {
  plugin: 'hacker-mode',
  component: 'AbovePrompt',
  props: { hasSurvey: false },
} as const

// Stand in for the engine: no saved setting unless given, a page server with
// `clients` pages open, and a record of what was saved.
function engine(on: any, opts: { clients?: number; saved?: string; port?: string; tabs?: string; noPane?: boolean; mcpOnly?: boolean } = {}) {
  const writes: string[] = []
  const pane: { tool: string; args: any }[] = []
  const toasts: string[] = []
  const clock = mock.clock(on)
  on('mcp.connect', () => ({ value: opts.noPane ? { isConnected: false, reason: 'not-found', message: 'no such server' } : { isConnected: true, server: 'Claude_Browser' } }))
  const answer = (tool: string) => (tool === 'tabs_context' ? (opts.tabs ?? 'Tabs: none. The Browser pane is displayed.') : 'Opened tab 7')
  const via: string[] = []
  // The desktop app gives the session the pane's tools as mcp__Claude_Browser__*.
  on('tool.call', (_: any, e: any) => {
    const m = /^mcp__Claude_Browser__(.+)$/.exec(e.tool)
    if (!m || opts.noPane || opts.mcpOnly) return { deny: 'No tool named ' + e.tool }
    const { tool, ...args } = e
    pane.push({ tool: m[1], args }); via.push('tool')
    return { result: {}, text: answer(m[1]) }
  })
  on('mcp.call', (_: any, e: any) => {
    via.push('mcp')
    pane.push({ tool: e.tool, args: e.args })
    const text = answer(e.tool)
    return { value: { content: [{ type: 'text', text }], isError: false } }
  })
  on('ui.toast', (_: any, e: any) => { toasts.push(String(e.text ?? e)); return { value: {} } })
  const clients = opts.clients ?? 0
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data', ...(opts.port ? { HACKER_MODE_PORT: opts.port } : {}) } }))
  on('fs.read', () => (opts.saved != null ? { value: opts.saved } : { deny: 'missing' }))
  on('fs.write', (_: any, e: any) => { writes.push(String(e.text)); opts.saved = writes[writes.length - 1]; return { value: {} } })
  on('command.register', () => ({ value: { command: 'hacker-mode' } }))
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ app: 'hacker-mode', clients }) } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  return { writes, pane, toasts, clock, via }
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`a new session shows the Open Hacker Mode link (${surface})`, async ($, on) => {
    engine(on)
    await $.session.start({ cwd: '/', surface, isInteractive: true })
    const ui = await $.ui.mount({ ...ROW, surface })
    const link = await ui.find({ type: 'Link' })
    expect(link?.props.href).toBe('http://localhost:1337')
    await ui.unmount()
  })
}

test('the link uses HACKER_MODE_PORT', async ($, on) => {
  engine(on, { port: '4848' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' })
  expect((await ui.find({ type: 'Link' }))?.props.href).toBe('http://localhost:4848')
  await ui.unmount()
})

test('the link shows even when an old page is still open', async ($, on) => {
  engine(on, { clients: 3 })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' })
  expect((await ui.find({ type: 'Link' }))?.props.href).toBe('http://localhost:1337')
  await ui.unmount()
})

test('Hide removes the link', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' })
  await ui.press({ key: 'hide' })
  expect(await ui.find({ type: 'Link' })).toBeUndefined()
  await ui.unmount()
})

test('no link when it was switched off in an earlier session', async ($, on) => {
  engine(on, { saved: '{"enabled":false}\n' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' })
  expect(await ui.find({ type: 'Link' })).toBeUndefined()
  await ui.unmount()
})

test('/hacker-mode switches off and on, saving the choice', async ($, on) => {
  const eng = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const off = await $.command.run({ command: 'hacker-mode', args: '' })
  expect(off.text).toMatch(/off/)
  expect(eng.writes.at(-1)).toBe('{"enabled":false}\n')
  let ui = await $.ui.mount({ ...ROW, surface: 'desktop' })
  expect(await ui.find({ type: 'Link' })).toBeUndefined()
  await ui.unmount()

  const back = await $.command.run({ command: 'hacker-mode', args: '' })
  expect(back.text).toMatch(/is on/)
  expect(eng.writes.at(-1)).toBe('{"enabled":true}\n')
  ui = await $.ui.mount({ ...ROW, surface: 'desktop' })
  expect(await ui.find({ type: 'Link' })).toBeDefined()
  await ui.unmount()
})

const opened = (pane: { tool: string; args: any }[]) => pane.filter((c) => c.tool === 'preview_start').map((c) => c.args.url)

test('in the desktop app, the page opens in the Browser pane by itself', async ($, on) => {
  const eng = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await eng.clock.advance(0)
  expect(opened(eng.pane)).toEqual(['http://localhost:1337'])
  expect(eng.via.every((v) => v === 'tool')).toBe(true)
})

test('without the pane tools in the session, it falls back to MCP', async ($, on) => {
  const eng = engine(on, { mcpOnly: true })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await eng.clock.advance(0)
  expect(opened(eng.pane)).toEqual(['http://localhost:1337'])
  expect(eng.via).toContain('mcp')
})

test('it opens on HACKER_MODE_PORT', async ($, on) => {
  const eng = engine(on, { port: '4848' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await eng.clock.advance(0)
  expect(opened(eng.pane)).toEqual(['http://localhost:4848'])
})

test('no second tab when Hacker Mode is already open in the pane', async ($, on) => {
  const eng = engine(on, { tabs: 'Tab 3: HACKER MODE http://localhost:1337/ (active)' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await eng.clock.advance(0)
  expect(opened(eng.pane)).toEqual([])
})

test('the terminal opens nothing by itself', async ($, on) => {
  const eng = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await eng.clock.advance(0)
  expect(eng.pane).toEqual([])
})

test('nothing opens when Hacker Mode is off', async ($, on) => {
  const eng = engine(on, { saved: '{"enabled":false}\n' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await eng.clock.advance(0)
  expect(eng.pane).toEqual([])
})

const TABS = (pane: string) => JSON.stringify({ browserOpen: true, tabs: [
  { tabId: 'seed', origin: 'https://example.com', isActive: true },
  { tabId: 't9', origin: 'http://localhost:1337', isActive: false },
] }) + '\nThe Browser pane is ' + pane + '.'

test('Open beside chat brings the existing Hacker Mode tab to the front', async ($, on) => {
  const eng = engine(on, { tabs: TABS('displayed') })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await eng.clock.advance(0)
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' })
  await ui.press({ key: 'open' })
  expect(opened(eng.pane)).toEqual([])
  expect(eng.pane.filter((c) => c.tool === 'tabs_select').map((c) => c.args.tabId)).toContain('t9')
  expect(eng.toasts).toEqual([])
  await ui.unmount()
})

test('when the pane is hidden, it says how to show it', async ($, on) => {
  const eng = engine(on, { tabs: TABS('hidden') })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await eng.clock.advance(0)
  expect(eng.toasts.join(' ')).toMatch(/Press Cmd\+Shift\+B to show it/)
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' })
  await ui.press({ key: 'open' })
  expect(eng.toasts.length).toBe(2)
  await ui.unmount()
})

test('a newly opened tab in a showing pane needs no message', async ($, on) => {
  const eng = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await eng.clock.advance(0)
  expect(opened(eng.pane)).toEqual(['http://localhost:1337'])
  expect(eng.toasts).toEqual([])
})

test('without a Browser pane, Open beside chat says what to do', async ($, on) => {
  const eng = engine(on, { noPane: true })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await eng.clock.advance(0)
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' })
  await ui.press({ key: 'open' })
  expect(eng.toasts.join(' ')).toMatch(/Cmd\+Shift\+B/)
  expect(eng.toasts.join(' ')).toMatch(/No tool named mcp__Claude_Browser__preview_start/)
  await ui.unmount()
})
