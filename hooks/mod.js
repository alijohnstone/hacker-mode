// Hacker Mode's part inside Claude Code.
//
// Hacker Mode itself plays on a local browser page (http://localhost:4747), fed
// by the plugin's hooks. This small mod adds two things:
//
// - A row above the prompt with a one-click "Open Hacker Mode" link, shown when
//   a session starts with Hacker Mode on. Claude Code can't open the desktop
//   app's Browser pane for a plugin, so the link is the next best thing: in the
//   desktop app, a clicked link can open in the Browser pane beside the chat.
//   The row hides itself once the page is open, or when you press Hide.
// - The /hacker-mode command, which turns it on or off. The choice is saved in
//   the plugin's own data folder, so it lasts between sessions.
//
// It saves only one setting, on or off. Its only network requests go to the
// local page server on 127.0.0.1: asking whether a page is open, and telling it
// to stop when you turn Hacker Mode off.

import { atom, read, update } from 'claude-code';

const isLinkShown = atom({ plugin: 'hacker-mode', key: 'isLinkShown' }, false);

const POLL_MS = 2000;

let enabled = true;
let settingsPath = null;
let port = 4747;
let poll = null; // the timer that checks for an open page

const page = () => 'http://localhost:' + port;
const server = () => 'http://127.0.0.1:' + port;

async function loadSettings($) {
  try {
    const env = await $.process.hookEnv();
    const p = Number(env.HACKER_MODE_PORT);
    if (Number.isInteger(p) && p > 0 && p < 65536) port = p;
    if (env.CLAUDE_PLUGIN_DATA) settingsPath = env.CLAUDE_PLUGIN_DATA + '/settings.json';
  } catch { /* no data folder: the switch lasts for this session only */ }
  if (!settingsPath) return;
  try {
    const saved = JSON.parse(await $.fs.read(settingsPath));
    enabled = saved.enabled !== false;
  } catch { /* first run: on */ }
}

async function saveSettings($) {
  if (!settingsPath) return;
  try { await $.fs.write(settingsPath, JSON.stringify({ enabled }) + '\n'); } catch { /* ignore */ }
}

async function stopPageServer($) {
  try {
    await $.http.fetch(server() + '/quit', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hacker-mode': '1' },
      body: '{}',
      timeoutMs: 800,
    });
  } catch { /* not running */ }
}

// True when a Hacker Mode page is connected to the local server.
async function isPageOpen($) {
  try {
    const res = await $.http.fetch(server() + '/health', { timeoutMs: 800 });
    if (!res.ok) return false;
    const body = JSON.parse(res.text);
    return body.app === 'hacker-mode' && body.clients > 0;
  } catch {
    return false;
  }
}

async function hideLink($) {
  if (poll) { poll.cancel(); poll = null; }
  await update($, isLinkShown, () => false);
}

// Show the link row until a page connects (or Hide, or off).
async function showLink($) {
  if (await isPageOpen($)) return hideLink($);
  await update($, isLinkShown, () => true);
  if (poll) return;
  poll = $.clock.every(POLL_MS, async () => {
    if (await isPageOpen($)) await hideLink($);
  });
}

const OPEN_HINT = () => 'Open ' + page() + ' to play. In the Claude desktop app, click the link above the prompt and it can open in the Browser pane beside your chat (or open the pane with Cmd+Shift+B and go there). It starts with your next prompt.';

export function register(on) {
  on('session.start', async ($, e, next) => {
    await loadSettings($);
    try {
      await $.command.register({ name: 'hacker-mode', description: 'Hacker Mode: turn it on or off, or get the page link', argumentHint: '[on|off|status]' });
    } catch { /* name taken */ }
    const result = await next(e);
    if (enabled) await showLink($);
    return result;
  });

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!enabled || e.props.hasSurvey || !(await read($, isLinkShown))) return next(e);
    const { Box, Text, Link, Button } = $.ui.resolve(e);
    return h(Box, { gap: 'sm' },
      h(Text, null, 'Hacker Mode is on: ', h(Link, { href: page() }, 'Open Hacker Mode'), h(Text, { dimColor: true }, '  ' + page())),
      h(Button, { key: 'hide', label: 'Hide', onPress: () => hideLink($) }),
    );
  });

  on('command.run', { command: 'hacker-mode' }, async ($, e) => {
    const arg = String(e.args || '').trim().toLowerCase();
    let text;
    if (arg === 'status') {
      if (enabled) await showLink($);
      text = enabled ? 'Hacker Mode is on. ' + OPEN_HINT() : 'Hacker Mode is off. Turn it on with /hacker-mode on.';
    } else if (arg === 'off' || (arg === '' && enabled)) {
      enabled = false;
      await saveSettings($);
      await hideLink($);
      await stopPageServer($);
      text = 'Hacker Mode is off, and stays off in new sessions. Turn it back on with /hacker-mode.';
    } else if (arg === 'on' || arg === '' || arg === 'page') {
      enabled = true;
      await saveSettings($);
      await showLink($);
      text = 'Hacker Mode is on. ' + OPEN_HINT();
    } else {
      text = 'Use /hacker-mode on, off or status.';
    }
    return { text, isTextDisplayOnly: true };
  });
}

// Exported for tests only.
export const _internals = { isEnabled: () => enabled, port: () => port };
