#!/usr/bin/env node
// Hacker Mode hook: reads one Claude Code hook event from stdin, trims it to
// what the page needs, and posts it to the local Hacker Mode server on
// 127.0.0.1. It never blocks Claude, never changes anything, and always exits 0.
// It talks only to 127.0.0.1 and writes nothing to disk.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { VERSION, isOlder } = require('./version');

const PORT = Number(process.env.HACKER_MODE_PORT) || 4747;
const HOST = '127.0.0.1';
const MAX_FILE_BYTES = 2 * 1024 * 1024; // skip replaying files bigger than 2 MB
const MAX_TEXT = 2000; // cap on filler snippets

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { data += c; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

function clip(s, n = MAX_TEXT) {
  if (typeof s !== 'string') return '';
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function readFileSafe(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
    const txt = fs.readFileSync(p, 'utf8');
    if (txt.includes('\u0000')) return null; // binary
    return txt;
  } catch {
    return null;
  }
}

// Replace the first (or every) occurrence of `find` with `repl`, literally.
function literalReplace(text, find, repl, all) {
  if (!find) return null;
  const i = text.indexOf(find);
  if (i < 0) return null;
  if (all) return text.split(find).join(repl);
  return text.slice(0, i) + repl + text.slice(i + find.length);
}

function displayPath(file, cwd) {
  if (!file) return '';
  if (cwd && file.startsWith(cwd + path.sep)) return file.slice(cwd.length + 1);
  const home = process.env.HOME;
  if (home && file.startsWith(home + path.sep)) return '~/' + file.slice(home.length + 1);
  return file;
}

// Short "terminal" line for a tool call, used as filler before code arrives.
function toolLine(name, input) {
  const i = input || {};
  const short = (p) => (p ? path.basename(String(p)) : '');
  switch (name) {
    case 'Bash': return '$ ' + clip(String(i.command || '').split('\n')[0], 160);
    case 'Read': return 'cat ' + short(i.file_path);
    case 'Grep': return '$ grep -r ' + JSON.stringify(clip(String(i.pattern || ''), 60)) + (i.path ? ' ' + short(i.path) : '');
    case 'Glob': return '$ find . -name ' + JSON.stringify(clip(String(i.pattern || ''), 60));
    case 'Write': return 'writing ' + short(i.file_path) + ' ...';
    case 'Edit':
    case 'MultiEdit': return 'patching ' + short(i.file_path) + ' ...';
    case 'NotebookEdit': return 'patching ' + short(i.notebook_path) + ' ...';
    case 'WebFetch': return 'GET ' + clip(String(i.url || ''), 100);
    case 'WebSearch': return 'query ' + JSON.stringify(clip(String(i.query || ''), 80));
    case 'AskUserQuestion': return 'awaiting operator input ...';
    case 'ExitPlanMode': return 'awaiting plan authorization ...';
    case 'Agent':
    case 'Task': return 'spawning agent ' + clip(String(i.subagent_type || i.description || 'worker'), 60) + ' ...';
    default: return 'exec ' + clip(String(name || 'tool'), 60) + ' ...';
  }
}

function buildPayload(ev) {
  const base = {
    event: ev.hook_event_name,
    session: ev.session_id || 'unknown',
    agent: ev.agent_type || (ev.agent_id ? 'agent' : null),
    t: Date.now(),
  };
  switch (ev.hook_event_name) {
    case 'SessionStart':
      return { ...base, source: ev.source || null };
    case 'UserPromptSubmit':
      return base; // the prompt itself is not sent
    case 'MessageDisplay':
      return { ...base, message: ev.message_id || null, index: ev.index || 0, final: !!ev.final, text: clip(ev.delta || '', 8000) };
    case 'PreToolUse': {
      const line = toolLine(ev.tool_name, ev.tool_input);
      // These tools stop and wait for you in Claude Code.
      if (ev.tool_name === 'AskUserQuestion') return { ...base, block: 'question', line };
      if (ev.tool_name === 'ExitPlanMode') return { ...base, block: 'plan', line };
      return { ...base, line };
    }
    case 'PermissionRequest':
      // Claude is about to ask you to allow a tool. We only report it; we never answer it.
      return { ...base, block: 'permission', line: toolLine(ev.tool_name, ev.tool_input) };
    case 'Notification': {
      const t = ev.notification_type;
      if (t === 'permission_prompt') return { ...base, block: 'permission', line: '' };
      if (t === 'elicitation_dialog' || t === 'elicitation_url_dialog') return { ...base, block: 'question', line: '' };
      return null;
    }
    case 'PostToolUseFailure':
      return { ...base, resume: true };
    case 'PostToolUse': {
      const input = ev.tool_input || {};
      const resp = ev.tool_response;
      const EDIT_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
      // Any finished tool means Claude is moving again (for example after you allowed it).
      if (!EDIT_TOOLS.includes(ev.tool_name) || typeof resp === 'string') return { ...base, resume: true };
      const file = input.file_path || input.notebook_path;
      if (!file) return { ...base, resume: true };
      const content = readFileSafe(file);
      if (content == null) return { ...base, resume: true };
      let old = null;
      if (resp && typeof resp.originalFile === 'string') old = resp.originalFile;
      else if (ev.tool_name === 'Edit' && typeof input.new_string === 'string') {
        old = literalReplace(content, input.new_string, input.old_string || '', !!input.replace_all);
      } else if (ev.tool_name === 'MultiEdit' && Array.isArray(input.edits)) {
        old = content;
        for (const e of [...input.edits].reverse()) {
          if (old == null) break;
          old = literalReplace(old, e.new_string, e.old_string || '', !!e.replace_all);
        }
      } else if (ev.tool_name === 'Write' && resp && resp.type === 'create') {
        old = '';
      }
      return { ...base, file: displayPath(file, ev.cwd), key: file, content, old };
    }
    case 'Stop':
      return { ...base, kind: 'done' };
    case 'StopFailure':
      return { ...base, kind: 'error' };
    case 'Interrupt':
      return { ...base, kind: 'aborted' };
    case 'SessionEnd':
      return base;
    default:
      return null;
  }
}

// One request to the local server. Resolves { status, text }, or { failed } with
// 'down' when nothing is listening on the port.
function request(method, urlPath, body, timeoutMs) {
  return new Promise((resolve) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({
      host: HOST, port: PORT, path: urlPath, method,
      headers: data ? { 'content-type': 'application/json', 'content-length': data.length, 'x-hacker-mode': '1' } : {},
      timeout: timeoutMs,
      agent: false, // a fresh connection each time, so a stopped server is seen as down
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (text.length < 10000) text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
      res.on('error', () => resolve({ failed: 'error' }));
    });
    req.on('timeout', () => { resolve({ failed: 'timeout' }); req.destroy(); });
    req.on('error', (e) => resolve({ failed: e && e.code === 'ECONNREFUSED' ? 'down' : 'error' }));
    req.end(data || undefined);
  });
}

async function post(body, timeoutMs) {
  const r = await request('POST', '/event', body, timeoutMs);
  return r.failed || (r.status === 204 ? 'ok' : 'other');
}

function startServer() {
  try {
    const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, HACKER_MODE_PORT: String(PORT) },
    });
    child.unref();
  } catch { /* ignore */ }
}

function pageModeOn() {
  // /hacker-mode off saves {"enabled":false} in the plugin's data folder.
  const dir = process.env.CLAUDE_PLUGIN_DATA;
  if (!dir) return true;
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).enabled !== false;
  } catch {
    return true; // no setting yet: on
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// After an update, a server from the old version can still be running and would
// keep serving the old page. Ask it to stop; send() then starts this version's.
// Anything else on the port, or a server as new as this one, is left alone.
async function stopOlderServer() {
  const r = await request('GET', '/health', null, 500);
  let health;
  try { health = JSON.parse(r.text); } catch { return; }
  if (!health || health.app !== 'hacker-mode' || !isOlder(health.version, VERSION)) return;
  // Hooks run in parallel, so another one may have replaced it by now. Servers
  // from 0.3.3 on check olderThan and stay up if they aren't older.
  const quit = await request('POST', '/quit', { olderThan: VERSION }, 500);
  if (quit.status !== 204) return;
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline) {
    await sleep(60);
    const now = await request('GET', '/health', null, 300);
    if (now.failed === 'down') return;
    try { if (!isOlder(JSON.parse(now.text).version, VERSION)) return; } catch { /* still stopping */ }
  }
}

async function send(body, { allowStart, budgetMs }) {
  const deadline = Date.now() + budgetMs;
  let r = await post(body, Math.min(800, budgetMs));
  if (r !== 'down' || !allowStart) return r;
  startServer();
  while (Date.now() < deadline) {
    await sleep(120);
    r = await post(body, 500);
    if (r !== 'down') return r;
  }
  return r;
}

(async () => {
  try {
    // /hacker-mode in Claude Code can turn Hacker Mode off.
    if (!pageModeOn()) return;
    const raw = await readStdin();
    const ev = JSON.parse(raw || '{}');
    const body = buildPayload(ev);
    if (!body) return;
    const name = ev.hook_event_name;
    // Session end and interrupts have short time budgets and never start the server.
    const quick = name === 'SessionEnd' || name === 'Interrupt';
    if (name === 'SessionStart' || name === 'UserPromptSubmit') await stopOlderServer();
    // The "Open Hacker Mode" link at session start comes from hooks/mod.js.
    await send(body, { allowStart: !quick, budgetMs: quick ? 700 : 2500 });
  } catch {
    // Stay silent: Hacker Mode must never get in Claude's way.
  }
})().finally(() => { process.exitCode = 0; });
