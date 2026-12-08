# Ruang for Claude Code

A 3D virtual office next to Claude Code. Every open Claude Code session is a character: it sits at its desk while Claude works (with a speech bubble such as *Editing login.ts* or *Run the tests*), brings its subagents into the meeting room, stays at the desk with *Done · your turn* when a reply is ready, and goes on a break when it waits for your next prompt.

You keep prompting in Claude Code as usual, on your own subscription. Ruang only **reads** what Claude Code already writes in `~/.claude` (`CLAUDE_CONFIG_DIR` moves it): it needs no login, sends nothing anywhere, and changes nothing.

## Use

- Click **Ruang** in the status bar, or run **Ruang: Open 3D Office** from the Command Palette.
- **Usage** (in the menu, or **◔ Tokens** in the office): tokens per project, per kind of session (VS Code, terminal, subagents), per model and per tool, over 24 hours, 7 or 30 days. Totals count fresh tokens; per-model and per-source counts also include prompt-cache reads.
- **Activity**: your 20 most recent Claude Code sessions.

The Kanban board (Mattermost Boards) comes next. Pages that belong to the Hermes version of Ruang show *Not Available* for now.

## Privacy

Everything stays on this machine. Speech bubbles and titles are shortened and pass through secret redaction. Claude Code's session key files are never opened.

Based on [Ruang](https://github.com/yugienugraha/ruang) by yugienugraha (MIT).
