// Hacker Mode's part inside Claude Code.
//
// Hacker Mode itself plays on a local browser page (http://localhost:1337), fed
// by the plugin's hooks. This small mod adds two things:
//
// - In the Claude desktop app, the page opens by itself in the Browser pane
//   beside the chat when a session starts, through the pane's own tools
//   (mcp__Claude_Browser__*, run as Claude's own tool calls are). If a Hacker Mode tab is already open there,
//   it doesn't open another.
// - A row above the prompt, shown when a session starts with Hacker Mode on:
//   an "Open beside chat" button in the desktop app (it opens the page in the
//   Browser pane), and a plain link everywhere else. The row stays until you
//   press Hide (or turn Hacker Mode off).
// - The /hacker-mode command, which turns it on or off. The choice is saved in
//   the plugin's own data folder, so it lasts between sessions.
//
// It saves only one setting, on or off. Its only network requests go to the
// local page server on 127.0.0.1: checking it's up before opening the page,
// and telling it to stop when you turn Hacker Mode off.

import { atom, read, update } from 'claude-code';

const isLinkShown = atom({ plugin: 'hacker-mode', key: 'isLinkShown' }, false);

let enabled = true;
let settingsPath = null;
let port = 1337;
let surface = null; // 'desktop', 'terminal', 'vscode' or 'mobile'

const BROWSER = 'Claude_Browser'; // the desktop app's Browser pane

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

async function isServerUp($) {
  try {
    const res = await $.http.fetch(server() + '/health', { timeoutMs: 500 });
    return res.ok && JSON.parse(res.text).app === 'hacker-mode';
  } catch {
    return false;
  }
}

// The hooks start the page server as the session starts; give it a moment.
async function waitForServer($) {
  for (let i = 0; i < 10; i++) {
    if (await isServerUp($)) return true;
    await $.clock.sleep(300);
  }
  return false;
}

const textOf = (result) => (result && Array.isArray(result.content) ? result.content.map((b) => (b && b.text) || '').join('\n') : '');

let lastFailure = ''; // why the pane couldn't be reached, for the toast

// Runs one of the Browser pane's tools. First the way Claude's own calls run
// (the desktop app gives Claude these tools as mcp__Claude_Browser__*), then,
// if the session has no such tool, through the plugin's MCP access.
async function paneTool($, tool, args) {
  try {
    const r = await $.tool.call({ tool: 'mcp__' + BROWSER + '__' + tool, ...args });
    if (r && r.deny) throw new Error(r.deny);
    if (r && r.isError) throw new Error(r.text || 'the tool reported an error');
    return (r && r.text) || '';
  } catch (first) {
    let c;
    try { c = await $.mcp.connect(BROWSER); } catch (e) { throw first; }
    if (!c || !c.isConnected) throw first;
    const r = await $.mcp.call(c.server, tool, args);
    if (!r || r.isError) throw new Error(textOf(r) || 'the tool reported an error');
    return textOf(r);
  }
}

// What the pane's tabs_context says: the Hacker Mode tab, if any, and whether
// the pane is showing. Its text holds JSON ({ browserOpen, tabs: [{ tabId,
// origin, isActive }] }) and ends by saying if the pane is displayed or hidden.
function readTabs(text) {
  let tabId = null;
  try {
    const json = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    const tab = (json.tabs || []).find((t) => /^https?:\/\/(localhost|127\.0\.0\.1):(\d+)/.test(String(t.origin || t.url || '')) &&
      String(t.origin || t.url).includes(':' + port));
    if (tab) tabId = tab.tabId;
  } catch { /* not JSON: fall back to the text */ }
  const found = tabId != null || text.includes('localhost:' + port) || text.includes('127.0.0.1:' + port);
  const isShowing = !/\b(hidden|not open|not displayed|isn't open|is closed)\b/i.test(text) && /\bdisplayed\b/i.test(text);
  return { found, tabId, isShowing };
}

// Opens the page in the desktop app's Browser pane, or brings its tab to the
// front if one is open. A plugin can't make the pane itself appear; that's the
// person's choice. Resolves { result: 'opened' | 'already' | 'failed', isShowing }.
async function openInPane($) {
  try {
    let tabs = { found: false, tabId: null, isShowing: false };
    try { tabs = readTabs(await paneTool($, 'tabs_context', {})); } catch { /* can't list tabs: open one */ }
    if (tabs.found) {
      if (tabs.tabId != null) { try { await paneTool($, 'tabs_select', { tabId: tabs.tabId }); } catch { /* leave it */ } }
      return { result: 'already', isShowing: tabs.isShowing };
    }
    await paneTool($, 'preview_start', { url: page() });
    let isShowing = false;
    try { isShowing = readTabs(await paneTool($, 'tabs_context', {})).isShowing; } catch { /* unknown */ }
    return { result: 'opened', isShowing };
  } catch (e) {
    lastFailure = String((e && e.message) || e).slice(0, 160);
    return { result: 'failed', isShowing: false };
  }
}

const SHOW_HINT = 'Hacker Mode is open in the Browser pane. Press Cmd+Shift+B to show it.';

async function autoOpen($) {
  if (!enabled || surface !== 'desktop') return;
  if (!(await waitForServer($))) return;
  const r = await openInPane($);
  if (r.result !== 'failed' && !r.isShowing) $.ui.toast(SHOW_HINT);
}

async function pressOpen($) {
  await waitForServer($);
  const r = await openInPane($);
  if (r.result === 'failed') $.ui.toast("Couldn't open the Browser pane" + (lastFailure ? ' (' + lastFailure + ')' : '') + '. Press Cmd+Shift+B and go to ' + page());
  else if (!r.isShowing) $.ui.toast(SHOW_HINT);
}

async function hideLink($) {
  await update($, isLinkShown, () => false);
}

async function showLink($) {
  await update($, isLinkShown, () => true);
}

const OPEN_HINT = () => 'Open ' + page() + ' to play. In the Claude desktop app it opens in the Browser pane beside your chat (Open beside chat, above the prompt, opens it again). It starts with your next prompt.';

export function register(on) {
  on('session.start', async ($, e, next) => {
    await loadSettings($);
    try {
      await $.command.register({ name: 'hacker-mode', description: 'Hacker Mode: turn it on or off, or get the page link', argumentHint: '[on|off|status]' });
    } catch { /* name taken */ }
    surface = e.surface || null;
    const result = await next(e);
    if (enabled) {
      await showLink($);
      $.clock.after(0, () => autoOpen($)); // in the background: never holds up the session
    }
    return result;
  });

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!enabled || e.props.hasSurvey || !(await read($, isLinkShown))) return next(e);
    const { Box, Text, Link, Button } = $.ui.resolve(e);
    if (e.surface === 'desktop') {
      return h(Box, { gap: 'sm' },
        h(Text, null, 'Hacker Mode is on', h(Text, { dimColor: true }, '  ', h(Link, { href: page() }, page()))),
        h(Button, { key: 'open', label: 'Open beside chat', onPress: () => pressOpen($) }),
        h(Button, { key: 'hide', label: 'Hide', onPress: () => hideLink($) }),
      );
    }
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
      $.clock.after(0, () => autoOpen($));
      text = 'Hacker Mode is on. ' + OPEN_HINT();
    } else {
      text = 'Use /hacker-mode on, off or status.';
    }
    return { text, isTextDisplayOnly: true };
  });
}

// Exported for tests only.
export const _internals = { isEnabled: () => enabled, port: () => port };
