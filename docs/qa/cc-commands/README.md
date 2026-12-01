# Claude Code commands in Mizar

`coverage.json` lists every command of Claude Code's `/` menu with what Mizar shows for it
(B722, measured live on Claude Code 2.1.332 on 2026-12-01 with the cc-update drive: haiku, a throwaway
folder, each command opened and closed with Esc):

| how | meaning | count |
|---|---|---|
| `mizar` | Mizar's own UI answers it (help, status, model, effort, the config inspector ...) | 15 |
| `card` / `dialog-card` / `question-card` | Claude Code's screen mirrored as a card in the pane | 27 |
| `transcript` | Claude Code's answer (a block or one line) shows in the conversation, no 'no UI' note (B731) | 22 |
| `model-turn` | a bundled skill or prompt: an ordinary model turn | 32 |
| `gap` | a screen Mizar does not show yet; the row names its B line | 0 |
| `unverified` | not opened: a side effect on the account, an install, a browser, a remote session or billing; to open with the user present (B735) | 16 |

`scripts/__tests__/cc-command-coverage.b722.test.mjs` fails when the newest captured menu
(`src/generated/cc-slash-commands.<version>.json`) has a command this table does not classify, when a
gap names no open B line, or when the table disagrees with the code (Mizar's own commands, the
card-backed ones). Each Claude Code update (the cc-update skill) classifies its new commands here.
