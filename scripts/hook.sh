#!/bin/sh
# Runs the browser-page hook only when /hacker-mode page is on and Node.js is
# installed. Otherwise it does nothing, quietly, so the pane inside Claude Code
# needs no Node.js and Claude never sees a failed hook.
S="${CLAUDE_PLUGIN_DATA:-}/settings.json"
grep -qs '"display":"page"' "$S" || exit 0
grep -qs '"enabled":true' "$S" || exit 0
command -v node >/dev/null 2>&1 || exit 0
exec node "$(dirname "$0")/hook.js"
