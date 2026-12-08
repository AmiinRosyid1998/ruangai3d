# Ruang for Claude Code

A 3D virtual office next to Claude Code. Every open Claude Code session is a character: it sits at its desk while Claude works (with a speech bubble such as *Editing login.ts* or *Run the tests*), brings its subagents into the meeting room, stays at the desk with *Done · your turn* when a reply is ready, and goes on a break when it waits for your next prompt.

You keep prompting in Claude Code as usual, on your own subscription. Ruang only **reads** what Claude Code already writes in `~/.claude` (`CLAUDE_CONFIG_DIR` moves it): it needs no login, sends nothing anywhere, and changes nothing.

## Use

- Click **Ruang** in the status bar, or run **Ruang: Open 3D Office** from the Command Palette.
- **Usage** (in the menu, or **◔ Tokens** in the office): tokens per project, per kind of session (VS Code, terminal, subagents), per model and per tool, over 24 hours, 7 or 30 days. Totals count fresh tokens; per-model and per-source counts also include prompt-cache reads.
- **Activity**: your 20 most recent Claude Code sessions.

## Task Board: Mattermost Boards

Run **Ruang: Connect Mattermost Boards** (or choose *Connect Mattermost Boards* on the Task Board). Enter your server address and a personal access token (Mattermost: *Profile → Security → Personal Access Tokens*; your admin may need to allow them). The token is kept in VS Code's secret storage, never in settings or files. Ruang only reads: it never changes a card.

- Cards from every board you belong to appear as columns by their status (*Not Started* → todo, *In Progress* → running, *Completed* → done, and so on). To show only some boards, list their titles in the `ruang.mattermost.boards` setting.
- Open a card for its properties, description, checklist and comments, or open its board in Mattermost.
- **🤖 Work on this with Claude** copies a prompt for the card. Paste it into Claude Code: that session's character in the office then carries the card's title, and the card shows 🤖 with the session's name while it is open.
- **Ruang: Disconnect Mattermost Boards** removes the token.

## Privacy

Everything stays on this machine. Speech bubbles and titles are shortened and pass through secret redaction. Claude Code's session key files are never opened.

Based on [Ruang](https://github.com/yugienugraha/ruang) by yugienugraha (MIT).
