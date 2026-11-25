# Off-`-p` PTY Transport — Claude Launcher

A second session transport that runs **interactive `claude` (no `-p`)** under a pseudo-terminal and renders the custom UI from a live-tail of the transcript JSONL — so the launcher runs the full interactive Claude Code (its own permission prompts, questions, dialogs and slash commands) while keeping the UI visually identical to the `-p` version. Both transports use the same Claude subscription; the difference is interactivity and rendering, not billing.

> Status: **the only transport** (the default since s668; B264 removed the `-p` / stream-json transport from the backend and the UI). A `transport` field an older caller or a stored launch option still carries is ignored. The `-p` comparison below is kept as the history of why.

> **Where a message waits, and what the UI may claim about it:** `docs/send-and-queue-semantics.md`
> (T1762) — the state table per transport, and the three observable states.

## Why this exists (the decision)

`claude -p` and interactive `claude` run on the same Claude subscription. The PTY transport stays the default because it is the real interactive Claude Code: its own permission prompts, questions, plan-mode dialogs and slash commands behave as in the terminal, which `-p` does not offer.

The launcher's rich custom UI is coupled to structured data:

```
rich custom UI  ⇄  structured stream-json  ⇄  -p  ⇄  non-interactive (the problem)
interactive Claude Code  ⇄  TUI / PTY  ⇄  no structured stdout  ⇄  ??? render
```

`claude --help` confirms **every** structured-output flag (`--output-format stream-json`, `--input-format`, `--include-partial-messages`, `--include-hook-events`) requires `--print`. So off-`-p` there is **no structured stdout** — the only machine-readable source is the transcript JSONL claude writes to `~/.claude/projects/<sanitized-cwd>/<uuid>.jsonl`. The PTY-hybrid renders from that.

## Architecture

```
                 ┌─ PTY master ─ writer ──────────────► (raw keystrokes: prompt + Enter, ESC=interrupt)
 interactive     │
 claude (no -p) ─┤─ PTY master ─ reader thread ───────► answers ANSI init queries
 under a PTY     │                                       (ESC[6n→ESC[1;1R, ESC[c→ESC[?1;2c),
                 │                                       auto-confirms workspace-trust dialog
                 │
                 └─ writes transcript JSONL ─► tail task ─► claude-stream:<uuid> events ─► existing frontend reducers
```

- **`spawn_session_pty`** (`src-tauri/src/lib.rs`) spawns interactive `claude --session-id <uuid>` (no `-p`) under `portable-pty`.
- A **responder thread** acts as a minimal terminal: interactive claude blocks at init on a DSR cursor-position query (`ESC[6n`) until the terminal replies — without the reply it hangs forever. It also answers Primary-DA and auto-confirms the workspace-trust dialog.
- A **tail task** (`pty_transcript::JsonlTail`) reads new transcript lines and forwards the content-bearing ones verbatim as `claude-stream:<uuid>` events — the **same events the `-p` reader emits**, so the existing frontend reducers render identically. `should_emit_transcript_line` drops transcript-only metadata (`attachment` / `permission-mode` / `ai-title` / …).
- **Input**: `write_session` writes the raw prompt + `\r` to the PTY (instead of NDJSON to a stdin pipe). `interrupt_session` sends `ESC`.
- **Transport selection**: `SessionWriter`/`SessionChild` enums — the `-p` path is wrapped in `Pipe`/`Proc` variants and otherwise **untouched**.

## What you keep vs lose

| | `-p` (stream-json) | off-`-p` (PTY) |
|---|---|---|
| Billing | the subscription | the subscription (same) |
| Interactivity | none (one-shot prompts in, events out) | **full interactive Claude Code** |
| Render | full custom UI | **same custom UI** (same events) |
| Tool widgets / Trace / observability | yes | yes (same extraction) |
| Token-level streaming | real (`--include-partial-messages`) | **mirrored from the TUI screen** (`extractLiveReply`, T1764) — the transcript has no token deltas, so the hidden xterm buffer is the only source |
| Live thinking / intermediate progress | streamed per-event | **live-activity** parsed from the TUI spinner (`extract_activity` → `claude-pty-activity` → SpinnerRow) — shows `Ns · Xk tokens · thinking with xhigh effort` between segment flushes |
| AskUserQuestion / permission / ExitPlanMode | NDJSON tool_result + modal | **TUI-menu only** (0 transcript tool_use) → parse from the hidden xterm.js BUFFER + drive `pty_send_keys`. See § Interactive prompts + live status below. |

## Empirical findings (session 253, `examples/pty_claude_spike.rs`)

- Transcript JSONL is **segment-batched** (one flush per assistant-message segment), each block a complete line — live-tailable at segment granularity; **no intra-block token deltas**.
- Interactive claude counts against the subscription's 5h/7d windows — TUI footer showed `5h: 22% · 7d: 32%/43%`.
- A full turn ran end-to-end under the PTY (assistant reply + Stop hook + `turn_duration`), transcript written incrementally.
- **Match TUI text on ANSI-stripped output**, never raw bytes (rendered text interleaves escapes between characters). ANSI control sequences (`ESC[6n`) are contiguous and safe to match raw.

## Usage

1. Spawn a session - it runs on the PTY transport by default. It renders from the transcript tail; while a reply is being printed the pane mirrors it from the terminal screen and swaps in the rendered block when the transcript row lands.
2. `-p` is not offered in the UI (non-interactive); it remains in the backend for explicit callers only.

## Live activity (closes the "looks hung" gap)

Off-`-p`, the segment-batched transcript writes nothing during a long (e.g. xhigh) thinking phase, so the spinner looked frozen. The PTY responder now parses claude's own TUI spinner status (`extract_activity` — the `(Ns · ↓ Xk tokens · thinking with xhigh effort)` parenthetical) and emits `claude-pty-activity:<uuid>` (throttled ~250ms). `SpinnerRow` shows the real status instead of a synthetic counter, and each activity tick resets the T607 stuck-turn watchdog (no more false "stuck" warning on slow turns).

## Known gaps / dogfood-watch

- **AskUserQuestion "Other" custom text** on PTY (T1907, measured in the Claude Code 2.1.283 bundle): "Other" is an inline `type:"input"` row, so the arrow-down that lands on it already focuses the text field. Enter on that field while it is EMPTY calls its `onExit`, which cancels the whole AskUserQuestion (`[Request interrupted by user]`). The keys are: arrow-down onto the row (no Enter), the text, then Enter, each as its own write with the 150 ms repaint gap. Not yet confirmed end-to-end on a live session; multi-select "Other" text is not sent.
- **Permission prompts** with `--dangerously-skip-permissions` OFF (the default) — claude renders its permission prompt as a caret menu; the pane reads it (`lib/pty-auq.ts`) and answers it with keystrokes, like an AskUserQuestion card.
- **First-prompt readiness** — the TUI finishes init before accepting input; the responder answers the init handshake (DSR/DA) so a prompt typed after the banner resolves is accepted.
- **Render parity** vs `-p` — segment-level (not per-token) for the recorded content; the live-activity row and the screen-mirrored fragment close most of the feel gap.

## Interactive prompts + live status (PTY) — the hybrid's LIVE layer

The transport is a HYBRID: settled content comes from the JSONL tail (segment-batched → it LAGS during a
turn), but the live in-progress layer (status, the AUQ menu, claude's pre-question text) lives only in the
HIDDEN xterm.js buffer (M2) until the turn flushes. Drive the live layer from that buffer, keep JSONL for
settled content (preserves the custom UI; a full-relay would lose it).

- **Live status** — read the full spinner line from the buffer (`src/lib/pty-activity.ts` `extractStatus`
  + `extractVerb`): show claude's REAL verb + detail, not a synthetic/random one. Format is
  `<Verb>… (Ns · ↓tokens · effort)` under a minute but switches to `Nm Ns` past 60s (and sometimes raw
  `166s`) — the time-prefix regex must accept `\d+[hms]`, not only `\d+s` (an `^\d+s`-only test froze the
  status at 60s, updating only at the next turn-flush).
- **Deterministic busy** — fire `markActivity` every ~100ms while a spinner is in the buffer (NOT on the
  ~1/s status-change heartbeat: a 500ms busy window < a 1s heartbeat = flicker), AND treat turn-in-progress
  (last-activity after last-end-turn, capped) as busy in `derivePaneState`, so a message sent mid-turn
  during a tool-execution gap (Bash running, no spinner) still ENQUEUES (correct optimistic-bubble order)
  instead of slipping a direct write. The queue is deliver-after-turn; a per-item ▸ writes immediately.
- **AskUserQuestion is a TUI menu, NOT a transcript tool_use** (0 tool_use on PTY) → `src/lib/pty-auq.ts`
  `parseAuqMenu` reads it from the buffer: footer-anchored, walk UP to option index 1 (excludes stale
  options from a prior question still on screen), require a `>`-caret option (avoids false-positives on
  prose numbered lists). Surface inline (`PtyAuqPrompt`, kept INLINE not popup — popup hides the session
  history the user reads). Drive via `pty_send_keys` with a RELATIVE caret move (delta from the parsed `>`
  caret — never assume caret-at-0, or clicks land on the wrong row). Suppress the `-p` modal on PTY (the
  tool_use only hits the transcript AFTER the answer → it would pop a duplicate).
  - SINGLE-select footer: `Enter to select · Tab/Arrow keys to navigate · Esc to cancel`.
  - MULTI-select: options render `[ ]`/`[x]` checkboxes; descriptions indented only **2 spaces** (do NOT
    require 4+ when parsing — that broke the walk and hid the whole menu); footer
    `Enter to select · ↑/↓ to navigate`; free-text via `ctrl+g` (Notepad); "Chat about this" EXITS the AUQ;
    a final `Review → Submit answers` screen (no footer — detect via "Ready to submit"/"Submit answers").
    Include checkbox state in the menu dedup key or toggles won't refresh the UI. Submit-nav (`→`) +
    free-text drive are best-effort — calibrate against the live TUI.
- **Submit** — split the `\r` from the text (write text, ~350ms, then `\r`): a fast text+CR burst makes the
  TUI treat CR as a newline. This holds for bracketed-paste too (an immediate CR after `ESC[201~` races the
  paste ingest). Auto-detect `ESC[?2004h` to pick bracketed-paste vs the legacy split.
- **Universal fallback for ANY unhandled prompt** — a raw interactive terminal in its OWN WINDOW
  (`src/routes/PtyDebugWindow.tsx`, opened by `openPtyDebugWindow`, label `detached_ptydebug_<id>`, one
  per session): a second xterm.js on the same `session:` stream, 200x50 like the Rust PTY, WebGL-rendered,
  and the window sizes itself to that buffer. It lets the user respond to anything (permission /
  ExitPlanMode / future tools). It carries history from the moment the window OPENS (the hidden M2
  terminal keeps the earlier bytes; seeding the window from it is a follow-up).
  It is a WINDOW and not an in-pane panel since s832/T1744: a 200-column terminal inside a narrower pane
  that hides and shows it produced four defects in one live day (unreachable bottom rows, a dead touchpad,
  snap-back-to-bottom, and a blank canvas on the second toggle). The pane's ⋯ menu entry and the
  `lc-open-debug-terminal` event both open or focus that window. Forward keystrokes via `onKey` →
  raw `pty_send_keys` ONLY (NOT `writeSession`, which appends `\r`+bracketed → submits on every keypress;
  NOT `onData`, which also carries auto query-responses → double DSR/DA vs the hidden M2 terminal). A
  buffer-dump hotkey (`Ctrl+Shift+B` → `~/.claude-launcher/captures/`) captures the real TUI shape —
  build parsers/drivers from a real capture, never guess the footer/checkbox/key.

### The Rust screen model (B411, stages 2a-2b: shadow and read modes, off by default)

The hidden xterm is due to move off the UI thread: `src-tauri/src/screen_model.rs` feeds every
session's raw bytes into an `alacritty_terminal` grid sized as the PTY (`pty_resize` follows it; 200
rows of scrollback) and emits change-gated frames (`screen-frame:<session>`, at most 10 Hz, only the
rows that changed; the wire format is the module doc). Off unless the app runs with
`LC_SCREEN_MODEL=frames` (frames only) or `LC_SCREEN_MODEL=shadow` (frames + the dev-only parity
watch `src/lib/screen-shadow.ts`, which holds each pane's frame rows against its hidden xterm once
the session is quiet and logs a mismatch to the app log as `screen-shadow <session> ...`).
Stage 2b part 1 adds `LC_SCREEN_MODEL=read`: each pane subscribes a Tauri Channel to its own
session's frames (`screen_model_subscribe` / `_unsubscribe`; the next frame is a full one; in `read`
no broadcast event is sent), `src/lib/screen-frames.ts` applies them into a row store, and
`src/lib/screen-buffer.ts` reads that store through the subset of xterm's buffer API the parsers use
(`src/lib/screen-read.ts` holds every read the poll makes), so PtyLiveStatus' parsers read the frames
once the first full frame is in. The hidden xterm still runs (query answers, OSC 7501, the source
until then); its backlog replay and query answers are unchanged. The differential test
`src/lib/__tests__/screen-read.b411.test.ts` replays every raw capture through @xterm/headless and
through the model's frames (`tests/fixtures/screen-frames/`, regenerated by
`scripts/screen-frame-fixtures.mjs`) and holds every read and parser verdict equal at every frame;
`screen-read.b411.bench.ts` measures both sources.
Part 2a (still behind `read`): the corpus has three synthesised captures
(`scripts/synth-screen-captures.mjs`: a real boot plus classic-renderer turns, mock names) for
more than 200 rows of scrollback, the alt screen and back, and resizes at byte offsets (a
`<capture>.resizes.json` beside it; both sides replay them). MEASURED: everything agrees up to the
first resize that grows the grid; after it alacritty and xterm.js differ by design (rows added at
the bottom are pulled from the scrollback by alacritty, blank in xterm.js when the cursor is above
the last row; an erase from column 0 ends a wrapped row in xterm.js only). The test compares the
viewport, verdicts and cells everywhere but `GROW_WINDOW` (4 KB) after each growing resize, where
the viewport re-converges, and pins the scrollback divergence after a grow. The Rust test `committed_frame_fixtures_still_match_the_model` rebuilds every
fixture from its capture (`screen_model::replay`), so a model change cannot leave them stale.
In `read` the model answers the terminal's queries (DA1 / DA2, DSR / CPR, DECRQM, OSC 10/11/12/4)
in xterm.js 5.5's exact words (`xterm_answer`) from the PTY reader, through the query ledger; the
start-up responder's CPR / DA and the hidden xterm's answers (`write_session` drops them,
`pty::webview_answer_dropped`) stand down while the model lives, so each query gets one answer.
DECXCPR (`CSI ? 6 n`) and DECRQSS have no vte handler: the hidden xterm stays their answerer.
A CPR is cut at its query so a pending wrap reads as xterm.js reads it (the column past the last),
and DECRQM 47 / 1047 report the model's alt screen. Answers are queued under the model's lock (in
order) and written by a per-session thread holding only the writer lock (the ledger is released
first).
A pane polls `screen_model_status` every 2 s and goes back to its hidden xterm (logged once) when
its channel was dropped or the model panicked; a panicked model hands the answering back too.
The emulator's parity with @xterm/headless over the raw captures: `scripts/vt-parity.mjs` (build
`cargo build --example vt_parity_dump` first; it also checks the model's row strings).
The session-end log line `screen model <session>: fed ... bytes ...` gives its cost.

**Resize order (B445).** A resize makes the PTY's side redraw for the new size (on Windows ConPTY
starts it with `ESC[2J`, then places rows with relative moves). That redraw must reach grids that
already have the new size: parsed on the old grid it stacks rows on the last line, and a
differential renderer never repaints a cell it thinks is right, so the pane stayed garbled until
the next resize (MEASURED on Claude Code 2.1.316, `tests/fixtures/pty-screens/real-resize-*.raw`).
`pty_resize` therefore resizes the screen model and emits `pty-size` BEFORE `master.resize`
(`resize_in_order`; the tmux window follows last). The `pty-size` event and the `session:` bytes
go through the same event queue to the webview, so the hidden xterm resizes before the redraw's
bytes arrive; the visible xterm resizes itself 200 ms before it calls `pty_resize`. Output drawn
for the OLD size that is still in flight lands on the new grid: the redraw follows it in the same
stream and starts with a clear, so that case heals itself (the reverse did not). If the PTY
refuses the size, the grids go back to the size it kept.

## Workspace trust — answered by the launcher only in the audit build (s829)

In a normal build the trust dialog is shown as a card and the user answers it (a cloned folder's
hooks must not run without that answer); only the audit build, which works in throwaway test
folders, answers it by itself as described below.

Spawning into a directory with no `~/.claude.json` entry parks the TUI on Claude Code's workspace-trust
dialog before a single transcript line exists. The spawn responder answers it automatically, which makes
this the most dangerous byte the launcher writes: whatever is focused gets submitted.

**Measured on CC 2.1.269 (live PTY capture, 200x50, macOS, 2026-09-12)** — screen lines after resolving
the column moves (CC writes each word at an absolute column with `ESC[<n>G`, so the RAW stream never
contains a whole sentence; only an emulator's screen does):

```
 Accessing workspace:
 <path>
 Quick safety check: Is this a project you created or one you trust? (...)
 Claude Code'll be able to read, edit, and execute files here.
 Security guide
 ❯ No, exit
   Yes, I trust this folder
 Enter to confirm · Esc to cancel
```

Three things changed from the build the original guard was written against, and all three matter:

1. **The question text shares no phrase** with the older wording (`Do you trust the files in this
   folder?`) — the detector matched only by accident, through the words inside the affirmative OPTION.
2. **The rows are UNNUMBERED** (no `1.` / `2.`), so a gate requiring a selector glyph or an index could
   not see the non-selected row at all → `looks_like_trust_prompt` was effectively DEAD, and the spawn
   hung on a dialog the launcher could see (the s703 "trust dialog stalls a spawn silently" symptom).
3. **The caret defaults to `No, exit`, and the order is reversed.** A bare `\r` therefore answers EXIT.
   Verified: a CR ended the child (the next write failed with EIO); `ESC[B` then `\r` was accepted and the
   session continued to its prompt.

**The rule:** never write a fixed key for this dialog. `pty_transcript::trust_prompt_drive` reads the
caret off the screen and returns the RELATIVE move (`Confirm` or `MoveDownThenConfirm(n)`); when the
selection is unreadable, or there is more than one caret, or the affirmative row sits above the caret, it
returns `None` and the responder writes NOTHING and logs a WARN. A visible hang (plus the 30s
`not_ready_warning`) is the correct failure mode; a guessed keystroke is not.

The footer is `Enter to confirm · Esc to cancel`, which does NOT match the AUQ `FOOTER_RE` — so the AUQ
parser cannot and must not pick this dialog up. It is its own shape, with its own drive.

**Open (owner's call, not a worker's):** whether the launcher should keep answering trust automatically or
render it as a two-choice card and let the operator decide. That is a consent decision, recorded as an open
question since s703; the code's existing intent (auto-confirm at spawn) was fixed, not changed.

## tmux host — sessions that survive the launcher closing (T1753, `pty_host: tmux`)

**Default: unchanged.** `pty_host` absent or `direct` → `claude` is a child of the launcher's own
PTY, exactly as everything above describes. Everything in this section happens only when
`agents-config.yaml` carries `pty_host: tmux` at the top level AND a `tmux` binary is on `PATH`.

**Why.** Measured (s835, `ps -axo pid,ppid`): one `claude` process per session, child of the
launcher's PTY, with every dispatched subagent running INSIDE it. Closing the launcher — or its own
"Rebuild & update" — ends that process mid-step, which is exactly the hours-long unattended use the
launcher exists for.

**The shape.** `claude` runs in a detached tmux session; the launcher's PTY runs
`tmux attach-session` and is therefore only a VIEWER. Closing the launcher kills the client, not the
session.

```
tmux -L claude-launcher -f ~/.claude-launcher/tmux.conf \
     new-session -d -s lc-<session-uuid> -x 200 -y 50 -c <cwd> \
     -- /usr/bin/env -i <the plan's env> TERM=xterm-256color <claude argv>
tmux -L claude-launcher -f ~/.claude-launcher/tmux.conf attach-session -t lc-<session-uuid>
```

- **One argv, two hosts.** The claude argv/env comes from `build_claude_spawn` — the same pure
  builder the direct host uses (fence ①, the `-p` ban, lives there). The tmux host WRAPS that plan;
  it never composes a second one.
- **`env -i`.** A tmux server outlives the launcher, so its session environment may have been
  inherited hours ago by whichever process started it. `env -i` makes the pane's environment exactly
  the plan's — which is also how the CC-nesting scrub (T1415) keeps holding on this path. `TERM` is
  forced last because `env -i` would otherwise wipe what tmux sets, and the ATTACH CLIENT gets
  `TERM` too: a launcher that inherited `TERM=dumb`, or none, makes tmux refuse to attach at all
  ("open terminal failed: terminal does not support clear") and the session would be alive and
  invisible.
- **Dedicated socket + launcher-written config.** `-L claude-launcher` keeps launcher sessions out
  of the user's own tmux, and `-f` REPLACES `~/.tmux.conf`, so no dotfile can change the geometry or
  add a status bar. The config is rewritten on every spawn (`tmux_host::TMUX_CONF`):
  `window-size manual`, `aggressive-resize off`, `status off`, `escape-time 0`, `mouse off`,
  `default-terminal xterm-256color`, `history-limit 50000`, `remain-on-exit off`,
  `destroy-unattached off`, `exit-empty off`.
- **Geometry — the parsers win.** The window is created at 200x50, the grid the hidden xterm and its
  AUQ / permission / statusline parsers assume (§ Interactive prompts). `window-size manual` means an
  attaching client of any size does not move it; when the launcher resizes its real PTY, `pty_resize`
  resizes the tmux window to the SAME grid, and re-attaching puts the window back on the grid the
  freshly opened PTY has. Measured
  (`window_geometry_is_pinned_and_follows_only_the_launcher`): `200x50` at creation · `200x50` with
  an 80x24 client attached · `120x30` after a `pty_resize` to 120x30 · `120x30` while no client is
  attached · `200x50` after re-attach.
- **Detach vs kill.** Closing the launcher WINDOW detaches (nothing in the code kills the session —
  killing the PTY child kills the client). Closing a TAB is the explicit end: `close_session` calls
  `tmux_host::kill_session_if_hosted`, a no-op on the direct host because no session by that name
  exists.
- **Re-attach + reaping.** A spawn whose `lc-<uuid>` session already exists attaches to it instead of
  creating a second one — that is the relaunch/resume path. Every spawn first reaps launcher sessions
  whose command already exited (`#{pane_dead}`), and only names starting with `lc-` are ever killed.
- **Fallback.** No tmux binary at spawn time → `effective_pty_host` degrades to `direct` and logs
  `pty_host=tmux requested but tmux host not available; using direct`. A tmux that fails to host
  (config unwritable, `new-session` refused) logs `tmux host failed (…) — using direct` and the spawn
  proceeds directly: "keep the session alive" loses to "start the session at all".

**Rollback.** Remove the `pty_host: tmux` line from `agents-config.yaml` (or set it to `direct`) and
new sessions spawn the old way immediately — no rebuild. Live tmux sessions keep running and can be
listed or killed by hand: `tmux -L claude-launcher list-sessions` / `kill-server`. To remove the code
path itself: `git revert <merge commit of T1753 batch 2>`.

**Windows.** `pty_host: tmux` on Windows finds no tmux and degrades to `direct` with the log line
above. Windows has its own detached host: § Windows session host below (`pty_host: host`).

**Evidence.** `cargo test --lib tmux_host` — argv, config, session-name and dead-session reaping are
pure unit tests; two tmux-gated tests run real sessions on a dedicated test socket and skip cleanly
when tmux is absent. The survival probe with a REAL `claude` child is `#[ignore]`d because it spends
quota: `cargo test --lib -- --ignored --nocapture tmux_survival_probe`.

## Windows session host — sessions that survive the launcher closing (T1819, `pty_host: host`)

**Default on Windows (T1819, owner s850).** `pty_host` absent, empty or unknown → `host` on Windows
(`direct` on macOS / Linux, where tmux stays opt-in). `pty_host: direct` turns it off: `claude` is
then a child of the launcher's own ConPTY, exactly as everything above describes, and the "sessions
do not survive closing the launcher" banner (T1818) shows once per launch. A defaulted host that
cannot run here falls back to direct as below, and the banner shows then too.

**Why.** Windows has no tmux, so the tmux host above cannot run there, and a `claude` that is the
launcher's child ends with an Update, a closed window or a crash (T1818). Measured before the build,
with a throwaway probe on Windows: a process
that leaves the launcher's job and owns its own ConPTY keeps its child running after the launcher
is killed, as long as it keeps reading the ConPTY output.

**The shape.** One small process per session, `claude-session-host.exe` (the crate's second
`[[bin]]`, built next to the launcher exe), owns that session's ConPTY and serves it on
`\\.\pipe\claude-launcher-host-v1-<session-uuid>`. The launcher is only a viewer:
`host_client.rs` implements portable-pty's `MasterPty` + `Child` over the pipe, so the reader,
responder, trust watchdog and writer in `spawn_session_pty` run unchanged on top of it.

- **One argv, three hosts.** The claude argv comes from `build_claude_spawn`, as on the other two
  hosts. The host receives it with the COMPLETE environment (the plan's env minus its removals,
  deduplicated case-insensitively), so a host that lives for hours carries exactly what the launcher
  decided at spawn, the CC-nesting scrub (T1415) included.
- **The spawn.** The launcher starts a trampoline (`claude-session-host --trampoline <plan.json>`)
  with `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB` (`0x01000208`); the
  trampoline starts the real host and exits. Breakaway takes the session out of the launcher's job,
  whose `KILL_ON_JOB_CLOSE` would end it with the launcher; the trampoline removes the parent link a
  process-tree kill (`taskkill /T`, Task Manager's "End process tree") would follow. After the host
  answers, the log carries `IsProcessInJob(host pid …) = …`.
- **The versioned copy.** The host runs from
  `%LOCALAPPDATA%\<launcher identifier>\session-host\bin\v1-<hash of the binary>\`, not from the
  build dir: a running exe cannot be overwritten, and the in-app Update rebuilds the one next to
  the launcher. Old copies are not swept yet.
- **Security.** The pipe's DACL names only the current user, remote clients are rejected, and every
  connection starts with a `HELLO` carrying a token from `session-host\token` in the same per-user
  dir. Another launcher identity (an audit build) has another dir and another token: it is refused,
  and a refused spawn FAILS rather than start a second `claude` on that session.
- **Terminal queries.** The host answers ConPTY's start-up cursor and device-attributes queries
  itself (the session must start with nobody attached), so on this host the launcher's own start-up
  responder stays quiet; answering again would type the reply into claude's input.
- **Detach vs kill.** Closing the launcher WINDOW, an Update or a crash detaches: `Child::kill` on
  the host pair only closes the viewer's connection. Closing a TAB is the explicit end:
  `close_session` sends the host `KILL` (`host_client::kill_if_hosted`), which ends `claude` and then
  the host. A `claude` that exits by itself is reported as `EXITED`; the host keeps the final screen
  for 60 s and leaves.
- **Re-attach.** A spawn whose session uuid already has a live host attaches to it instead of
  starting anything: the relaunch restore (it re-spawns each tab with its uuid, the same path the
  tmux host re-attaches through) and a resume of a session that never died. This holds whatever the
  key says now, so `pty_host: direct` never starts a second `claude` beside a running one. The resume
  list's liveness probe reports such a session as `kind: host` (from the pipe list) and resumes
  without the takeover confirm, because the resume attaches. The host replays the last 256 KB of
  output, and the launcher's resize on attach makes ConPTY repaint the screen.
- **Fallback.** Asked for but not available (not Windows, no `claude-session-host.exe` next to the
  launcher, or a launcher job that does not allow breakaway) → `direct`, with
  `pty_host=host requested but the session host is not available …; using direct` in the log. A spawn
  that fails with os error 5 (the job forbids breakaway), a copy or plan file that cannot be written,
  or a host that never starts → `session host not used (…) — using direct`: "keep the session alive"
  loses to "start the session at all". Each of those, and a host found inside a job, keeps the T1818
  banner on for the rest of the run.

**Rollback.** Set `pty_host: direct` at the top level of `agents-config.yaml` (removing the key
no longer does it on Windows, where unset means `host`): new sessions spawn the old way
immediately, no rebuild. Sessions still running in a host keep
running; resuming one attaches to it, closing its tab ends it, and Task Manager shows each host as
`claude-session-host.exe`. To remove the code path itself: `git revert` the T1819 H3/H4 commits.

**Evidence.** `cargo test --lib host_client` (spawn flags, the error-5 fallback decision, the
breakaway rule, the versioned copy, the token, the environment) · `cargo test --test host_client`
(the launcher-side client starts a host with a ticking child, is dropped, a NEW client re-attaches
to the SAME host pid and the ticks continue; a foreign token is refused; a breakaway spawn inside a
job that forbids it falls back and leaves nothing behind) · `cargo test --test session_host` (the
host itself) · `cargo test --lib sessions` (the platform default for an unset key; an explicit `direct` → the
spawn is unchanged whatever this machine can do). `cargo test` itself runs inside cargo's job, which forbids breakaway, so the tests
start hosts without the flag; a surviving session with a real `claude` under the parsers is the H5
end-to-end check.
