// This copy of Hacker Mode's version, and how to tell an older one. Shared by
// the hook and the page server.
'use strict';

const fs = require('fs');
const path = require('path');

function readVersion() {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version || '0.0.0');
  } catch {
    return '0.0.0'; // unknown: never counts as newer, so it never replaces another server
  }
}

// True if version a is older than version b, comparing "major.minor.patch" as numbers.
function isOlder(a, b) {
  const parts = (v) => String(v || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  }
  return false;
}

module.exports = { VERSION: readVersion(), isOlder };
