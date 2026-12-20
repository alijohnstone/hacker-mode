// Runs the real hook and page server on a spare port. Run: node --test test/*.test.js
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { VERSION, isOlder } = require('../scripts/version');

const HOOK = path.join(__dirname, '..', 'scripts', 'hook.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

function runHook(port, event) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, HACKER_MODE_PORT: String(port) };
    delete env.CLAUDE_PLUGIN_DATA; // don't read this machine's on/off setting
    const child = spawn(process.execPath, [HOOK], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, out }));
    child.stdin.end(JSON.stringify({ session_id: 'test', ...event }));
  });
}
const prompt = (port) => runHook(port, { hook_event_name: 'UserPromptSubmit' });

async function health(port) {
  try { return await (await fetch(`http://127.0.0.1:${port}/health`)).json(); } catch { return null; }
}
function quit(port, body = {}) {
  return fetch(`http://127.0.0.1:${port}/quit`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hacker-mode': '1' }, body: JSON.stringify(body),
  });
}

// Stands in for a server that's already running, with the given /health answer.
// Like a server before 0.3.3, it stops on any /quit.
async function fakeServer(t, port, healthBody) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.method + ' ' + req.url);
    req.resume();
    if (req.url === '/health') return res.end(JSON.stringify(healthBody));
    res.writeHead(204).end();
    if (req.url === '/quit') { server.close(); server.closeIdleConnections(); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  t.after(() => { server.close(); server.closeAllConnections(); });
  return seen;
}

async function setup(t) {
  const port = await freePort();
  t.after(() => quit(port).catch(() => { /* nothing running */ }));
  return port;
}

test('versions compare as numbers', () => {
  assert.equal(isOlder('0.3.2', '0.3.3'), true);
  assert.equal(isOlder('0.3.9', '0.3.10'), true);
  assert.equal(isOlder('0.3.3', '0.3.3'), false);
  assert.equal(isOlder('1.0.0', '0.9.9'), false);
  assert.equal(isOlder(undefined, '0.3.3'), true); // before 0.3.3, /health had no version
});

test('the page and README show the plugin version', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.ok(read('page/app.js').includes(`HACKER MODE v${VERSION}'`));
  assert.ok(read('README.md').includes(`Version ${VERSION},`));
});

test('a prompt starts the server when none is running', async (t) => {
  const port = await setup(t);
  assert.equal((await prompt(port)).code, 0);
  assert.equal((await health(port))?.version, VERSION);
});

test('session start prints nothing (the link row replaces the old message)', async (t) => {
  const port = await setup(t);
  const r = await runHook(port, { hook_event_name: 'SessionStart', source: 'startup' });
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
});

for (const [name, version] of [['with no version (0.3.2 and earlier)', undefined], ['with an older version', '0.0.1']]) {
  test(`a server ${name} is replaced`, async (t) => {
    const port = await setup(t);
    const seen = await fakeServer(t, port, { app: 'hacker-mode', version, clients: 3 });
    await prompt(port);
    assert.ok(seen.includes('POST /quit'));
    assert.equal((await health(port))?.version, VERSION);
  });
}

for (const [name, body] of [
  ['the same version', { app: 'hacker-mode', version: VERSION }],
  ['a newer version', { app: 'hacker-mode', version: '999.0.0' }],
  ['another app', { app: 'something-else' }],
]) {
  test(`${name} is left running`, async (t) => {
    const port = await setup(t);
    const seen = await fakeServer(t, port, body);
    await prompt(port);
    assert.ok(!seen.includes('POST /quit'));
    assert.deepEqual(await health(port), JSON.parse(JSON.stringify(body)));
  });
}

test('hooks running at the same time end up with one current server', async (t) => {
  const port = await setup(t);
  await fakeServer(t, port, { app: 'hacker-mode' });
  await Promise.all(Array.from({ length: 5 }, () => prompt(port)));
  assert.equal((await health(port))?.version, VERSION);
});

test('/quit with olderThan stops only an older server', async (t) => {
  const port = await setup(t);
  await prompt(port);
  assert.equal((await quit(port, { olderThan: VERSION })).status, 409);
  assert.equal((await health(port))?.version, VERSION);
  assert.equal((await quit(port, { olderThan: '999.0.0' })).status, 204);
});
