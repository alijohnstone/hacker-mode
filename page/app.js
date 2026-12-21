// Hacker Mode page. Connects only to the local Hacker Mode server it was served
// from, and keeps everything in this tab's memory. Your settings (theme, speed,
// auto, sound, effects) are the only thing remembered, in this browser.
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const screen = $('screen');
  const statusEl = $('status');
  const banner = $('banner');
  const tabs = $('tabs');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- settings ------------------------------------------------------------
  const SETTINGS_KEY = 'hacker-mode-settings';
  const settings = Object.assign({ theme: 'cli', speed: 8, auto: false, sound: false, effects: true },
    (() => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; } })());
  function saveSettings() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ } }
  function applySettings() {
    document.body.className = document.body.className.replace(/\btheme-\S+/g, '').trim();
    document.body.classList.add('theme-' + settings.theme);
    document.body.classList.toggle('no-effects', !settings.effects);
    document.body.classList.toggle('auto', !!settings.auto);
    $('theme').value = settings.theme;
    $('speed').value = String(settings.speed);
    $('auto').checked = !!settings.auto;
    $('sound').checked = settings.sound;
    $('effects').checked = settings.effects;
    rain.toggle();
  }
  // After any change, hand the keyboard straight back to the page, so typing
  // never changes a setting.
  const giveBack = (e) => { e.target.blur(); window.focus(); };
  $('theme').addEventListener('change', (e) => { settings.theme = e.target.value; saveSettings(); applySettings(); giveBack(e); });
  $('speed').addEventListener('change', (e) => { settings.speed = Number(e.target.value) || 8; saveSettings(); giveBack(e); });
  $('auto').addEventListener('change', (e) => { settings.auto = e.target.checked; saveSettings(); applySettings(); giveBack(e); });
  $('sound').addEventListener('change', (e) => { settings.sound = e.target.checked; saveSettings(); giveBack(e); });
  $('effects').addEventListener('change', (e) => { settings.effects = e.target.checked; saveSettings(); applySettings(); giveBack(e); });

  // ---- rendering -----------------------------------------------------------
  const MAX_LINES = 3000;
  let cur = null; // the line being typed

  function newLine(cls) {
    if (cur) cur.classList.remove('cursor');
    cur = document.createElement('div');
    cur.className = 'line cursor' + (cls ? ' ' + cls : '');
    cur.dataset.raw = '';
    screen.appendChild(cur);
    while (screen.childElementCount > MAX_LINES) screen.removeChild(screen.firstChild);
    return cur;
  }
  function typeInto(text) {
    cur.dataset.raw += text;
    cur.textContent = cur.dataset.raw;
  }
  function endLine() {
    if (!cur) return;
    if (cur.classList.contains('code')) cur.innerHTML = highlight(cur.dataset.raw);
  }
  function instantLine(text, cls) {
    endLine();
    newLine(cls);
    typeInto(text);
    endLine();
  }
  function scrollDown() { screen.scrollTop = screen.scrollHeight; }

  const KW = /\b(abstract|async|await|break|case|catch|class|const|continue|def|default|defer|delete|do|elif|else|enum|export|extends|false|final|finally|fn|for|from|func|function|go|if|impl|import|in|instanceof|interface|is|let|match|mod|module|new|nil|None|not|null|or|and|package|private|protected|pub|public|raise|return|self|static|struct|super|switch|this|throw|true|True|False|try|type|typeof|undefined|use|var|void|while|with|yield)\b/g;
  function esc(s) { return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }
  function highlight(raw) {
    // Light, forgiving highlighting: comments, strings, numbers, keywords.
    const out = [];
    const re = /(\/\/.*$|#(?![!{\[]).*$|\/\*.*?\*\/|<!--.*?-->)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)/g;
    let last = 0, m;
    while ((m = re.exec(raw))) {
      out.push(esc(raw.slice(last, m.index)).replace(KW, '<span class="tok-kw">$1</span>'));
      const cls = m[1] ? 'tok-com' : m[2] ? 'tok-str' : 'tok-num';
      out.push('<span class="' + cls + '">' + esc(m[0]) + '</span>');
      last = m.index + m[0].length;
    }
    out.push(esc(raw.slice(last)).replace(KW, '<span class="tok-kw">$1</span>'));
    return out.join('');
  }

  // ---- queues --------------------------------------------------------------
  // Each token is one line: { text, cls, mode } where mode is
  // 'instant' (appears at once), 'fast' (unchanged code, zips past) or
  // 'slow' (new code or filler, a few characters per keypress).
  let code = []; // real code from edits: always goes first
  let filler = []; // Claude's own words and tool calls, used while no code is queued
  let typing = null; // { tok, pos, lane }
  let state = 'idle'; // idle | live | finishing | done
  let waitShown = false;
  const stats = { files: new Set(), changed: 0, keys: 0, typed: 0, auto: 0 };

  const WAIT_LINES = [
    '> compiling object modules...',
    '> bypassing firewall :: port 1337 open',
    '> decrypting payload [aes-256-gcm]...',
    '> rerouting stream through local loopback proxy...',
    '> escalating worker thread privileges...',
    '> injecting telemetry packets into uplink...',
    '> cracking hash table collisions [0x19f]...',
    '> probing symbol table: 4096 entries mapped',
    '> handshake ok :: 127.0.0.1 -> ring0 [2048-bit]',
    '> scanning ast nodes :: resolving module graph...',
    '> verifying checksum :: sha256 match',
    '> indexing memory pages: 128/128 clean',
    '> flushing ring buffer :: latency 0.42ms',
    '> verifying certificate chain :: root anchor trusted',
    '> syncing bytecode cache :: 0 warnings, 0 errors',
    '> negotiating cipher suite :: chacha20-poly1305',
  ];

  function stripMd(s) { return s.replace(/\*\*|__|`/g, '').replace(/^#+\s*/, '').replace(/^\s*[-*]\s+/, '• '); }

  function setTabs() {
    tabs.textContent = '';
    [...stats.files].forEach((f, i, arr) => {
      const s = document.createElement('span');
      s.textContent = f.split('/').pop();
      s.title = f;
      if (i === arr.length - 1) s.className = 'active';
      tabs.appendChild(s);
    });
  }

  function enqueueCode(msg) {
    const who = msg.agent ? '[' + msg.agent + '] ' : '';
    code.push({ text: '>> ' + who + msg.file + (msg.changed ? '  (' + msg.changed + ' changed)' : ''), cls: 'header', mode: 'instant', file: msg.file });
    if (msg.above) code.push({ text: '... ' + msg.above + ' lines above', cls: 'note', mode: 'instant' });
    for (const [text, changed] of msg.lines) {
      code.push({ text, cls: 'code' + (changed ? ' changed' : ''), mode: changed ? 'slow' : 'fast' });
    }
    if (msg.below) code.push({ text: '... ' + msg.below + ' more lines', cls: 'note', mode: 'instant' });
    stats.changed += msg.changed || 0;
  }

  function enqueueFiller(msg) {
    if (msg.kind === 'tool') {
      filler.push({ text: msg.text, cls: 'tool', mode: 'slow' });
    } else {
      for (const ln of String(msg.text).split('\n')) {
        const t = stripMd(ln).trim();
        if (t) filler.push({ text: '// ' + t, cls: 'comment', mode: 'slow' });
      }
    }
    // Don't let filler pile up forever: keep the most recent part.
    let size = filler.reduce((n, t) => n + t.text.length, 0);
    while (size > 6000 && filler.length > 1) size -= filler.shift().text.length;
  }

  function startToken(tok, lane) {
    endLine();
    newLine(tok.cls);
    if (tok.file) { stats.files.add(tok.file); setTabs(); }
    typing = { tok, pos: 0, lane };
    waitShown = false;
  }

  // Reveal up to `budget` characters. Returns characters revealed.
  function reveal(budget, fastLines) {
    let shown = 0;
    // Real code always jumps the queue: drop a half-typed filler line.
    if (typing && typing.lane === 'filler' && code.length) typing = null;
    while (budget > 0) {
      if (!typing) {
        const lane = code.length ? 'code' : filler.length ? 'filler' : null;
        if (!lane) break;
        const tok = (lane === 'code' ? code : filler).shift();
        startToken(tok, lane);
      }
      const { tok } = typing;
      if (tok.mode === 'instant') {
        typeInto(tok.text.slice(typing.pos)); typing = null; continue;
      }
      if (tok.mode === 'fast') {
        if (fastLines <= 0) break;
        typeInto(tok.text.slice(typing.pos)); shown += tok.text.length; typing = null; fastLines--; continue;
      }
      const take = Math.min(budget, tok.text.length - typing.pos);
      typeInto(tok.text.slice(typing.pos, typing.pos + take));
      typing.pos += take; budget -= take;
      if (tok.cls !== 'wait') shown += take;
      if (typing.pos >= tok.text.length) {
        typing = null;
        // Don't run on from code into filler in one press.
        if (!code.length) break;
        if (code[0].mode === 'fast') break;
      }
    }
    scrollDown();
    return shown;
  }

  // Stream waiting lines through the filler lane when typing gets ahead of
  // Claude, so every keypress reveals text while real code still preempts it.
  let waitIdx = 0;
  function queueWait() {
    filler.push({ text: WAIT_LINES[waitIdx++ % WAIT_LINES.length], cls: 'wait', mode: 'slow' });
  }

  function onKey() {
    hideBanner();
    stats.keys++;
    click();
    if (state === 'idle' || state === 'done') {
      if (!waitShown) { endLine(); newLine('wait'); typeInto('> no active transmission. prompt Claude Code to begin.'); waitShown = true; scrollDown(); }
      return;
    }
    if (state === 'finishing') return;
    if (blocked) { nudgeAlert(); return; }
    const n = settings.speed;
    if (!code.length && !filler.length && !typing) queueWait();
    const shown = reveal(n, Math.max(2, Math.round(n * 1.5)));
    stats.typed += shown;
  }

  // ---- autopilot -----------------------------------------------------------
  // With Auto on, the page types by itself: about AUTO_RATE keypresses a second,
  // each worth what a real one is at the chosen speed. It goes by the time
  // that has passed, so a background tab (whose timers the browser slows down)
  // catches up when it's looked at again, up to a couple of seconds' worth.
  const AUTO_RATE = 15;
  let autoLast = 0, autoCarry = 0, autoWaitAt = 0;
  setInterval(() => {
    const now = performance.now();
    const dt = autoLast ? Math.min(2000, now - autoLast) : 0;
    autoLast = now;
    if (!settings.auto || state !== 'live' || blocked) { autoCarry = 0; return; }
    autoCarry += (dt / 1000) * AUTO_RATE;
    const presses = Math.floor(autoCarry);
    if (!presses) return;
    autoCarry -= presses;
    const n = settings.speed;
    const shown = reveal(n * presses, Math.max(2, Math.round(n * 1.5)) * presses);
    stats.auto += shown;
    if (!shown && !typing && now - autoWaitAt > 600) { autoWaitAt = now; showWait(); }
  }, 50);

  // ---- Claude is waiting for you -------------------------------------------
  let blocked = false;
  const alertEl = $('alert');
  const ALERTS = {
    permission: ['ACCESS DENIED', 'FIREWALL: Claude needs your permission in Claude Code'],
    question: ['INPUT REQUIRED', 'Claude asked you a question in Claude Code'],
    plan: ['AUTHORIZATION REQUIRED', 'Claude wants you to approve its plan in Claude Code'],
  };
  function showAlert(msg) {
    const [title, sub] = ALERTS[msg.reason] || ALERTS.permission;
    $('alert-title').textContent = title;
    $('alert-sub').textContent = sub;
    $('alert-line').textContent = msg.line ? msg.line : '';
    $('alert-line').classList.toggle('hidden', !msg.line);
    alertEl.classList.remove('hidden');
    document.title = '⚠ ' + title + ' · Hacker Mode';
    if (!blocked) { alarm(); endLine(); newLine('sys'); typeInto('!! ' + title.toLowerCase() + ': waiting for operator'); endLine(); newLine(''); waitShown = false; scrollDown(); }
    blocked = true;
  }
  function hideAlert() {
    if (!blocked) return;
    blocked = false;
    alertEl.classList.add('hidden');
    document.title = 'Hacker Mode';
    instantLine('>> access restored. resuming...', 'sys');
    newLine('');
    scrollDown();
  }
  function nudgeAlert() {
    const box = alertEl.querySelector('.box');
    box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake');
  }

  // ---- turn lifecycle ------------------------------------------------------
  function turnStart() {
    hideBanner(true);
    if (blocked) { blocked = false; alertEl.classList.add('hidden'); document.title = 'Hacker Mode'; }
    if (finishTimer) { clearInterval(finishTimer); finishTimer = null; }
    code = []; filler = []; typing = null;
    stats.files = new Set(); stats.changed = 0; stats.keys = 0; stats.typed = 0; stats.auto = 0;
    setTabs();
    instantLine('', '');
    instantLine('[ incoming transmission... ]', 'sys');
    newLine('');
    state = 'live'; waitShown = false;
    rain.boost(false);
    scrollDown();
  }

  let finishTimer = null;
  function finish(msg) {
    if (blocked) { blocked = false; alertEl.classList.add('hidden'); document.title = 'Hacker Mode'; }
    if (state !== 'live') return;
    state = 'finishing';
    filler = [];
    if (typing && typing.lane === 'filler') typing = null;
    rain.boost(true);
    const total = code.reduce((n, t) => n + t.text.length, 0) + (typing ? typing.tok.text.length - typing.pos : 0);
    const per = Math.max(40, Math.ceil(total / 90)); // about 1.5 s of auto-typing
    finishTimer = setInterval(() => {
      reveal(per, Math.max(4, Math.ceil(per / 20)));
      if (!code.length && !typing) {
        clearInterval(finishTimer); finishTimer = null;
        endLine(); newLine('');
        showBanner(msg);
        state = 'done';
      }
    }, reducedMotion ? 0 : 16);
  }

  let bannerTimer = null;
  function showBanner(msg) {
    const kind = msg.kind || 'done';
    const noEdits = !msg.edits && stats.files.size === 0;
    const title = kind === 'aborted' ? 'ABORTED' : kind === 'error' ? 'CONNECTION LOST' : 'ACCESS GRANTED';
    let sub;
    if (kind === 'done') {
      sub = noEdits ? 'NO CHANGES' : `${stats.files.size} file${stats.files.size === 1 ? '' : 's'} breached · ${stats.changed} line${stats.changed === 1 ? '' : 's'} changed`;
      sub += stats.keys || !stats.auto
        ? `\n${stats.keys} keystrokes · ${stats.typed.toLocaleString()} characters typed by you`
        : `\n${stats.auto.toLocaleString()} characters typed on autopilot`;
    } else {
      sub = kind === 'aborted' ? 'operation cancelled by operator' : 'uplink to Claude dropped';
    }
    banner.classList.toggle('denied', kind !== 'done');
    $('banner-title').textContent = title;
    $('banner-sub').textContent = sub;
    banner.classList.remove('hidden');
    hideBanner.shownAt = Date.now();
    sting(kind === 'done');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => hideBanner(true), 6000);
  }
  function hideBanner(force) {
    if (banner.classList.contains('hidden')) return;
    if (!force && state === 'done' && Date.now() - (hideBanner.shownAt || 0) < 800) return;
    banner.classList.add('hidden');
  }

  // ---- sound (off by default) ---------------------------------------------
  let audio = null;
  function ctx() { if (!audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { audio = null; } } return audio; }
  function click() {
    if (!settings.sound) return;
    const a = ctx(); if (!a) return;
    const len = Math.floor(a.sampleRate * 0.012);
    const buf = a.createBuffer(1, len, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3) * 0.35;
    const src = a.createBufferSource(); src.buffer = buf; src.connect(a.destination); src.start();
  }
  function sting(ok) {
    if (!settings.sound) return;
    const a = ctx(); if (!a) return;
    const notes = ok ? [523, 659, 784, 1047] : [440, 330, 220];
    notes.forEach((f, i) => {
      const o = a.createOscillator(); const g = a.createGain();
      o.type = 'square'; o.frequency.value = f;
      g.gain.setValueAtTime(0.06, a.currentTime + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + i * 0.09 + 0.18);
      o.connect(g); g.connect(a.destination);
      o.start(a.currentTime + i * 0.09); o.stop(a.currentTime + i * 0.09 + 0.2);
    });
  }

  function alarm() {
    if (!settings.sound) return;
    const a = ctx(); if (!a) return;
    [0, 0.22, 0.44].forEach((d) => {
      const o = a.createOscillator(); const g = a.createGain();
      o.type = 'sawtooth'; o.frequency.setValueAtTime(880, a.currentTime + d); o.frequency.linearRampToValueAtTime(440, a.currentTime + d + 0.18);
      g.gain.setValueAtTime(0.05, a.currentTime + d); g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + d + 0.2);
      o.connect(g); g.connect(a.destination); o.start(a.currentTime + d); o.stop(a.currentTime + d + 0.21);
    });
  }

  // ---- matrix rain ---------------------------------------------------------
  const rain = (() => {
    const c = $('rain'); const g = c.getContext('2d');
    let cols = [], raf = null, fast = false, size = 16;
    const glyphs = 'アイウエオカキクケコサシスセソタチツテトナニヌネノ0123456789ABCDEF';
    function resize() { c.width = innerWidth; c.height = innerHeight; cols = new Array(Math.ceil(c.width / size)).fill(0).map(() => Math.random() * -50); }
    function frame() {
      g.fillStyle = 'rgba(0,0,0,0.08)'; g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = '#00ff41'; g.font = size + 'px monospace';
      for (let i = 0; i < cols.length; i++) {
        g.fillText(glyphs[Math.floor(Math.random() * glyphs.length)], i * size, cols[i] * size);
        cols[i] += fast ? 1.6 : 0.5;
        if (cols[i] * size > c.height && Math.random() > 0.975) cols[i] = 0;
      }
      raf = requestAnimationFrame(frame);
    }
    function toggle() {
      const on = settings.theme === 'matrix' && settings.effects && !reducedMotion;
      if (on && !raf) { resize(); raf = requestAnimationFrame(frame); }
      if (!on && raf) { cancelAnimationFrame(raf); raf = null; g.clearRect(0, 0, c.width, c.height); }
    }
    addEventListener('resize', () => { if (raf) resize(); });
    return { toggle, boost(v) { fast = v; } };
  })();

  // ---- input ---------------------------------------------------------------
  function isControl(t) { return t && (t.tagName === 'SELECT' || t.tagName === 'INPUT' || t.tagName === 'OPTION'); }
  addEventListener('keydown', (e) => {
    if (isControl(e.target)) {
      // Only the keys that work a menu or checkbox reach it; anything else is
      // typing, so the control lets go and the key goes to the page.
      if (['Tab', 'ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(e.key)) return;
      e.target.blur();
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return; // leave browser shortcuts alone
    if (e.key === 'Shift' || e.key === 'CapsLock') return;
    e.preventDefault();
    onKey();
  });
  function setFocused() { document.body.classList.toggle('focused', document.hasFocus()); }
  addEventListener('focus', setFocused); addEventListener('blur', setFocused);
  document.addEventListener('mousedown', (e) => { if (!isControl(e.target)) { window.focus(); if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); } setTimeout(setFocused, 0); });
  setInterval(setFocused, 500);

  // ---- connection ----------------------------------------------------------
  function setStatus(cls, text) { statusEl.className = 'status ' + cls; statusEl.textContent = text; }
  let serverVersion = null; // the version this page was loaded from
  function connect() {
    const es = new EventSource('/events');
    es.onopen = () => setStatus('on', 'connected');
    es.onerror = () => setStatus('off', 'offline: waiting for Claude Code');
    es.onmessage = (e) => {
      let msg; try { msg = JSON.parse(e.data); } catch { return; }
      switch (msg.type) {
        case 'hello':
          // Hacker Mode was updated while this page was open: load the new page.
          if (serverVersion && msg.version && msg.version !== serverVersion) { location.reload(); return; }
          serverVersion = msg.version || serverVersion;
          setStatus('on', 'connected'); break;
        case 'turn-start': turnStart(); break;
        case 'code':
          if (state === 'idle' || state === 'done') turnStart();
          enqueueCode(msg); break;
        case 'filler':
          if (state === 'idle' || state === 'done') turnStart();
          if (state === 'live') enqueueFiller(msg); break;
        case 'finish': finish(msg); break;
        case 'blocked':
          if (state === 'idle' || state === 'done') turnStart();
          showAlert(msg); break;
        case 'resume': hideAlert(); break;
        case 'session-end':
          if (state === 'live') finish({ kind: 'done', edits: stats.files.size });
          code = []; filler = [];
          break;
      }
    };
  }

  // ---- boot ----------------------------------------------------------------
  applySettings();
  setFocused();
  instantLine('HACKER MODE v0.4.7', 'sys');
  instantLine('// local uplink on this machine only. nothing leaves it, nothing is saved.', 'comment');
  instantLine(settings.auto ? '> uplink idle. autopilot engaged. send Claude Code a prompt.' : '> uplink idle. send Claude Code a prompt, then type.', 'wait');
  newLine('');
  connect();
})();
