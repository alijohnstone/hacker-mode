// Hacker Mode, inside Claude Code.
//
// This module runs inside Claude Code as a mod. It adds the /hacker-mode
// command and, in "pane" mode, draws Hacker Mode in a pane beside your chat:
// when you send a prompt the pane takes the keyboard, you mash keys, and it
// reveals the real code Claude just wrote. Everything stays in this module's
// memory. It makes no network requests except to tell the optional local page
// server (127.0.0.1 only) to stop, and the only file it writes is its own
// on/off setting.

const PANE = 'hacker-mode';
const PORT = 4747;
const MAX_LINES = 400; // lines of scrollback kept in memory
const REPLAY_CAP = 400; // lines replayed per edit
const EDIT_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const WAIT_LINES = ['compiling...', 'bypassing firewall...', 'decrypting payload...', 'rerouting through proxy...', 'escalating privileges...', 'injecting packets...', 'cracking hashes...'];
const ALERTS = {
  permission: ['ACCESS DENIED', 'FIREWALL: Claude needs your permission. Answer it in Claude Code.'],
  question: ['INPUT REQUIRED', 'Claude asked you a question. Answer it in Claude Code.'],
  plan: ['AUTHORIZATION REQUIRED', 'Claude wants you to approve its plan. Answer it in Claude Code.'],
};

// ---- settings (only on/off and where to show it are saved) -------------------
let settings = { enabled: true, display: 'pane', speed: 4 };
let settingsPath = null;

async function loadSettings($) {
  try {
    const env = await $.process.hookEnv();
    if (env.CLAUDE_PLUGIN_DATA) settingsPath = env.CLAUDE_PLUGIN_DATA + '/settings.json';
  } catch { /* no data folder: settings last for this session only */ }
  if (!settingsPath) return;
  try { settings = { ...settings, ...JSON.parse(await $.fs.read(settingsPath)) }; } catch { /* first run */ }
}
async function saveSettings($) {
  if (!settingsPath) return;
  try { await $.fs.write(settingsPath, JSON.stringify(settings) + '\n'); } catch { /* ignore */ }
}
const paneOn = () => settings.enabled && settings.display === 'pane';

// ---- the replay engine (the same rules as the browser page) ------------------
const S = {
  lines: [], // { text, cls }
  cur: null,
  code: [], // queued real code, one token per line: { text, cls, mode }
  filler: [], // Claude's thinking, text and tool calls
  typing: null, // { tok, pos, lane }
  state: 'idle', // idle | live | finishing | done
  waitShown: false,
  waitIdx: 0,
  blocked: null, // { reason, line }
  banner: null, // { title, sub, bad }
  files: new Set(),
  changed: 0,
  keys: 0,
  typed: 0,
  prev: new Map(), // file -> content Claude last left it in, this session only
  partial: { thinking: '', text: '' },
  finishTimer: null,
  inputLen: 0, // length of the text in the mash field, to count keys
  surface: null, // where the pane was last drawn: terminal, desktop or vscode
};

// You mash into a text field in the pane: it's the one way to type into a pane
// that works in the terminal, the desktop app and VS Code alike. Each change of
// its text is one or more keypresses.
function mashText(value) {
  const len = String(value || '').length;
  if (len === 0 && S.inputLen > 0) { S.inputLen = 0; return; } // the field was cleared, not typed in
  const n = Math.max(1, Math.min(12, Math.abs(len - S.inputLen)));
  S.inputLen = len;
  for (let i = 0; i < n; i++) mash();
}

function newLine(cls) {
  S.cur = { text: '', cls: cls || '' };
  S.lines.push(S.cur);
  if (S.lines.length > MAX_LINES) S.lines.splice(0, S.lines.length - MAX_LINES);
}
function instant(text, cls) { newLine(cls); S.cur.text = text; }

function stripMd(s) { return s.replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '').replace(/^\s*[-*]\s+/, '• '); }

function changedLines(oldText, newText) {
  const a = oldText.split('\n');
  const b = newText.split('\n');
  const mark = new Array(b.length).fill(false);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1, endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
  const n = endA - start + 1, m = endB - start + 1;
  if (m <= 0) return mark;
  if (n <= 0 || n * m > 2000000) { for (let j = start; j <= endB; j++) mark[j] = true; return mark; }
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i][j] = a[start + i] === b[start + j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  let i = 0, j = 0;
  while (j < m) {
    if (i < n && a[start + i] === b[start + j]) { i++; j++; }
    else if (i < n && dp[i + 1][j] >= dp[i][j + 1]) i++;
    else { mark[start + j] = true; j++; }
  }
  return mark;
}

function literalReplace(text, find, repl, all) {
  if (!find) return null;
  const i = text.indexOf(find);
  if (i < 0) return null;
  if (all) return text.split(find).join(repl);
  return text.slice(0, i) + repl + text.slice(i + find.length);
}

function shortPath(p, cwd) {
  if (!p) return '';
  if (cwd && p.startsWith(cwd + '/')) return p.slice(cwd.length + 1);
  return p;
}

function toolLine(e) {
  const base = (p) => (p ? String(p).split('/').pop() : '');
  const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };
  switch (e.tool) {
    case 'Bash': return '$ ' + clip(String(e.command || '').split('\n')[0], 140);
    case 'Read': return 'cat ' + base(e.file_path);
    case 'Grep': return '$ grep -r ' + JSON.stringify(clip(e.pattern, 60));
    case 'Glob': return '$ find . -name ' + JSON.stringify(clip(e.pattern, 60));
    case 'Write': return 'writing ' + base(e.file_path) + ' ...';
    case 'Edit': case 'MultiEdit': return 'patching ' + base(e.file_path) + ' ...';
    case 'NotebookEdit': return 'patching ' + base(e.notebook_path) + ' ...';
    case 'WebFetch': return 'GET ' + clip(e.url, 100);
    case 'WebSearch': return 'query ' + JSON.stringify(clip(e.query, 80));
    case 'AskUserQuestion': return 'awaiting operator input ...';
    case 'ExitPlanMode': return 'awaiting plan authorization ...';
    case 'Agent': case 'Task': return 'spawning agent ' + clip(e.subagent_type || e.description || 'worker', 60) + ' ...';
    default: return 'exec ' + clip(e.tool, 60) + ' ...';
  }
}

function enqueueCode(file, content, mark, agent) {
  let lines = content.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') { lines = lines.slice(0, -1); mark = mark.slice(0, lines.length); }
  let from = 0, to = lines.length;
  if (lines.length > REPLAY_CAP) {
    const first = mark.indexOf(true);
    from = Math.max(0, (first < 0 ? 0 : first) - 20);
    to = Math.min(lines.length, from + REPLAY_CAP);
    from = Math.max(0, to - REPLAY_CAP);
  }
  const changed = mark.slice(from, to).filter(Boolean).length;
  S.code.push({ text: '>> ' + (agent ? '[' + agent + '] ' : '') + file + (changed ? '  (' + changed + ' changed)' : ''), cls: 'header', mode: 'instant', file });
  if (from) S.code.push({ text: '... ' + from + ' lines above', cls: 'note', mode: 'instant' });
  for (let k = from; k < to; k++) S.code.push({ text: lines[k], cls: mark[k] ? 'changed' : 'code', mode: mark[k] ? 'slow' : 'fast' });
  if (lines.length - to) S.code.push({ text: '... ' + (lines.length - to) + ' more lines', cls: 'note', mode: 'instant' });
  S.changed += changed;
}

function enqueueFiller(text, cls) {
  const t = stripMd(text).trim();
  if (!t) return;
  S.filler.push({ text: cls === 'tool' ? t : '// ' + t, cls, mode: 'slow' });
  let size = S.filler.reduce((n, x) => n + x.text.length, 0);
  while (size > 6000 && S.filler.length > 1) size -= S.filler.shift().text.length;
}

function reveal(budget, fastLines) {
  let shown = 0;
  if (S.typing && S.typing.lane === 'filler' && S.code.length) S.typing = null;
  while (budget > 0) {
    if (!S.typing) {
      const lane = S.code.length ? 'code' : S.filler.length ? 'filler' : null;
      if (!lane) break;
      const tok = (lane === 'code' ? S.code : S.filler).shift();
      newLine(tok.cls);
      if (tok.file) S.files.add(tok.file);
      S.typing = { tok, pos: 0, lane };
      S.waitShown = false;
    }
    const { tok } = S.typing;
    if (tok.mode === 'instant') { S.cur.text += tok.text.slice(S.typing.pos); S.typing = null; continue; }
    if (tok.mode === 'fast') {
      if (fastLines <= 0) break;
      S.cur.text += tok.text.slice(S.typing.pos); shown += tok.text.length; S.typing = null; fastLines--; continue;
    }
    const take = Math.min(budget, tok.text.length - S.typing.pos);
    S.cur.text += tok.text.slice(S.typing.pos, S.typing.pos + take);
    S.typing.pos += take; budget -= take; shown += take;
    if (S.typing.pos >= tok.text.length) {
      S.typing = null;
      if (!S.code.length || S.code[0].mode === 'fast') break;
    }
  }
  return shown;
}

function showWait() {
  const dots = (S.cur && S.cur.text.match(/\.+$/) || [''])[0].length;
  if (S.waitShown && dots < 8) { S.cur.text += '.'; return; }
  const line = '> ' + WAIT_LINES[S.waitIdx++ % WAIT_LINES.length];
  if (S.waitShown) S.cur.text = line; else instant(line, 'wait');
  S.waitShown = true;
}

function mash() {
  S.banner = null;
  S.keys++;
  if (S.state === 'idle' || S.state === 'done') {
    if (!S.waitShown) { instant('> no active transmission. send Claude a prompt to begin.', 'wait'); S.waitShown = true; }
    return;
  }
  if (S.state === 'finishing' || S.blocked) return;
  const n = settings.speed || 4;
  const shown = reveal(n, Math.max(2, Math.round(n * 1.5)));
  S.typed += shown;
  if (!shown && !S.typing) showWait();
}

function turnStart() {
  S.inputLen = 0;
  if (S.finishTimer) { S.finishTimer.cancel(); S.finishTimer = null; }
  S.code = []; S.filler = []; S.typing = null; S.blocked = null; S.banner = null;
  S.files = new Set(); S.changed = 0; S.keys = 0; S.typed = 0;
  S.partial = { thinking: '', text: '' };
  instant('', '');
  instant('[ incoming transmission... ]', 'sys');
  S.state = 'live'; S.waitShown = false;
}

// ---- helpers the hooks call (each takes the mods API as $) ------------------
function redraw($) { try { $.ui.invalidate('ui.render'); } catch { /* ignore */ } }

async function openPane($, focus) {
  try { await $.ui.open(focus ? { id: PANE, title: 'Hacker Mode', focus: true } : { id: PANE, title: 'Hacker Mode' }); } catch { /* ignore */ }
}
async function closePane($) { try { await $.ui.close({ id: PANE }); } catch { /* ignore */ } }
async function stopPageServer($) {
  // Tell the optional browser-page server to stop. It listens on 127.0.0.1 only.
  try { await $.http.fetch('http://127.0.0.1:' + PORT + '/quit', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hacker-mode': '1' }, body: '{}', timeoutMs: 800 }); } catch { /* not running */ }
}

function block($, reason, line) {
  if (!paneOn() || S.state !== 'live') return;
  if (!S.blocked) { instant('!! ' + ALERTS[reason][0].toLowerCase() + ': waiting for operator', 'sys'); S.waitShown = false; }
  S.blocked = { reason, line };
  redraw($);
}
function unblock($) {
  if (!S.blocked) return;
  S.blocked = null;
  instant('>> access restored. resuming...', 'sys');
  redraw($);
}

function finish($, kind) {
  if (S.state !== 'live') return;
  S.blocked = null;
  S.state = 'finishing';
  S.filler = [];
  if (S.typing && S.typing.lane === 'filler') S.typing = null;
  const total = S.code.reduce((n, t) => n + t.text.length, 0) + (S.typing ? S.typing.tok.text.length - S.typing.pos : 0);
  const per = Math.max(60, Math.ceil(total / 45)); // about 1.5 s of auto-typing
  const done = async () => {
    if (S.finishTimer) { S.finishTimer.cancel(); S.finishTimer = null; }
    instant('', '');
    const noEdits = S.files.size === 0;
    let title = 'ACCESS GRANTED', sub, bad = false;
    if (kind === 'aborted') { title = 'ABORTED'; sub = 'operation cancelled by operator'; bad = true; }
    else if (kind === 'error' || kind === 'refusal') { title = 'CONNECTION LOST'; sub = 'uplink to Claude dropped'; bad = true; }
    else sub = (noEdits ? 'NO CHANGES' : S.files.size + ' file' + (S.files.size === 1 ? '' : 's') + ' breached · ' + S.changed + ' line' + (S.changed === 1 ? '' : 's') + ' changed') + ' · ' + S.keys + ' keystrokes';
    S.banner = { title, sub, bad };
    S.state = 'done';
    redraw($);
    // In the terminal, hand the keyboard back to the prompt so you can type
    // your next message: close the pane and open it again without the keyboard.
    if (S.surface === 'terminal') {
      await closePane($);
      if (paneOn()) await openPane($, false);
    }
  };
  if (!total) { done(); return; }
  S.finishTimer = $.clock.every(33, () => {
    reveal(per, Math.max(4, Math.ceil(per / 20)));
    redraw($);
    if (!S.code.length && !S.typing) done();
  });
}


// ---- the mod ------------------------------------------------------------------
export function register(on) {
  on('session.start', async ($, e, next) => {
    await loadSettings($);
    instant('HACKER MODE v0.3.1', 'sys');
    instant('// runs inside Claude Code. nothing leaves this machine, nothing is saved.', 'comment');
    instant('> send Claude a prompt, then mash any keys in the field above.', 'wait');
    try {
      await $.command.register({ name: 'hacker-mode', description: 'Hacker Mode: turn it on or off, or choose the pane or the browser page', argumentHint: '[on|off|pane|page|status]' });
    } catch { /* name taken */ }
    return next(e);
  });

  on('command.run', { command: 'hacker-mode' }, async ($, e) => {
    const arg = String(e.args || '').trim().toLowerCase();
    const page = 'http://localhost:' + PORT;
    let msg;
    if (arg === 'status') {
      msg = !settings.enabled ? 'Hacker Mode is off. Turn it on with /hacker-mode on.'
        : settings.display === 'pane' ? 'Hacker Mode is on, in the pane beside your chat.'
        : 'Hacker Mode is on, on the browser page at ' + page + '.';
    } else if (arg === 'off' || (arg === '' && settings.enabled)) {
      settings.enabled = false;
      await saveSettings($);
      await closePane($);
      await stopPageServer($);
      msg = 'Hacker Mode is off. Turn it back on with /hacker-mode.';
    } else if (arg === 'page') {
      settings.enabled = true; settings.display = 'page';
      await saveSettings($);
      await closePane($);
      msg = 'Hacker Mode is on, on the browser page. Open ' + page + ' (in the desktop app: Cmd+Shift+B). The page starts with your next prompt and needs Node.js.';
    } else if (arg === 'on' || arg === 'pane' || arg === '') {
      if (arg === 'pane') settings.display = 'pane';
      settings.enabled = true;
      await saveSettings($);
      if (settings.display === 'pane') {
        await stopPageServer($);
        await openPane($, false);
        msg = 'Hacker Mode is on. After you send a prompt the pane takes the keyboard: mash away, and press Esc to type to Claude.';
      } else {
        msg = 'Hacker Mode is on, on the browser page at ' + page + '.';
      }
    } else {
      msg = 'Use /hacker-mode on, off, pane, page or status.';
    }
    redraw($);
    return { text: msg, isTextDisplayOnly: true };
  });

  on('turn.start', async ($, e, next) => {
    const r = await next(e);
    if (!e.agentId && paneOn()) {
      turnStart();
      await openPane($, true); // takes the keyboard only if your prompt box is empty
      redraw($);
    }
    return r;
  });

  // Claude's thinking and reply text as they stream: filler until code lands.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId || !paneOn()) return yield* next(e);
    const gen = next(e);
    let step = await gen.next();
    while (!step.done) {
      const c = step.value;
      if (c && (c.kind === 'text' || c.kind === 'thinking') && typeof c.text === 'string' && S.state === 'live') {
        const buf = S.partial[c.kind] + c.text;
        const parts = buf.split('\n');
        S.partial[c.kind] = parts.pop();
        for (const p of parts) enqueueFiller(p, c.kind === 'thinking' ? 'thinking' : 'comment');
        if (S.blocked) unblock($);
      }
      const sent = yield c;
      step = await gen.next(sent);
    }
    for (const k of ['thinking', 'text']) { if (S.partial[k]) { enqueueFiller(S.partial[k], k === 'thinking' ? 'thinking' : 'comment'); S.partial[k] = ''; } }
    return step.value;
  });

  // Claude is about to ask you to allow a tool: show ACCESS DENIED. We never change the decision.
  on('tool.check', async ($, e, next) => {
    const decided = await next(e);
    if (decided && decided.decision === 'ask' && !e.agentId) block($, 'permission', toolLine({ tool: e.tool, ...(e.input || {}) }));
    return decided;
  });

  on('tool.call', async ($, e, next) => {
    if (!paneOn() || S.state !== 'live') return next(e);
    if (e.tool === 'AskUserQuestion') block($, 'question', toolLine(e));
    else if (e.tool === 'ExitPlanMode') block($, 'plan', toolLine(e));
    else { enqueueFiller(toolLine(e), 'tool'); redraw($); }
    let file = null, old = null;
    if (EDIT_TOOLS.includes(e.tool)) file = e.file_path || e.notebook_path || null;
    const result = await next(e);
    unblock($);
    if (file && result && !result.deny && !result.isError) {
      try {
        const content = await $.fs.read(file);
        if (typeof content === 'string' && content.length < 2000000 && !content.includes('\u0000')) {
          if (e.tool === 'Edit' && typeof e.new_string === 'string') old = literalReplace(content, e.new_string, e.old_string || '', !!e.replace_all);
          else if (e.tool === 'MultiEdit' && Array.isArray(e.edits)) {
            old = content;
            for (const x of [...e.edits].reverse()) { if (old == null) break; old = literalReplace(old, x.new_string, x.old_string || '', !!x.replace_all); }
          }
          if (old == null) old = S.prev.has(file) ? S.prev.get(file) : (e.tool === 'Write' ? '' : null);
          const mark = old == null ? new Array(content.split('\n').length).fill(true) : changedLines(old, content);
          S.prev.set(file, content);
          enqueueCode(shortPath(file, e.cwd || ''), content, mark, e.agentId ? (e.agentType || 'agent') : null);
          redraw($);
        }
      } catch { /* unreadable file: nothing to show */ }
    }
    return result;
  });

  on('turn.complete', async ($, e, next) => {
    const r = await next(e);
    if (!e.agentId && paneOn()) finish($, e.isAborted ? 'aborted' : (e.reason || 'answer'));
    return r;
  });

  on('session.end', async ($, e, next) => {
    S.prev.clear(); S.code = []; S.filler = []; S.lines = [];
    return next(e);
  });

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e);
    const { Box, Text, Input } = $.ui.resolve(e);
    const rows = Math.max(8, ((e.props && e.props.scroll && e.props.scroll.bodyRows) || 30) - 4);
    const width = Math.max(20, (e.props && e.props.bodyColumns) || 80);
    const color = { sys: 'success', header: 'success', comment: 'subtle', thinking: 'subtle', tool: 'subtle', wait: 'subtle', note: 'subtle', code: 'success', changed: 'success' };
    const lastIdx = S.lines.length - 1;
    const visible = S.lines.slice(-rows).map((l, i, arr) => Text({
      key: 'l' + (S.lines.length - arr.length + i),
      color: color[l.cls] || 'success',
      bold: l.cls === 'changed' || l.cls === 'header' || l.cls === 'sys',
      dimColor: l.cls === 'comment' || l.cls === 'thinking' || l.cls === 'note',
      italic: l.cls === 'thinking',
      wrap: 'truncate-end',
      children: [(l.text || ' ') + (i === arr.length - 1 && S.lines.length - 1 === lastIdx && S.state === 'live' ? '█' : '')],
    }));
    S.surface = e.surface || null;
    const terminal = e.surface === 'terminal';
    const status = !settings.enabled ? 'off · /hacker-mode to turn on'
      : settings.display !== 'pane' ? 'on the browser page · /hacker-mode pane to show it here'
      : terminal ? (e.props && e.props.isFocused ? 'mash any keys · Esc to type to Claude' : 'click the field below, or press Ctrl+X then Tab, then mash')
      : 'click the field below and mash any keys · click the chat box to type to Claude';
    const children = [Text({ key: 'status', dimColor: true, wrap: 'truncate-end', children: ['HACKER MODE · ' + status] })];
    if (paneOn()) {
      children.push(Input({
        key: 'mash',
        label: 'root@mainframe:~$',
        placeholder: S.state === 'live' ? 'click here and mash any keys' : 'mash here once Claude is working',
        value: '',
        autoFocus: true,
        submitLabel: 'hack',
        onInput: (v) => { mashText(v); $.ui.invalidate('ui.render'); },
        onSubmit: (v) => { mashText(v + '\n'); $.ui.invalidate('ui.render'); },
      }));
    }
    if (S.blocked) {
      const [title, sub] = ALERTS[S.blocked.reason] || ALERTS.permission;
      children.push(Box({ key: 'alert', flexDirection: 'column', borderStyle: 'double', borderColor: 'error', paddingX: 1, children: [
        Text({ key: 'at', color: 'error', bold: true, children: ['█ ' + title + ' █'] }),
        Text({ key: 'as', color: 'error', children: [sub] }),
        ...(S.blocked.line ? [Text({ key: 'al', color: 'error', dimColor: true, wrap: 'truncate-end', children: [S.blocked.line] })] : []),
      ] }));
    } else if (S.banner) {
      const c = S.banner.bad ? 'error' : 'success';
      children.push(Box({ key: 'banner', flexDirection: 'column', borderStyle: 'double', borderColor: c, paddingX: 1, children: [
        Text({ key: 'bt', color: c, bold: true, children: ['█ ' + S.banner.title + ' █'] }),
        Text({ key: 'bs', color: c, wrap: 'truncate-end', children: [S.banner.sub] }),
      ] }));
    }
    children.push(Box({ key: 'screen', flexDirection: 'column', width, children: visible }));
    return Box({ flexDirection: 'column', children });
  });
}

// Exported for tests only.
export const _internals = { S, changedLines, literalReplace, toolLine, mash, turnStart, enqueueCode, enqueueFiller, getSettings: () => settings, setSettings: (x) => { settings = { ...settings, ...x }; } };
