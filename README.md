# Hacker Mode for Claude Code

Hack in to the mainframe while Claude works. 

Version 0.4.7, a test build.

## Install

One command in your terminal, with Claude Code installed:

```bash
claude plugin install hacker-mode --marketplace alijohnstone/hacker-mode
```

Or inside a Claude Code session, in two steps:

```
/plugin marketplace add alijohnstone/hacker-mode
/plugin install hacker-mode@hacker-mode
```

It works on macOS and Linux, not on Windows. It needs Node.js 18 or later (`node --version`; `brew install node` if it's missing).

Then start a new Claude Code session. Hacker Mode is on from the start.

- **In the Claude desktop app**, the page opens by itself in a Browser pane tab when a session starts. Claude Code doesn't let a plugin make the pane itself appear, so if it's hidden, a message says so: press Cmd+Shift+B to show it. A row above the prompt says **Hacker Mode is on**, with an **Open beside chat** button that brings the Hacker Mode tab to the front (or opens one), and a **Hide** button.
- **In a terminal**, the row has an **Open Hacker Mode** link to http://localhost:1337 instead. Any browser window works, for example on a second screen.

The row stays until you press Hide.

## Turn it on or off: /hacker-mode

Type these at the Claude Code prompt. They run instantly and don't use a turn.

- `/hacker-mode`: switch it on or off
- `/hacker-mode on` or `/hacker-mode off`: switch it on or off directly
- `/hacker-mode status`: say whether it's on, and show the Open Hacker Mode link again if you hid it

Your choice is remembered between sessions: once it's off, new sessions start with it off and show no link. Uninstalling the plugin switches it off completely and deletes that saved choice. You can also switch the whole plugin off in `/plugin`, under Installed.

## Use it

Send Claude a prompt, click the Hacker Mode page, and type. Any keys will do.

Or switch on **Auto** in the menu at the top of the page: the page types by itself while Claude works, so you can stay in the chat and watch the code come out as Claude writes it. Your keys still add to it. Auto is remembered in that browser.

- Before any edit lands, the page types Claude's reply as code comments, and tool calls as terminal lines.
- When Claude edits a file, the page replays the whole updated file: unchanged lines zip past, new and changed lines come out a few characters per keypress.
- When Claude stops to wait for you (a permission prompt, a question, or a plan to approve), the page stops and shows ACCESS DENIED, INPUT REQUIRED or AUTHORIZATION REQUIRED. Answer Claude in Claude Code and the screen clears by itself once Claude moves on: when the step you allowed finishes, so after a long command it stays up until the command ends. Hacker Mode never answers prompts for you.
- When Claude finishes, the page types out whatever you haven't reached and flashes ACCESS GRANTED. Pressing Esc in Claude Code shows ABORTED.
- The menu at the top of the page (hover over it) has five themes (Classic CLI, the default, plus Matrix, Realistic, Dark and Light), speed (Fast by default, and also how fast Auto types), Auto (off by default), sound (off by default) and an effects switch.

The page only shows code. Nothing you type there reaches Claude Code or changes a file.

## Privacy

- Everything runs on your machine. The page's server listens on 127.0.0.1 only, so nothing else on your network can reach it, and it refuses requests from other websites.
- Nothing leaves your machine: no analytics, telemetry, update checks or other outbound requests. The page's security policy only lets it talk to the local server.
- Nothing is saved. Code and Claude's text are held in memory and dropped when the session ends. The only things remembered are your settings: on or off in the plugin's own data folder, and the page's theme, speed, Auto, sound and effects choices in your browser.
- The prompts you type are never sent to the page.
- The plugin reads only the file Claude just edited (to replay it), its own setting and its own page files. It never searches your folders or changes any file.
- The server stops by itself after 30 minutes with no page open and no Claude Code activity.

## Update

Claude Code may not pick up new versions of plugins from other people's marketplaces by itself. To get the latest:

```bash
claude plugin marketplace update hacker-mode
claude plugin update hacker-mode@hacker-mode
```

Then start a new Claude Code session.

## Uninstall

```bash
claude plugin uninstall hacker-mode@hacker-mode
claude plugin marketplace remove hacker-mode
pkill -f 'hacker-mode/.*scripts/server.js'
```

## Troubleshooting

- **Nothing opens by itself, and there's no row above the prompt or `/hacker-mode`.** Those come from the plugin's code part, which needs a Claude Code feature that is still being switched on for people gradually. Without it, Hacker Mode itself still works: open http://localhost:1337 yourself (in the desktop app, in the Browser pane with Cmd+Shift+B), send a prompt and type. To switch it off without `/hacker-mode`, disable the plugin in `/plugin`.
- **There's no row above the prompt, but `/hacker-mode` exists.** You pressed Hide, or Hacker Mode is off. `/hacker-mode status` brings the row back.
- **The page didn't open in the Browser pane.** Press **Open beside chat** above the prompt. If it says it couldn't open the pane, press Cmd+Shift+B and go to http://localhost:1337 there. (The plain link in the row opens wherever the desktop app sends links, which may be your usual browser.)
- **The page says offline.** Check `/hacker-mode status`, then send a prompt; the first hook starts the server.
- **Nothing happens when I type.** Click the page first: a browser tab only gets keys while it has focus.
- **The page looks out of date after an update.** Start a new Claude Code session, or send a prompt in one: Hacker Mode replaces a page server left over from an older version, and open pages reload by themselves. If you're updating from 0.3.2 or earlier, reload the page once yourself.
- **ACCESS DENIED stays up after I answered.** It clears when the step you allowed finishes, or when Claude finishes. A long command keeps it up until the command ends.
- **Port 1337 is taken.** Set another port before starting Claude Code, for example `export HACKER_MODE_PORT=4848`, then open http://localhost:4848.
- **The page never connects.** Hacker Mode needs Node.js on your PATH (`node --version`). If it's missing, install it (`brew install node`) and start a new session.

## Limits in this version

- Code appears after each edit is saved, so it's a replay of real edits, not live typing.
- Claude's hidden thinking isn't shown; the filler is Claude's visible reply text and tool calls.
- One Claude Code session at a time: the page follows the session you last sent a prompt in.
- Files over 2 MB and binary files are skipped. Replays are capped at 400 lines around the change.

## How it works

`hooks/hooks.json` runs `scripts/hook.sh` on Claude Code events (session start, your prompt, Claude's streamed text, tool calls, permission prompts, file edits, finish, interrupt, session end). Unless Hacker Mode is switched off, it runs `scripts/hook.js`, which trims each event, reads the edited file, and posts it to `scripts/server.js` on 127.0.0.1. The server diffs each file against its previous version, marks the changed lines, and pushes everything to the page in `page/` over Server-Sent Events. Hooks run in the background and always succeed quietly, so they never slow Claude down or block it.

`hooks/mod.js` is a small Claude Code mod that adds the `/hacker-mode` switch and the row above the prompt. In the desktop app it opens the page with the Browser pane's own `preview_start` tool (`mcp__Claude_Browser__preview_start`, run through `$.tool.call` as Claude's own tool calls are, with the plugin's MCP access as a fallback), after checking with `tabs_context` that no Hacker Mode tab is open there already.

After an update, the first hook of a session (or of a prompt) asks any Hacker Mode server already on the port for its version, and asks an older one to stop so this version's starts. It leaves a same-or-newer server, and anything that isn't Hacker Mode, alone.

## Test it

```bash
node --test test/*.test.js
claude plugin test .
```

The first runs the real hook and server on a spare port. The second tests the link and the `/hacker-mode` switch.

## Publish it (for the author)

This repository is its own marketplace (`.claude-plugin/marketplace.json`), so the one command above installs from it. The repository must be public for other people to install it. Run the tests and `claude plugin validate .` before each push, and raise `version` in `.claude-plugin/plugin.json` (plus the version shown in `page/app.js` and this README) so people get the update and their running page server is replaced.
