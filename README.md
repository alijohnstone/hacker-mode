# Hacker Mode for Claude Code

Mash your keyboard while Claude works. A page on your second screen "types" the real code Claude just wrote, a few characters per keypress, then flashes ACCESS GRANTED when Claude finishes. Inspired by Hacker Typer.

Version 0.3.0, a test build.

## Install

One command in your terminal, with Claude Code installed:

```bash
claude plugin install hacker-mode --marketplace alijohnstone/hacker-mode
```

Or inside a Claude Code session: `/plugin install alijohnstone/hacker-mode`

Then start a new Claude Code session. Nothing else is needed for the pane inside Claude Code. The browser page also needs Node.js 18 or later.

To install from a downloaded zip instead, unzip it into your home folder and run `claude plugin install hacker-mode --marketplace ~/hacker-mode`.

## Turn it on or off: /hacker-mode

Type these at the Claude Code prompt. They run instantly and don't use a turn.

- `/hacker-mode`: switch it on or off
- `/hacker-mode pane`: show it in a pane inside Claude Code (the default)
- `/hacker-mode page`: show it on a browser page at http://localhost:4747 instead, for a second screen
- `/hacker-mode status`: say whether it's on and where

Your choice is remembered between sessions. To remove it completely, uninstall it (below). You can also switch the whole plugin off in `/plugin`, under Installed.

## Use it

Send Claude a prompt as usual. The Hacker Mode pane opens beside your chat (or above the prompt in a narrow terminal) and takes the keyboard, so you can mash any keys right away.

- Before any edit lands, it types Claude's thinking and reply as code comments, and tool calls as terminal lines.
- When Claude edits a file, it replays the whole updated file: unchanged lines zip past, new and changed lines come out a few characters per keypress.
- When Claude stops to wait for you (a permission prompt, a question, or a plan to approve), it stops and shows ACCESS DENIED, INPUT REQUIRED or AUTHORIZATION REQUIRED. Press Esc and answer Claude. Hacker Mode never answers prompts for you.
- When Claude finishes, it types out whatever you haven't reached, shows ACCESS GRANTED, and gives the keyboard back to the prompt.
- Press Esc at any time to type to Claude. To go back to mashing, click the pane or press Ctrl+X then Tab.

Nothing you type in the pane reaches Claude or changes a file.

### The browser page

`/hacker-mode page` switches to a local web page instead, with five themes (Classic CLI, Matrix, Realistic, Dark, Light), speed, sound and effects settings. In the Claude desktop app you can open it in the Code tab's built-in browser (Cmd+Shift+B, then go to http://localhost:4747), or use any browser on a second screen.

## Privacy

- Everything runs on your machine. The pane runs inside Claude Code itself, with no server. The browser page's server listens on 127.0.0.1 only, so nothing else on your network can reach it, and it refuses requests from other websites.
- Nothing leaves your machine: no analytics, telemetry, update checks or other outbound requests. The page's security policy only lets it talk to the local server.
- Nothing is saved. Code and Claude's text are held in memory and dropped when the session ends. The only things remembered are your settings: on or off and pane or page in the plugin's own data folder, and the page's theme and speed in your browser.
- The prompts you type are never sent to the page.
- The server stops by itself after 30 minutes with no page open and no Claude Code activity.

## Uninstall

```bash
claude plugin uninstall hacker-mode@hacker-mode
claude plugin marketplace remove hacker-mode
pkill -f hacker-mode/scripts/server.js
```

## Troubleshooting

- **No pane appears.** Check `/hacker-mode status`. The pane needs Claude Code v2.1.287 or later (the desktop app shows its version under `/status`), and your organization can turn plugin code like this off.
- **The pane didn't take the keyboard.** It only takes it when your prompt box is empty. Click the pane or press Ctrl+X then Tab.
- **The page says offline.** Check that `/hacker-mode page` is set, then send a prompt; the first hook starts the server.
- **Nothing happens when I type.** Click the page first: a browser tab only gets keys while it has focus.
- **ACCESS DENIED stays up after I answered.** It clears on Claude's next step, or when Claude finishes.
- **Port 4747 is taken.** Set another port before starting Claude Code, for example `export HACKER_MODE_PORT=4848`, then open http://localhost:4848.
- **The page never connects.** The browser page needs Node.js on your PATH (`node --version`). If it's missing, install it (`brew install node`) or use the pane, which doesn't need it.

## Limits in this version

- Code appears after each edit is saved, so it's a replay of real edits, not live typing.
- The pane shows Claude's thinking as it streams. The browser page shows only Claude's visible reply text and tool calls.
- The browser page follows one Claude Code session at a time: the one you last sent a prompt in.
- Files over 2 MB and binary files are skipped. Replays are capped at 400 lines around the change.

## How it works

`hooks/mod.js` is a Claude Code mod: it adds `/hacker-mode`, follows each turn (Claude's streamed thinking and text, tool calls, permission checks, file edits) and draws the pane. It only watches; it never changes a tool call, a permission decision or what Claude sees.

For the browser page, `hooks/hooks.json` runs `scripts/hook.js` on Claude Code events. The hook does nothing unless `/hacker-mode page` is set. It reads each edited file and posts it to `scripts/server.js` on 127.0.0.1, which pushes it to the page in `page/` over Server-Sent Events.

## Publish it (for the author)

This repository is its own marketplace (`.claude-plugin/marketplace.json`), so the one command above installs from it. The repository must be public for other people to install it. Run `claude plugin validate .` before each push, and raise `version` in `.claude-plugin/plugin.json` so people get the update.
