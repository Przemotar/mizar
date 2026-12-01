# Scenario recordings (B626)

A scenario is what a pane lived through, kept as one file and replayed as a test: Claude Code's PTY
bytes, its transcript lines, its status-line JSON, his sends, all on **one clock**, and checks that ask
what the pane would **do** at a moment - mirror a reply or not, call the turn over, press Enter on a
stranded send - never what a screen looks like.

Files: `src/lib/scenarios/<name>.scenario.jsonl`. Mock names only (the identity check reads them).

## Format

Line 1, the header:

```json
{"scenario": "b604-earlier-turn-on-screen", "for": ["B604"],
 "provenance": {"cc": "2.1.330", "kind": "ported", "source": "...", "note": "..."},
 "cols": 80, "rows": 12}
```

`provenance.kind`:
- `captured` - recorded from a real session (`scripts/scenarios/record.py`); `cc` is the version it ran.
- `ported` - a measured screen or record (a report, an earlier test) re-encoded; `cc` is the version
  that measurement was made on.
- `derived` - built from measured shapes to reach a moment a recording cannot catch on demand (a
  timing); `note` says what was measured and what was arranged.

Then one event per line, sorted by `t` (ms from the scenario's start):

| event | what it is |
|---|---|
| `{"t", "pty": "<base64>"}` | bytes Claude Code wrote to the terminal |
| `{"t", "transcript": {...}, "stream": [...]}` | a raw transcript line, and what the PTY tail sends the pane for it (filled by Rust) |
| `{"t", "statusline": {...}}` | the JSON Claude Code handed its status line |
| `{"t", "send": "...", "midTurn"?: true}` | his message from the box (what the composer does: his bubble, the turn signal) |
| `{"t", "check": {...}}` | the outcome at that moment: `turn` (running / idle), `mirrored` (the live reply text, or null), `stranded` (enter / unsent / none), `lastAssistant`, `screenHas` (rows on both screens) |

## Replay

- TypeScript (`src/lib/__tests__/scenarios.b626.test.ts`, helper `src/__tests__/helpers/scenario-replay.ts`):
  the bytes go through `@xterm/headless` (the pane's emulator) and the pane's own screen readers
  (`screen-read.ts`, the poller's three turn signals); each `stream` line through `handleStreamEvent`
  and the pane's turn owner (the session machine); the checks use the pane's own decisions
  (`live-reply-verdict.ts`, the stranded-send rules).
- Rust (`src-tauri/src/scenario_replay_tests.rs`): each transcript line through the PTY tail's rules -
  its output must equal the file's `stream` - and the bytes through the Rust screen model (B411),
  whose screen must hold every `screenHas` row.
- The clock is the scenario's: `vi.setSystemTime` per event; lint refuses `Date.now`, `setTimeout`
  and `setInterval` in the replay (no wall clock, no sleep, no blind retry).

## Add or refresh one

- Captured: `python scripts/scenarios/record.py --cwd <trusted scratch> --name <n> --for <B line>
  --turn "..." [--turn "..."]`, then add the `check` lines.
- Ported / derived: `scripts/scenarios/build-ported.mjs`, then `node scripts/scenarios/build-ported.mjs`.
- Then `SCENARIOS_WRITE=1 cargo test --lib b626_scenarios` (fills `stream`), and both replays.
- A fix scenario must fail on the code before the fix: revert the fix line, replay, restore.
- cc-update re-records the captured ones on each Claude Code version (its step 4a).

## Traps (Claude Code behaviour the pane must not be fooled by)

Measured, newest first; each one names where it was seen.

- **A scrolled-up view shows no spinner** (2.1.330, fullscreen renderer): the screen readers then
  read the turn as over (O0068, found by the B602 replay); a pill (`Jump to bottom (ctrl+End) ↓`,
  `N new messages (ctrl+End) ↓`) marks such a view.
- **Esc with a message queued behind a running tool** (2.1.332): either the queue becomes the next turn
  at once (answered) or the message is absorbed into the stopped tool's result and the request carrying
  it is stopped too (never answered) - B621.
- **A paste during SessionStart hooks** (2.1.332): kept and drawn 1-3 s late, or dropped - B656.
- **A slash command sent mid-turn** is queued by Claude Code and run after the turn (2.1.332) - B621.
- **A message sent in the last second of a turn** (its Stop hooks): its Enter can be lost; it sits in
  the input line with no enqueue record - B600.
- **An earlier turn's echo can be the only opener on screen** (a short pane): its reply is not this
  turn's - B604.
- **`CLAUDE_CODE_RESUME_HINT_COMMAND` counts only as one program name** (2.1.332) - B623.
- **API-error records**: a usage limit is a 429 with `quotaLimits.status: "rejected"`; a temporary 429
  has none; 2.1.332 writes a refused connection as `server_error` - B622.
