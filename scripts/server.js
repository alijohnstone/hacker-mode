#!/usr/bin/env node
// Hacker Mode local server. Listens on 127.0.0.1 only, serves the page, takes
// events from the plugin's hooks and pushes them to the page with Server-Sent
// Events. Everything is held in memory and dropped when a session ends.
// It makes no outbound network requests and writes nothing to disk.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { VERSION, isOlder } = require('./version');

const PORT = Number(process.env.HACKER_MODE_PORT) || 4747;
const HOST = '127.0.0.1';
const PAGE_DIR = path.join(__dirname, '..', 'page');
const MAX_BODY = 6 * 1024 * 1024;
const REPLAY_CAP = 400; // lines per replay
const IDLE_EXIT_MS = 30 * 60 * 1000; // quit after 30 min with no page and no events
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

const SECURITY_HEADERS = {
  // The page may only talk to this server: no outside scripts, fonts, images or requests.
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

// ---- in-memory state -------------------------------------------------------
const clients = new Set(); // open page connections
const sessions = new Map(); // session id -> { files: Map(path -> content), seen, turnEdits }
let activeSession = null;
let lastActivity = Date.now();
const pendingMessages = new Map(); // message id -> { next, parts: Map(index -> payload) }
const RESUME_EVENTS = new Set(['PostToolUse', 'PostToolUseFailure', 'MessageDisplay', 'PreToolUse', 'Stop', 'StopFailure', 'Interrupt']);

function sessionState(id) {
  let s = sessions.get(id);
  if (!s) { s = { files: new Map(), seen: Date.now(), turnEdits: 0 }; sessions.set(id, s); }
  s.seen = Date.now();
  return s;
}

function broadcast(msg) {
  const line = `data: ${JSON.stringify(msg)}\n\n`;
  for (const res of clients) { try { res.write(line); } catch { /* ignore */ } }
}

// ---- line diff --------------------------------------------------------------
// Returns a boolean per new line: true if that line is new or changed.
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
  if (n <= 0 || n * m > 4_000_000) { for (let j = start; j <= endB; j++) mark[j] = true; return mark; }
  // LCS on the middle part.
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[start + i] === b[start + j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  let i = 0, j = 0;
  while (j < m) {
    if (i < n && a[start + i] === b[start + j]) { i++; j++; }
    else if (i < n && dp[i + 1][j] >= dp[i][j + 1]) { i++; }
    else { mark[start + j] = true; j++; }
  }
  return mark;
}

// Build the replay for one edit: the whole file (or a window round the change
// when it's long), with changed lines marked.
function buildReplay(file, content, mark, agent) {
  const lines = content.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') { lines.pop(); mark = mark.slice(0, lines.length); }
  let from = 0, to = lines.length;
  if (lines.length > REPLAY_CAP) {
    const first = mark.indexOf(true);
    from = Math.max(0, (first < 0 ? 0 : first) - 20);
    to = Math.min(lines.length, from + REPLAY_CAP);
    from = Math.max(0, to - REPLAY_CAP);
  }
  return {
    type: 'code', file, agent: agent || null,
    above: from, below: lines.length - to,
    changed: mark.slice(from, to).filter(Boolean).length,
    lines: lines.slice(from, to).map((text, k) => [text, mark[from + k] ? 1 : 0]),
  };
}

// ---- event handling ---------------------------------------------------------
function flushMessage(id) {
  const p = pendingMessages.get(id);
  if (!p) return;
  while (p.parts.has(p.next)) {
    const part = p.parts.get(p.next);
    p.parts.delete(p.next);
    p.next++;
    if (part.text) broadcast({ type: 'filler', kind: 'text', text: part.text, agent: part.agent });
    if (part.final) { pendingMessages.delete(id); return; }
  }
}

function handleEvent(ev) {
  lastActivity = Date.now();
  const sid = String(ev.session || 'unknown');
  switch (ev.event) {
    case 'SessionStart':
      sessionState(sid);
      return;
    case 'UserPromptSubmit': {
      const s = sessionState(sid);
      s.turnEdits = 0;
      s.blocked = null;
      activeSession = sid; // follow the session you're typing in
      broadcast({ type: 'turn-start' });
      return;
    }
    case 'SessionEnd': {
      sessions.delete(sid); // drop everything held for this session
      if (activeSession === sid) { activeSession = null; broadcast({ type: 'session-end' }); }
      return;
    }
  }
  if (activeSession === null) activeSession = sid;
  if (sid !== activeSession) { sessionState(sid); return; } // v1 follows one session
  const s = sessionState(sid);
  const t = Number(ev.t) || Date.now();

  // Claude stopped to wait for you (a permission prompt, a question, a plan to approve).
  if (ev.block) {
    const line = String(ev.line || '') || (s.blocked && s.blocked.line) || '';
    s.blocked = { t, line, reason: String(ev.block) };
    broadcast({ type: 'blocked', reason: s.blocked.reason, line });
    return;
  }
  // Anything Claude does after the wait began means you answered and it's moving again.
  // Events that started before the wait (hooks run in parallel) don't count.
  if (s.blocked && t > s.blocked.t && RESUME_EVENTS.has(ev.event) && !(ev.event === 'PreToolUse' && ev.line === s.blocked.line)) {
    s.blocked = null;
    broadcast({ type: 'resume' });
  }
  if (ev.resume) return;

  switch (ev.event) {
    case 'MessageDisplay': {
      const id = String(ev.message || 'm');
      let p = pendingMessages.get(id);
      if (!p) { p = { next: 0, parts: new Map(), born: Date.now() }; pendingMessages.set(id, p); }
      p.parts.set(Number(ev.index) || 0, { text: String(ev.text || ''), final: !!ev.final, agent: ev.agent });
      flushMessage(id);
      return;
    }
    case 'PreToolUse':
      if (ev.line) broadcast({ type: 'filler', kind: 'tool', text: String(ev.line), agent: ev.agent });
      return;
    case 'PostToolUse': {
      if (typeof ev.content !== 'string' || !ev.key) return;
      const prev = typeof ev.old === 'string' ? ev.old : s.files.get(ev.key);
      const mark = prev == null ? new Array(ev.content.split('\n').length).fill(true) : changedLines(prev, ev.content);
      s.files.set(ev.key, ev.content);
      s.turnEdits++;
      broadcast(buildReplay(String(ev.file || ev.key), ev.content, mark, ev.agent));
      return;
    }
    case 'Stop':
    case 'StopFailure':
    case 'Interrupt': {
      // Give late async events a moment to land before the finish.
      setTimeout(() => {
        for (const p of pendingMessages.values()) {
          [...p.parts.keys()].sort((x, y) => x - y).forEach((k) => {
            const part = p.parts.get(k);
            if (part.text) broadcast({ type: 'filler', kind: 'text', text: part.text, agent: part.agent });
          });
        }
        pendingMessages.clear();
        broadcast({ type: 'finish', kind: ev.kind || 'done', edits: s.turnEdits });
      }, 400);
      return;
    }
  }
}

// ---- http -------------------------------------------------------------------
function send(res, code, body, headers = {}) {
  res.writeHead(code, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

const server = http.createServer((req, res) => {
  // Only answer requests addressed to this machine by name or loopback address.
  // This blocks DNS-rebinding tricks from web pages.
  if (!ALLOWED_HOSTS.has(String(req.headers.host || '').toLowerCase())) return send(res, 421, 'wrong host');
  const origin = req.headers.origin;
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'POST' && (url.pathname === '/event' || url.pathname === '/quit')) {
    // Hook scripts send no Origin and a custom header. A web page can't send
    // that header cross-origin without a preflight, which we never approve.
    if (origin || req.headers['x-hacker-mode'] !== '1' || !String(req.headers['content-type'] || '').startsWith('application/json')) {
      return send(res, 403, 'forbidden');
    }
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore bad input */ }
      if (url.pathname === '/quit') {
        // A newer plugin version asks only servers older than itself to stop.
        if (body && body.olderThan && !isOlder(VERSION, body.olderThan)) return send(res, 409, 'not older');
        send(res, 204, '');
        setTimeout(() => process.exit(0), 50);
        return;
      }
      try { if (body) handleEvent(body); } catch { /* ignore bad input */ }
      send(res, 204, '');
    });
    return;
  }

  if (req.method !== 'GET') return send(res, 405, 'method not allowed');
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, 'forbidden');

  if (url.pathname === '/health') {
    return send(res, 200, JSON.stringify({ app: 'hacker-mode', version: VERSION, clients: clients.size }), { 'content-type': 'application/json' });
  }

  if (url.pathname === '/events') {
    res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'text/event-stream', connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    res.write(`data: ${JSON.stringify({ type: 'hello', version: VERSION, active: !!activeSession })}\n\n`);
    clients.add(res);
    lastActivity = Date.now();
    req.on('close', () => { clients.delete(res); lastActivity = Date.now(); });
    return;
  }

  const entry = STATIC[url.pathname];
  if (!entry) return send(res, 404, 'not found');
  fs.readFile(path.join(PAGE_DIR, entry[0]), (err, data) => {
    if (err) return send(res, 500, 'missing page file');
    send(res, 200, data, { 'content-type': entry[1] });
  });
});

server.on('error', (e) => {
  // Another Hacker Mode server (or something else) already has the port.
  process.exit(e && e.code === 'EADDRINUSE' ? 0 : 1);
});

server.listen(PORT, HOST);

// Keep-alive pings for the page, and housekeeping.
setInterval(() => {
  for (const res of clients) { try { res.write(': ping\n\n'); } catch { /* ignore */ } }
  const now = Date.now();
  for (const [id, s] of sessions) if (now - s.seen > SESSION_TTL_MS) sessions.delete(id);
  for (const [id, p] of pendingMessages) if (now - p.born > 10 * 60 * 1000) pendingMessages.delete(id);
  if (clients.size === 0 && now - lastActivity > IDLE_EXIT_MS) process.exit(0);
}, 15000).unref();
