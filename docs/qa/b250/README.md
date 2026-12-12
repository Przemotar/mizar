# B250 - exploratory QA catalogue before 0.2

`CATALOG.json` lists 45 cases that drive a real Claude Code session (model haiku, a throwaway
project folder, permission mode `default` unless a case says otherwise) through every surface
Coorbit reads from the terminal screen (`src/lib/pty-*.ts`, `src/lib/pty-auq/`) or from the
transcript (`src/lib/claude-session*.ts`, `src/components/stream-view/handle-*.ts`,
`src/lib/message-reducers.ts`), and say what a correct Coorbit shows for each. Each case's `why`
names the parser / component it exercises and the backlog items or fixtures where it broke before.

## How to read a case

- `setup: "base"` means the common throwaway folder below; extra files are listed after it.
- Steps: `send` (type + Enter), `key` (`esc | enter | up | down | tab | ctrl-u`), `wait_for` (a
  regex on Claude Code's screen; `· done \d` is the end-of-turn line, "Churned for 3s · done 3:34"
  - B318: the older `\w+ for \d+[ms]` also matched "Thought for 8s" mid-turn; a met wait is shot as
  `NN-seen`), `wait_ms`, `answer` (pick an option on the card by its label; `Type something: <text>`
  means own text), `answer_if_card` (answer a card Claude Code may or may not show, within
  `within_s`). Three step kinds were added because some surfaces are Coorbit's own: `type` (type without
  Enter), `attach` (paste a file into Coorbit's composer before the next send), `ui` (an action in
  Coorbit itself, e.g. open the resume list or remove a queued message).
- B855: a `wait_for` matches only what comes after the case's latest message (a slash command
  anchors on the message before it), with every message the case sent taken out - neither its own
  words nor an earlier turn's done line meet it. In `eval` / `expect_eval` scripts and in `click`,
  `fill` and `sample` selectors, `$PANE` is the case's own pane (beside `$SID` and `$DIR`); read it,
  never `document`'s first match, which may be another pane's. `fresh_folder: true` runs the case in
  a folder under `--fresh-root` (else the OS temp dir) and fails it up front when a folder Claude
  Code trusts covers it (a trusted drive root covers the temp dir: pass `--fresh-root` on another
  drive); `leave_trust: true` leaves the trust question to the launcher, and such a case fails
  unless the question was seen (in the pane or on Claude Code's screen). A case fails, too, when no
  pane of its own came or the grid could not be read: it never borrows an older pane.
- Judge Coorbit, not Claude Code: the pane header / state signal, the card, the transcript rows,
  the sidebar row, the composer. Keep the raw terminal open beside it to compare.

## Base folder

A fresh folder (mock path `/mock/qa-b250`), removed afterwards with its transcript folder:

- `README.md`: `# QA project` then `First line for subagents.`
- `notes.txt`: `alpha`, `old value`, `gamma` (one per line)
- `.claude/settings.json`: `{"permissions": {"allow": ["Bash(sleep:*)", "Bash(seq:*)", "Bash(node:*)"]}}`
  so slow or noisy commands do not ask; `echo ... > file`, `sed -i`, edits and writes still ask.
  The hook cases (C28, C29) add their `hooks` block to this file.

Use mock names only (alpha / beta / gamma); any screenshot kept from the run comes from this
throwaway folder.

## Coverage

| area | cases |
|---|---|
| permission | C01 Bash, C02 always allow, C04 Write + allow all edits, C05 WebFetch, C06 two stacked subagent prompts |
| question | C07 single, C08 multi-select, C09 two questions + review, C10 own text, C11 Chat about this, C12 preview panel, C13 text before the question, C14 wrapped + declined in a narrow pane |
| plan / todo | C15 EnterPlanMode + ExitPlanMode approval, C16 task list over two turns |
| file-edit / notebook | C03 Edit with diff, C17 two edits in one file, C18 `sed -i` diff, C19 NotebookEdit |
| image | C20 Read of two PNGs + viewer, C21 image attached in the composer |
| long output | C22 3 000 lines + one 10 000-char line, C23 persisted output, C24 long streamed reply (M) |
| rendering | C25 tables, code, box table, Hebrew / Arabic / Japanese / emoji |
| error / hook | C26 exit code, C27 API error (optional), C28 PreToolUse block, C29 UserPromptSubmit block |
| background / subagent | C30 background Bash, C31 two background agents + "Waiting for N" (M), C32 foreground agent + writing to it |
| interrupt / queue | C33 Esc mid-command, C34 Esc right after send, C35 mid-turn queue + removal |
| commands | C36 `/` menu + unknown command + `/plugin`, C37 `/usage` `/cost`, C38 `/model`, C39 `/context`, C40 `/compact` (M) |
| session | C41 trust dialog, C42 resume + busy elsewhere, C43 project MCP server, C44 WebSearch, C45 multi-line + long paste |

Three cases are cost M (C24, C31, C40); the rest are one or two short turns.

Two likely gaps found while reading the code, worth checking early: the ExitPlanMode prompt asks
"Would you like to proceed?", which `PERMISSION_QUESTION_RE` in `src/lib/pty-auq/permission.ts`
does not list (C15); and nothing reads CC's start-up question for a new project `.mcp.json`
server (C43). Mixed-direction text has no explicit handling (C25).

## Deliberately skipped

- Paid or account-bound surfaces: hitting the real 5h / weekly usage limit (`src/lib/cc-usage-limit.ts`,
  fixtures `usage-limit-*.txt`), extra-usage purchase, Remote Control, `/feedback` (it can send a
  report to Anthropic).
- What haiku cannot produce on demand: the "How is Claude doing?" survey (`src/lib/pty-survey.ts`),
  the "Resume from summary" dialog (needs a session idle > 1 h with > 100K tokens), the context
  limit, idle auto-compaction, thinking summaries.
- Risky or destructive prompts: the root-level `rm` auto-deny countdown (`permission-dangerous-rm`
  fixtures), bypass / auto permission modes.
- Launcher-only surfaces with no Claude Code input (layout, pane drag, sidebar, report dialog,
  rebuild), already covered by the render gate.
- Claude Code's own background session (left arrow, "Background this session?") and messages
  from other agents (`<agent-message>`), which need tools outside a throwaway session.

## Run these 10 first

1. **C01** Bash permission - the most common card.
2. **C07** single question - the parser that once stayed broken for 13 releases.
3. **C10** own-text answer - broke three times (O27, B42).
4. **C09** two questions + review - O5 / O25 territory.
5. **C06** stacked subagent prompts - stack order and agent names.
6. **C15** plan approval - a likely parser gap.
7. **C35** mid-turn queue + removal - B45, B147.
8. **C34** Esc right after send - B215, fixed last week.
9. **C30** background Bash - B79, B162, B245 (blinking and wording).
10. **C21** image attached in the composer - the "critical" unsent-input class (B44, B75, B119).
