# Mizar scorecard (B646)

Status 2026-11-27: **S1-S13 run on Windows 11 for Mizar, T3 Code and bare Claude Code; judged with the
products' names replaced by letters; the card below; the numbers checked by a second agent (counts
recomputed from the card's rule).** Four parts are **not measured**, each for a reason below; the card says "not measured"
for them and no verdict is drawn from them. The judged detail of every run: `results.md` beside this
file; Mizar's times split into the measuring artifact and the app's own time: `time-split.md`.

**Not measured, and why.**
- **The Claude desktop app column.** The app is single-instance and signed in to the maintainer's
  own account on this machine's desktop: a second launch hands over to that window, and a run
  needs it closed for about 1.5 hours. Planned after 2026-12-19.
- **S14, a clean install** (Mizar only; measured up to Claude Code's sign-in, which is an account
  login only the maintainer can do, so no first reply and no verdict). Below the card.
- **S15, a weaker machine** (a 2-core, 8 GB VM): it needs Hyper-V turned on (administrator rights and
  a restart).
- **macOS**: no Mac session since the card's method was written; the Mac test plan runs in one
  session before the macOS installer is published.

**What the runs say (Windows 11, Mizar built from 835d5667, T3 Code 0.1.11, Claude Code 2.1.332).** Mizar passed
all 13; T3 Code 7 of 13; bare Claude Code 10 of 13. Against T3 Code, Mizar won 10 and lost 3 (S3 four
sessions, S5 mid-turn send and stop, S12 Claude Code's commands): T3 Code cannot open a conversation
started outside it (S2, S7, S9), shows no state of background commands (S8), cancels running turns when
its window closes (S10) and has no problem report (S13). Six of the ten wins against T3 Code are
scenarios it could not do, three of them (S2, S7, S9) for one reason. Against bare Claude Code, Mizar won
4 (S6 the new file in the diff, S7 the long conversation, S10 closing the window, S13 a report) and lost
9: 5 on time (S1, S3, S4, S5, S8) and 4 on more stumbles (S2 3 vs 0, S9 3 vs 0, S11 1 vs 0, S12 1 vs 0).
Over the 10 scenarios both passed, by our own estimate (`time-split.mjs`, not the judge's) 168 of
Mizar's 841 s were text that keys posted by UI Automation did not type into its web view (WebView2);
without them Mizar took 673 s where bare Claude Code took 485 s. The rest of the gap per scenario (S9
57 s, S2 35, S3 33, S1 32, S8 29, S4 26, S5 20, S12 13, S11 12; S13 Mizar 69 s faster) is mostly
continuing a past session (S2 + S9: 92 of 188 s), then four sessions side by side and adding a project
(`time-split.md`). A fix for the past session is in and was re-measured once: S9 took 150 s (the card)
and 224 s (a rerun) before it, 143 s after; one run each, so the two runs before it already differ by
half. Mizar's own stumbles are listed per run in `results.md` (finding yesterday's session, the first
Esc with a queued message, background commands only in Diagnostics) and are backlog line B660.

**Caveats.** The runner is a model that knows Claude Code's commands, not a person: it reads a console's
text natively, which favours the bare CLI on time, and its times are screenshots and turns. One run per
product per scenario: every verdict decided on time is a gap of 65 % or more (the smallest, S8, 91 s vs
55 s), so a single run's noise does not turn one. The 13 scenarios were written by Mizar's maintainer
before the runs; S10 and S13 are Mizar features. The judge saw the logs with the product names replaced
by letters; window classes, control names and a console's own text stayed, so it could tell a console
from a window app. The console runner knew the transcript view (S7: it tried Ctrl+O, the key did not
reach the console) and the agents list (S10: it looked there after the close, but had not started the
sessions with `claude --bg`), and in S6 used `/diff` without `git status`: its failures are partly its
own choices. Keys posted by the hands do not reach a text box inside Mizar's web view (WebView2), so
there the runner set text through UI Automation; the judge was told not to count those retries (a
keyboard never meets them), the extra seconds stay in Mizar's times. T3 Code's runs and Mizar's ran with
state left by earlier runs (projects added, threads), as a returning user's would be. S7 and S11-S12 were
rerun for all three products after a fix to the scenario (the S7 answer streamed too briefly to scroll
during it; S11-S12 had depended on S2's import).

The scenarios are in `scenarios.md` beside this file (S1 .. S15).

## Products and versions

| Product | Version under test | How it is obtained |
|---|---|---|
| Mizar | the commit named in the run's log (`git rev-parse HEAD`) | `pnpm install && pnpm build:exe` (Windows) or the macOS bundle; README |
| T3 Code | 0.1.11 (Beta), the public release (the 2026-11-24 teardown read pingdotgg/t3code at `41675b3e4dae61088701ae1648586c5120b653b9`, MIT) | its public Windows installer from the GitHub releases; no fork, no patch |
| Claude desktop app | the version in its About box on the day of the run | the public installer from claude.com |
| Claude Code (floor, and the engine of all three) | 2.1.332 (`claude --version`) | the public installer; one version for every product in a run; the bare product runs in a console window (conhost) |

All four run on the same machine, the same Claude Code binary and login, one product at a time (nothing
else heavy running), Windows 11 first, then macOS.

## Method

1. **The runner** is a fresh Claude Code session (Opus 5.5, clean context, `--setting-sources ""`, no
   project memory) that gets only the scenario's text and the product's name: no notes on how the
   product works, no knowledge of which product is ours. It drives the product through what a person
   uses: the window, through a UI Automation hands server (an MCP server named `pc`: launch, windows,
   elements, screenshot, act, keys, click, close) on a desktop of its own, never the product's internal
   API. It writes STEP / GUESS / RETRY / LEFT PRODUCT lines and ends on RESULT: PASS or RESULT: FAIL.
   Every step, screenshot and retry goes into its log. Runner: `claude -p` from an empty folder,
   `--setting-sources "" --strict-mcp-config --tools "" --no-session-persistence`, only the hands' tools.
2. **Time** is the log's timestamps, step 1 to the pass condition. A scenario not passed in 10 minutes
   is "failed", with its time capped.
3. **A stumble** is a retry of the same step, a guess the runner names as a guess, a move outside the
   product (terminal, file manager, docs), or an error dialog. Counted from the log by the judge.
4. **The judge** is a second fresh session that gets the four logs of one scenario with the product
   names replaced by A-D, and fills stumbles and the verdict: fewer stumbles wins; on equal stumbles a
   time 20 % or more shorter wins; else tied; a passed scenario beats a failed one first, two failures
   tie. Names are put back after the verdict. The judge also checks the pass against what the runner
   SAW, not only what it claims.
5. **Clean install (S14)**: Windows Sandbox (a machine that never had any of them) and a fresh macOS user;
   every blocker from download to the first reply is written down with its screenshot (SmartScreen or
   Gatekeeper, a missing runtime, Claude Code not found, sign-in, a first-run wizard).
6. **Weaker machine (S15)**: eight idle sessions in a VM with 2 cores and 8 GB (the same for every
   product: a page-CPU throttle exists only in Mizar's own gate); idle CPU and working set of the
   product's own processes over 5 minutes, Claude Code's processes excluded.

What is not claimed: a verdict without a run; anything from the products' own marketing. A product that
cannot do a scenario at all gets "failed", with the reason (for example: the Claude app has no
multi-session grid, the bare CLI has no diff view).

## Rerun recipe

```
# install T3 Code 0.1.11 and the Claude desktop app from their public installers; build Mizar's audit
# instance at the commit under test (pnpm send-check builds it, or e2e/audit-instance.mjs's command);
# claude --version must print the same version for all
# hands.json: an MCP config with a server named "pc" (UI Automation on a desktop of its own)
node scripts/scorecard/run.mjs --hands hands.json --products mizar,t3code,cli --scenarios S1-S13
node scripts/scorecard/judge.mjs --scenarios S1-S13 --card
```

run.mjs prepares each scenario's state in the scratch projects `alpha` and `beta` (a code-word
conversation dated yesterday, a session that edited beta, a 1,200-row conversation), runs one product at
a time, caps a runner at 10 minutes and closes only what the run started. The raw streams and logs stay
on the machine (the products list the machine's other sessions); the card and `results.md` are written
from the judged runs.

## The card

<!-- card:begin -->
| # | Mizar | T3 Code | Claude app | Bare Claude Code | Verdict for Mizar |
|---|---|---|---|---|---|
| S1 | pass · 64 s · 0 st. | pass · 65 s · 1 st. | not measured | pass · 22 s · 0 st. | won vs T3 Code; lost vs Bare Claude Code |
| S2 | pass · 68 s · 3 st. | failed (3 st.) | not measured | pass · 20 s · 0 st. | won vs T3 Code; lost vs Bare Claude Code |
| S3 | pass · 144 s · 0 st. | pass · 64 s · 0 st. | not measured | pass · 48 s · 0 st. | lost vs T3 Code; lost vs Bare Claude Code |
| S4 | pass · 61 s · 0 st. | pass · 51 s · 1 st. | not measured | pass · 35 s · 0 st. | won vs T3 Code; lost vs Bare Claude Code |
| S5 | pass · 69 s · 1 st. | pass · 44 s · 0 st. | not measured | pass · 40 s · 1 st. | lost vs T3 Code; lost vs Bare Claude Code |
| S6 | pass · 39 s · 0 st. | pass · 31 s · 1 st. | not measured | failed (0 st.) | won vs T3 Code; won vs Bare Claude Code |
| S7 | pass · 176 s · 4 st. | failed (0 st.) | not measured | failed (6 st.) | won vs T3 Code; won vs Bare Claude Code |
| S8 | pass · 91 s · 1 st. | failed (3 st.) | not measured | pass · 55 s · 1 st. | won vs T3 Code; lost vs Bare Claude Code |
| S9 | pass · 150 s · 3 st. | failed (0 st.) | not measured | pass · 66 s · 0 st. | won vs T3 Code; lost vs Bare Claude Code |
| S10 | pass · 91 s · 0 st. | failed (0 st.) | not measured | failed (0 st.) | won vs T3 Code; won vs Bare Claude Code |
| S11 | pass · 60 s · 1 st. | pass · 81 s · 2 st. | not measured | pass · 36 s · 0 st. | won vs T3 Code; lost vs Bare Claude Code |
| S12 | pass · 83 s · 1 st. | pass · 75 s · 0 st. | not measured | pass · 47 s · 0 st. | lost vs T3 Code; lost vs Bare Claude Code |
| S13 | pass · 51 s · 0 st. | failed (4 st.) | not measured | pass · 116 s · 1 st. | won vs T3 Code; won vs Bare Claude Code |
<!-- card:end -->

Clean-install blockers (S14), Mizar, Windows 11 in Windows Sandbox (a machine that never had Claude
Code or Mizar), 2026-11-27, the installer built from the 0.2 candidate (`scripts/stranger-test`,
`run.ps1` and `install-claude.ps1`), stopped at the sign-in:

| Step | What a newcomer meets | Time |
|---|---|---|
| The installer | not measured here: it ran silently (`/S`) from a mapped folder, so Windows' SmartScreen warning that an unsigned installer downloaded from the web gets ("Windows protected your PC", More info > Run anyway) did not show | 3.5 s |
| The first window | opens by itself; WebView2 is part of Windows 11, no runtime to install; the session host is beside the app | 1.06 s |
| No Claude Code | a "Claude Code not found" screen with Install Claude Code, the command, Copy and the npm way | - |
| Install Claude Code | a PowerShell window runs Anthropic's installer (2.1.332 installed); Mizar's screen closes by itself. Claude Code's installer notes that its folder is not on PATH; Mizar finds it there anyway, a terminal opened later does not | 26 s |
| A banner | "Tested with Claude Code 2.1.331; you have 2.1.332" across the top, until the next Mizar release | - |
| The sign-in | Claude Code opens the browser on claude.ai's sign-in; the run stops here (an account) | - |

