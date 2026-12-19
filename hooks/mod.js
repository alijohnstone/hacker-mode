// Hacker Mode's switch inside Claude Code.
//
// This small mod adds the /hacker-mode command. Hacker Mode itself plays on a
// local browser page (http://localhost:4747), fed by the plugin's hooks. The
// command turns it on or off and gives you the page's address. It saves only
// one setting, on or off, in the plugin's own data folder, and its only network
// request is telling the local page server (127.0.0.1) to stop when you turn it off.

const PORT = 4747;
const PAGE = 'http://localhost:' + PORT;

let enabled = true;
let settingsPath = null;

async function loadSettings($) {
  try {
    const env = await $.process.hookEnv();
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
    await $.http.fetch('http://127.0.0.1:' + PORT + '/quit', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hacker-mode': '1' },
      body: '{}',
      timeoutMs: 800,
    });
  } catch { /* not running */ }
}

const OPEN_HINT = 'Open ' + PAGE + ' to play. In the Claude desktop app, open the Browser pane (Cmd+Shift+B) and go there, so it sits beside your chat. It starts with your next prompt.';

export function register(on) {
  on('session.start', async ($, e, next) => {
    await loadSettings($);
    try {
      await $.command.register({ name: 'hacker-mode', description: 'Hacker Mode: turn it on or off, or get the page address', argumentHint: '[on|off|status]' });
    } catch { /* name taken */ }
    return next(e);
  });

  on('command.run', { command: 'hacker-mode' }, async ($, e) => {
    const arg = String(e.args || '').trim().toLowerCase();
    let text;
    if (arg === 'status') {
      text = enabled ? 'Hacker Mode is on. ' + OPEN_HINT : 'Hacker Mode is off. Turn it on with /hacker-mode on.';
    } else if (arg === 'off' || (arg === '' && enabled)) {
      enabled = false;
      await saveSettings($);
      await stopPageServer($);
      text = 'Hacker Mode is off. Turn it back on with /hacker-mode.';
    } else if (arg === 'on' || arg === '' || arg === 'page') {
      enabled = true;
      await saveSettings($);
      text = 'Hacker Mode is on. ' + OPEN_HINT;
    } else {
      text = 'Use /hacker-mode on, off or status.';
    }
    return { text, isTextDisplayOnly: true };
  });
}

// Exported for tests only.
export const _internals = { isEnabled: () => enabled };
