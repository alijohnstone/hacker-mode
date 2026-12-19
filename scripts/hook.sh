#!/bin/sh
# Runs the Hacker Mode hook unless /hacker-mode has turned it off, and only
# when Node.js is installed. Otherwise it does nothing, quietly, so Claude never
# sees a failed hook.
S="${CLAUDE_PLUGIN_DATA:-}/settings.json"
if grep -qs '"enabled":false' "$S"; then exit 0; fi
command -v node >/dev/null 2>&1 || exit 0
exec node "$(dirname "$0")/hook.js"
