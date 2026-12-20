import { expect, mock, test } from 'claude-code/testing'

const ROW = {
  plugin: 'hacker-mode',
  component: 'AbovePrompt',
  props: { hasSurvey: false },
} as const

// Stand in for the engine: no saved setting, a page server with `clients`
// pages open, and a place to see what was saved.
function engine(on: any, opts: { clients?: number; saved?: string; port?: string } = {}) {
  const writes: string[] = []
  const clock = mock.clock(on)
  let clients = opts.clients ?? 0
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data', ...(opts.port ? { HACKER_MODE_PORT: opts.port } : {}) } }))
  on('fs.read', () => (opts.saved != null ? { value: opts.saved } : { deny: 'missing' }))
  on('fs.write', (_: any, e: any) => { writes.push(String(e.text)); opts.saved = writes[writes.length - 1]; return { value: {} } })
  on('command.register', () => ({ value: { command: 'hacker-mode' } }))
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ app: 'hacker-mode', clients }) } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  return { writes, clock, openPage: () => { clients = 1 } }
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`a new session shows the Open Hacker Mode link (${surface})`, async ($, on) => {
    engine(on)
    await $.session.start({ cwd: '/', surface, isInteractive: true })
    const ui = await $.ui.mount({ ...ROW, surface })
    const link = await ui.find({ type: 'Link' })
    expect(link?.props.href).toBe('http://localhost:4747')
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

test('no link when the page is already open', async ($, on) => {
  engine(on, { clients: 1 })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' })
  expect(await ui.find({ type: 'Link' })).toBeUndefined()
  await ui.unmount()
})

test('the link goes away by itself once the page is open', async ($, on) => {
  const eng = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' })
  expect(await ui.find({ type: 'Link' })).toBeDefined()
  eng.openPage()
  await eng.clock.advance(2000)
  expect(await ui.find({ type: 'Link' })).toBeUndefined()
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
