# What Mizar does

The list behind the short one in the [README](../README.md).

- **A grid you arrange** - resize, swap, maximize one pane, minimize others to a dock.
- **Sessions in a worktree** - turn **Worktree** on (the `+` beside Projects, "New sessions"): each new
  session gets its own git worktree and branch, so two sessions in one repository do not edit the same
  files.
- **Notifications that say what** - when the window is in the background, a finished turn, a
  question or a permission raises a system notification naming the project and what it asks;
  clicking it brings that pane forward. Each project can be quieted (only when it asks, silent for
  an hour, silent) from its menu.
- **A line per session** - the sidebar says what each busy session is doing or asking right now
  (the current command, the question), without a model call.
- **One prompt to every session** - send a message to all ready sessions at once (`Ctrl+Shift+Enter`). It
  goes at once; a note then says how many sessions got it.
- **What it costs** - a spend rate in dollars per hour across every Claude Code session on the
  machine, which session spends most, and an alert when the rate jumps well above your usual pace.
- **Review what a session changed** - one view of every file the session wrote (this session, the
  last turn, or everything uncommitted), with comments on lines that go back to the session as one
  message.
- **A Repo view** - the session's git status, the diff of each changed file, branches and recent
  commits, read-only.
- **A readable conversation** - Markdown, code with a copy button, tool calls folded into one-line
  rows that open to the diff or the output, thinking, images, box-drawn tables kept intact.
- **Subagents** - every subagent a session started, what it is doing, its model and effort; open
  any one's transcript.
- **Context and usage** - context % and message age per pane, your account's 5-hour / 7-day usage in the
  sidebar, a row that says when a usage limit is hit and when it resets; a Context panel shows what went into
  the context, turn by turn.
- **Resume** - reopen past sessions from Claude Code's own logs, with the model and reasoning effort
  they had.
- **Per-session controls** - model, effort and permission mode, mapped to Claude Code's own flags;
  switch the model of a running session in place.
- **Remote Control** (opt-in) - turn it on for one session from its menu, or for every new session
  in Settings; the session joins Claude Code's Remote Control, so you can continue it from
  claude.ai/code or your phone, and its header says "remote".
- **A status API for other apps** - a stream deck, a status light or a script can read what each
  pane is doing (`GET http://127.0.0.1:1436/api/v1/sessions`, `/sessions/<slot>`, `/summary`; each
  pane carries a `state` and a `level` from 0 calm to 4 needs you) and open `mizar://focus/<slot>`
  to bring that pane forward. Read-only; slot 1 is the first pane in the grid. Session ids and
  titles come back only with the control token (see [CONTRIBUTING](../CONTRIBUTING.md)).
- **The small things** - light and dark themes, export to Markdown, a waiting room for messages you
  are not ready to send, search across past sessions, and "Report a problem", which opens a
  prefilled GitHub issue (no conversation, log, session title or folder in it: those stay in the
  report file on your machine).
