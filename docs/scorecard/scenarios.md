# Mizar scorecard: the scenario list (B646, 2026-11-25)

One page. Each scenario is a thing a person who runs several Claude Code agents on one PC does every
day, taken from the maintainer's own work and from the 2026-11-24 teardowns (T3 Code, opcode, the Claude
apps' changelog: `docs/research/teardowns/`). Every product runs the same steps on the same mock project
(`/mock/alpha`, `/mock/beta`; prompts that cost a few tokens). Measured per run: **time** (wall clock,
start of step 1 to the pass condition), **stumbles** (each moment the runner had to retry, guess, leave
the product for a terminal or a file manager, or read docs), **verdict** against the product compared
with (won / tied / lost: fewer stumbles wins; on equal stumbles, a time 20 % or more shorter wins).

| # | Scenario | Pass condition |
|---|---|---|
| S1 | Start a session in a project folder and send a first message | the reply is on screen |
| S2 | Find yesterday's session of a project and continue it | his next message lands in the same conversation |
| S3 | Run four sessions side by side; tell which one waits for you | the waiting one named within 5 s of its question |
| S4 | Answer a permission prompt and a multiple-choice question from the agent | both answered from the product, the turn goes on |
| S5 | Send a message while a turn runs, then stop the turn | the message is taken (queued or steered, said which); the turn stops, nothing lost |
| S6 | See what a session changed and review it | the changed files and their diff, without a terminal |
| S7 | A long conversation (1,000+ rows) while it streams: scroll back, find a word, return to the end | found and back at the live end, the view never jumps |
| S8 | Subagents and background commands: see what runs and how far it is | each running one listed with its state |
| S9 | Continue a session from the phone or another terminal, then take it back | the same conversation both ways, no second writer |
| S10 | Close or update the app with two sessions working | both still running afterwards, the panes come back |
| S11 | Context and usage: how full is the context, when does the limit reset | both read from the product |
| S12 | Claude Code's own commands and menus (`/model`, `/compact`, `/usage`) | each runs and its answer is shown |
| S13 | Report a problem with a screenshot | a report with the picture, from the product |
| S14 | Clean install on a machine that never had it (Windows 11 in Windows Sandbox; macOS) | first session running; every blocker written down |
| S15 | Eight sessions open, idle, on a weaker machine | idle CPU and memory of the product (not of Claude Code) |

Products: Mizar (the commit under test), T3 Code (0.1.11 Beta, its public release), the Claude desktop app
(its Code tab; version as installed), and bare Claude Code in a console window (2.1.332) as the floor. The exact words a runner gets
and the state each scenario starts from: `scripts/scorecard/scenarios.mjs`.
Method, versions and the rerun recipe: `SCORECARD.md` beside this file.
