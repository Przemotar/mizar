# e2e — live probes for the launcher

Unit tests run in jsdom, which has no layout engine and no process table. Everything in this
folder exists because of a bug class those tests are *structurally* unable to see: a window that
would not close, a scroll position that drifts on its own, an orphaned child process, a permission
the app only discovers at runtime. Each probe drives the **real binary** and reads the **real
system**.

## The one command

```
pnpm e2e
```

From a clean checkout that is: `pnpm install` → `pnpm tauri build` (or `cargo build` in
`src-tauri/` for a debug binary) → `pnpm e2e`. The runner figures out what can run here and says,
per probe, either what it found or exactly why it could not run.

Every probe starts its launcher in the background (T1900): `CLAUDE_LAUNCHER_BACKGROUND_WINDOW=1`
makes the window open unfocused and off-screen, so it never pops up over your work. Pass `--show`
to a probe to watch it on screen instead.

| flag | effect |
|---|---|
| `--list` | print the plan and exit, running nothing |
| `--only <fragment>` | run just the probes whose name contains the fragment |
| `--strict` | also fail if anything was SKIPPED (for a release gate) |
| `--no-spawn` | forwarded to `smoke-mac`: skip the step that can start a real `claude` session, reported as a SKIP with its reason. The only flag this runner forwards, and it can only make a probe do LESS |
| `--selftest` | additionally run `selftest-probe.mjs`, the runner's own canary: it asserts nothing about the app, touches no binary and spends nothing, so it can prove the runner's REPORTING on any machine. `--selftest-fail` makes it fail on purpose, `--selftest-silent` makes it exit 0 printing no verdict |

**The failure path is provable, not assumed (T1714, s847).** Both halves of the runner's acceptance
were measured on Windows while the owner's own launcher was running — i.e. on the machine where
every CDP probe correctly refuses:

```
$ node e2e/run-all.mjs --only selftest --selftest        →  RESULT: 1 probe(s) passed.                       (exit 0)
$ node e2e/run-all.mjs --only selftest --selftest-fail   →  RESULT: 1 probe(s) did not pass: selftest        (exit 1)
$ node e2e/run-all.mjs --only selftest --selftest-silent →  INCONCLUSIVE  selftest … exit 0 but the probe printed no verdict line  (exit 1)
```

The third line is honesty rule 2 executing, not describing itself: a probe that exits 0 without a
verdict is a failure here.

**Exit codes:** `0` at least one probe ran and everything that ran passed · `1` something failed or
was inconclusive · `2` `--strict` and something was skipped · `3` nothing ran at all — not a
failure of the code, but not a pass either, because there is no evidence.

## What the runner refuses to do

- **Call an un-runnable probe a pass.** Wrong OS, no binary, an instance already running: each is
  a SKIP printed with the precondition and how to satisfy it.
- **Read an exit code as a verdict.** A probe that exits 0 without printing a verdict line is
  INCONCLUSIVE. (The scar: a smoke that read `pgrep`'s own argument-parsing error as "the process
  is gone" and printed PASS while the process was still running.) That rule is itself unit-tested
  — `src/lib/__tests__/e2e-runner-verdict.test.ts`.
- **Spend the owner's quota.** Probes that boot a real model session are opt-in (`--with-spawn`);
  the runner never passes it.

## Platforms — what runs where, and why

| probe | Windows | macOS | what it guards |
|---|---|---|---|
| `accept.mjs` | ✅ audit exe | ✅ audit .app | THE acceptance recipe, on both platforms (T1786): its own Tauri identity, its own port and config dir, and it stops only the pid it started — safe to run while your own launcher is open |
| `smoke.mjs` | ✅ CDP | ✖ | DOM render, model chip, pane assertions. **Refuses (exit 3) while any `claude-launcher.exe` is live**: it drives the MAIN config dir and may not stop a process it did not start — use `accept.mjs` then |
| `lifecycle-probe.mjs` | ✅ CDP | ✖ | GATE: window closes on WM_CLOSE · zero ACL denials · no orphaned `claude` |
| `scroll-probe.mjs` | ✅ CDP | ✖ | render drift after a wheel stop |
| `close-guard-probe.mjs` | ✅ CDP | ✖ | evidence collector for the close path (never a gate) |
| `coldstart-probe.mjs` | ✅ CDP, audit exe | ✖ | measurement (T1827): spawn → first paint → first clickable project row, per boot phase, median of `--runs` |
| `scroll-frames-probe.mjs` | ✅ CDP, audit exe | ✖ | measurement (T1827): rAF frame times while CDP wheel-scrolls a real transcript (`--fixture`) in one pane; boots Claude Code, spends no turn |
| `smoke-mac.mjs` | ✖ | ✅ | backend alive · T1411 occupancy guard · PTY / FENCE ① assertions from the log (`--no-spawn` drops the guard step and says so) · **DOM assertions through the UI driver channel** (transcript scroll, no horizontal overflow, composer typing, resize to 720, screenshots) when the app was started with `--audit-driver` |

**Why the split.** Tauri renders in the platform's own webview: WebView2 (Chromium) on Windows,
WKWebView on macOS. Only the former speaks the Chrome DevTools Protocol. That used to end the
story: this README said DOM-level driving was "structurally unavailable on a Mac — not a gap to be
filled, a property of the platform", and the macOS gate asserted only the backend, the process
table and the log.

**That paragraph was wrong about the conclusion, and T1751 (s832) replaces it.** CDP is indeed
unavailable; DOM-level driving is not, because the app can drive its own DOM. The launcher now ships
a flag-gated **UI driver channel** — see the next section — and `smoke-mac.mjs` uses it for exactly
the assertions the Windows CDP probes make. What remains genuinely platform-bound is the *engine*:
these events run in WKWebView, so a WKWebView-only rendering bug is still only visible on a Mac,
and a WebView2-only one only on Windows.

## The cheap drivers — what runs at a usage limit (s829)

The probes above drive the real binary. The drivers below drive the **built bundle** or files
already on disk, so they cost no model tokens and **none of them spawns a `claude` session**. That
is the point: they were built during a usage freeze, which is exactly when a gate has to be cheap.

Everything here needs `pnpm install` once; the shot drivers additionally need `pnpm build` (they
serve `dist/`, the same artifact `tauri build` embeds).

| driver | what it proves | what it needs | cost (measured on an M-series Mac) | usable at a usage limit |
|---|---|---|---|---|
| `e2e/state-shots-s829.mjs` | 14 shots of the s829 states — usage/limit chip, quota honesty (fresh/stale/absent), subagent strip + viewer + detached window, dragged pane boundary, narrow-pane chrome — plus two MEASURED assertions (`off=0px` for the pane boundary, "nothing clipped" for the narrow statusline/composer) | built `dist/` · a local Chromium-family browser · read-only access to `~/.claude/projects/…/subagents/` for real row content | ~2 min 30 s, exit 0 = every shot rendered with no pageerror and no ErrorBoundary crash | yes — replay only |
| `scripts/settings-shots-s829.mjs` | 10 shots of the rebuilt Settings screen: nav rail wide + narrow, both themes, and the hook `unknown` vs `read` states (the honesty difference: `null` = not read, an object = read) | built `dist/` · a local browser | ~45 s, exit 0 = 10/10 clean | yes — `hook_status` is replayed |
| `e2e/tui-drift-smoke.mjs` | the gate that runs **when Claude Code moves**: every captured TUI screen still parses (our side), fixture age vs the installed CLI, and CC-owned anchors looked up in the installed bundle *and* in the bundle that drew the fixture — plus the Rust workspace-trust parser (`cargo test … pty_transcript`) | the fixtures in `src/lib/tui-fixtures/` · the shipped CC executables under `~/.local/share/claude/versions/` · a Rust toolchain unless `--no-cargo` | ~6 s, exit 0 = green; `--no-cargo` SAYS the trust-dialog leg was skipped rather than counting it as covered | yes — reads only what is on disk |
| `scripts/render-audit.mjs` (`pnpm gate`) | 20 UX states render without a crash or a `pageerror`, **and** a WCAG contrast scan: a dark-theme hard-fail BLOCKS (dark is the default theme), a light-theme one warns | built `dist/` · a local browser | ~1 min, exit 0 = every state rendered · exit 1 = a crash or a dark contrast regression · exit 3 = no browser | yes — mocked Tauri IPC |
| `e2e/smoke-mac.mjs --no-spawn` | the macOS live gate minus the one step that can start a real session: backend on 127.0.0.1:1436, the log file, and the money assertions read from that log (every spawn via `spawn_session_pty`, no `-p`/`--print` — FENCE ①, the T1415 env-scrub receipt) | **the launcher running** | ~1 s, exit 0 = executed assertions held · 1 = one failed · 3 = nothing could run | yes — `--no-spawn` is exactly the usage-freeze flag; the T1411 guard is then reported UNPROVEN, never passed |
| `e2e/run-all.mjs` (`pnpm e2e`) | the plan for THIS machine, then each runnable probe, then a table; forwards `--no-spawn` and nothing else | nothing to list (`--list`); per-probe preconditions to run | <1 s when everything skips | yes with `--no-spawn`; the runner never passes `--with-spawn` |

**Two one-off measurement probes live here too, and they are not gates.**
`probe-verify-s829.mjs` (drag-ratio vs stored split, and the quota tooltip verbatim for
fresh/stale/absent) and `probe-viewer-width-s829.mjs` (subagent-viewer message count sampled at
0.5 / 1.5 / 3.0 / 5.0 s across widths and themes) print measurements and no verdict line — by
design, because each exists to stop a single observation being filed as a defect. Both need the
built bundle and a local browser; neither exits with a verdict to read.

**Browsers — no download required.** The shot drivers and `pnpm gate` all accept `--chrome <path>`
or `LC_CHROME`, and auto-detect the usual Chrome/Chromium/Edge/Brave locations. They never download
a browser; with none found they exit 3 naming both fixes (point them at a local browser, or
`npx playwright install chromium` once, ~94 MB). `playwright-core` ships no browser by design.

**Output — a driver never writes into a committed baseline.** All three shot drivers default to
`screenshots/` inside the tool, which is git-ignored: running a gate leaves `git status` clean.
`--out <dir>` moves the output; `render-audit` additionally takes `--baseline <dir>`, which only
READS the baseline and prints SAME / DIFFERS / NEW / MISSING per shot (byte-identical PNGs from the
same encoder are pixel-identical; a byte difference says nothing about its magnitude, so it is never
a verdict).

**The platform truth, plainly.** On macOS the Tauri app renders in WKWebView, which speaks no CDP —
so *no shot in this folder is a photograph of the running app*. Every one of them is the **built UI
rendered in Chromium with replayed data** behind a mocked Tauri IPC seam: identical React, identical
CSS, a different webview engine. Font rasterisation and WKWebView-only CSS bugs are outside what
these shots can settle, and any report built on them must say so. The Windows CDP probes drive the
real WebView2 binary; the macOS gate (`smoke-mac.mjs`) asserts the backend, the process table and
the log instead.

## The UI driver channel — how an audit runs on a machine somebody is using (T1751, s832)

**The rule: on the owner's machine, a smoke or an audit drives the app ONLY through this channel.
Synthetic OS input (Quartz mouse/keyboard, SendInput) is for an UNATTENDED machine, never while he
is present.** The s832 production smoke used synthetic mouse events; they work, and for the length
of the run the computer belongs to the script — he cannot type, and the cursor ends up wherever the
last click left it. That is what this channel removes.

**How it works.** The launcher already runs a localhost server on 1436 (the permission hook +
`/orchestrator/*`). Armed, it also answers `/ui/<verb>`: the Rust half hands the command to the
webview over a Tauri event, the frontend bridge turns it into a real DOM event on a real element,
and the answer travels back the same way. No CDP, no OS input, no focus steal — the window may sit
behind other windows the whole time.

**Two gates, both off by default.** The process must have been started with `--audit-driver` or
`LC_AUDIT_DRIVER=1`; the frontend bridge attaches only after asking the Rust side and being told
`true`. In a normal launch `/ui/*` answers `403 UI_DRIVER_DISABLED` and the app has no driver
surface at all.

```
LC_AUDIT_DRIVER=1 open -a "Mizar"        # arm it (or pass --audit-driver)
node e2e/smoke-mac.mjs --no-spawn                  # the gate now includes the DOM step
```

| verb | body | answers |
|---|---|---|
| `health` | — | `{driver:"armed", verbs:[…]}` or `403 UI_DRIVER_DISABLED` |
| `eval` | `{expression}` | `value`: one JavaScript expression run in the page, a promise waited for (the page's own `eval` is closed by its content policy) |
| `query` | `{selector, nth?}` | `text`, `rect`, `visible`, `matches`, and the scroll geometry (`scrollWidth`/`clientWidth` settle the horizontal-overflow class); an input or textarea also answers its `value`; with `nth` (0 the first, -1 the last) one of several matches and its `path`, a selector for the next verb |
| `paste` | `{selector, imageBase64, mime?}` | an image pasted into the element (a `paste` event whose `clipboardData` holds the file); `handled` = the app took it (called `preventDefault`) |
| `click` | `{selector, force?}` | the element it clicked, after the sequence a real mouse click makes at its centre (pointerover/enter, mouseover/enter, pointerdown, mousedown, focus, pointerup, mouseup, click; `button: 0`, `pointerType: "mouse"`): a pane activates and a Radix menu opens, both on pointerdown. A cancelled pointerdown drops mousedown/mouseup and the focus move, as in a browser; a press on plain content blurs the focused element. Refused by name: `DISABLED:`, `NOT_VISIBLE:` (hidden, no box, off the viewport after a scroll into view), `OCCLUDED:<selector> by <element>` (another element at the centre), `DETACHED_ON_POINTERDOWN:` (the press removed it). `force: true` skips the visibility / hit test |
| `type` | `{selector, text}` | the value left behind (native setter + `input`, so React-controlled inputs update) |
| `key` | `{key, modifiers[], selector?}` | keydown+keyup; no selector = the focused element |
| `scroll` | `{selector, dy}` | the position reached + the geometry |
| `resize` | `{w, h}` | the OS window's resulting outer size (Rust half — a webview cannot resize its own window) |
| `traffic-lights` | `{label?}` | macOS: the window's native buttons read off its NSWindow on the main thread - `buttons[]` (`close`, `miniaturize`, `zoom`: `frame {x,y,w,h}` in window-content points, origin top-left like CSS px, `centre_y`, `hidden`), `title_bar_height`, `title_bar_container_height`, `window_frame` (screen points, AppKit origin), `content_size`, `fullscreen`, and `check {verdict: pass\|fail\|skipped, expected_centre_y, tolerance, problems[]}`: every centre within 0.5 pt of the header line `traffic_lights.rs` aims for (B154 / B165 / B326); full screen and non-main windows are `skipped`, never a pass. Elsewhere `501 NOT_ON_THIS_PLATFORM`. Client: `trafficLights()` + `lightsVerdict()`; `smoke-mac.mjs` asserts it (B349) |
| `screenshot` | `{out, window_id}` or `{out, source: "webview"}` | bytes written; macOS only. `window_id` (a CGWindowID of THIS app's window, resolved by pid: `qa-driver.mjs` `windowIdForPid`) = `screencapture -x -o -l <id>`, the window even behind others; an id of another process's window is refused `400 FOREIGN_WINDOW`. `source: "webview"` = the web view's own snapshot (page only, no title bar, no Screen Recording). Neither = `400 SCREEN_REGION_REFUSED`: a screen-region shot would photograph whatever is on top of the window (B341) |

**Three field notes from the first live run (s832), because they will bite the next caller too.**
`resize` used to answer before the window manager had resized anything (it polls now).
`screencapture` is a PER-PROCESS privilege: the probe can photograph the launcher's window while the
launcher itself cannot, so the smoke falls back to capturing it and says which process did. And a
window captured while the app is in the background (or the screen is locked) comes back as one flat
colour - the smoke samples pixels and refuses to call that a pass.

**Nothing here reports a success it did not observe.** An unmatched selector is
`NOT_FOUND:<selector>`, a bad one `BAD_SELECTOR:<selector>`, a webview that never answered
`NO_UI_RESPONSE`, an unimplemented platform path `NOT_IMPLEMENTED:<reason>`. `smoke-mac.mjs` carries
its own positive plant — it asks for an element that will never exist and FAILS the run if that
comes back ok — and reads the cursor position through Quartz before and after the whole DOM step:
if it moved, the run used OS input somewhere and the channel's purpose was defeated.

The DOM half (`src/lib/ui-driver.ts`) is pure and unit-tested in jsdom
(`src/lib/__tests__/ui-driver.test.ts`, 13 tests); the flag gate is unit-tested in Rust
(`src-tauri/src/ui_driver.rs`, including the negative plant that an ordinary launch does not arm it).

## The CDP pattern (Windows)

Tauri has no CDP switch; WebView2 takes one through an environment variable, which is why every
CDP probe spawns the binary itself rather than attaching to a running one:

```js
spawn(EXE, [], {
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      "--remote-debugging-port=9222 --disable-backgrounding-occluded-windows --disable-renderer-backgrounding",
    WEBVIEW2_USER_DATA_FOLDER: join(process.env.TEMP, "wv2-launcher-probe-9222"),
  },
});
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const page = browser.contexts()[0].pages()[0];
```

The two `--disable-*` flags matter: without them the webview throttles timers when the window is
not focused, and a probe that measures render timing then measures the throttle instead. The
per-port user-data folder keeps concurrent probes from fighting over one profile.

## The e2e seam (`lc-probe-stream-line`)

Building a realistic transcript used to be impossible from outside: the only entry point was
`lc-local-user-msg`, the optimistic *user* bubble, so probe fixtures contained no assistant text,
no streamed reply, and no tool rows — the tall, late-measuring components the render bugs come from.

`StreamView` therefore listens for `lc-probe-stream-line` and pushes the raw stream-json line it
carries through the **same** `parseStreamLine` → `handleEvent` path the real transport uses. No
parallel render path, so a probe failure is a real failure.

It is gated twice and neither gate is reachable by a user: nothing in the app dispatches the event,
and the handler refuses unless `window.__LC_E2E__ === true`, which only a CDP `evaluate` can set.
The gate is deliberately *not* `import.meta.env.DEV` — the probes drive the release binary, where
that is false.

```js
await page.evaluate(() => { window.__LC_E2E__ = true; });
await page.evaluate((sid) => {
  window.dispatchEvent(new CustomEvent("lc-probe-stream-line", {
    detail: { sessionId: sid, line: JSON.stringify({
      type: "assistant",
      message: { role: "assistant", content: [{ type: "text", text: "…" }] },
    }) },
  }));
}, sessionId);
```

## Regression suite

### Acceptance with a real send (`resume-composer --with-send`)

`run-all.mjs` forwards no flags except `--no-spawn`, so the with-send step must be run on the probe itself, against a running AUDIT instance:

```bash
CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=true LC_HOOK_PORT=1446 "<audit>.app/Contents/MacOS/claude-launcher" --audit-driver &
TOK=$(cat "$HOME/Library/Application Support/com.ptarkowski.mizar-audit/control-token-1446")   # written a few seconds after start
LC_CONTROL_TOKEN="$TOK" LC_HOOK_PORT=1446 node e2e/resume-composer-probe.mjs --with-send --dir <a trusted project dir with no CLAUDE.md import dialogs>
```

The probe reads the token from the MAIN app's config dir unless `LC_CONTROL_TOKEN` is set; a directory that still shows a folder-trust or import dialog stops the boot before a composer exists (the probe reports it); the send step needs a live pane in the instance (spawn one first). Without all three the step is SKIPPED, and a SKIP is not a PASS.

### A FRESH throwaway dir and Claude Code's start-up question (s844, L13 point 3)

`pnpm accept` makes a NEW project dir per run (the probe identifies the session by the newest
`.jsonl` in it), and under CC 2.1.273 a new dir ALWAYS gets the workspace-trust dialog. Measured on
2026-09-16 under a bare PTY: the dialog is painted **0.22 s** after spawn, its caret defaults to
**"No, exit"**, and the affirmative row is one row below. The capture is shipped as
`src-tauri/tests/fixtures/pty-screens/trust-dialog-2.1.273.txt`, and
`pty_transcript::tests::the_2_1_273_fresh_dir_trust_dialog_is_read_and_driven` proves the launcher
reads it and drives it to `MoveDownThenConfirm(1)`.

So the launcher answers the dialog itself — the recipe just used to type before it had. It waited for
the composer ELEMENT (rendered while the dialog is still up), typed once, got the launcher's correct
refusal (`session not started: Claude Code is waiting for an answer to its own start-up question`)
and then sat out a 90 s wait for a transcript that could not exist (s844 22:05, two red runs).

The recipe now RETRIES the priming send while — and only while — the pane says that question is what
stopped it (`e2e/startup-question.mjs`, policy unit-tested in `e2e/startup-question.s844.test.mjs`),
and prints a `start-up question answered (fresh dir)` step naming the attempt it landed on. Three
things this deliberately does NOT do:

- it does not weaken the launcher's guard (that guard is what stops a blind CR from picking
  "No, exit" and killing the session — s829);
- it does not pre-trust the dir in `~/.claude.json`. Trusting a folder is the owner's click
  (`src/lib/pty-auq.ts`), and a hand-trusted dir is the FALSE ZERO of this whole recipe: a green run
  that proved nothing about a fresh install;
- it does not drop the fresh-dir rule (`--dir <trusted dir>` still exists for a quick local run, and
  it is the shape that hides this class).

### A two-question AskUserQuestion, answered from the card (`auq-submit-probe.mjs`, s842)

The step that decides whether the launcher can host an interactive session at all: an
`AskUserQuestion` with TWO questions, answered and **submitted from the card**, with no terminal
open next to it. The verdict is not the card's appearance — it is the `tool_result` in Claude Code's
own transcript carrying both answers.

```bash
node e2e/auq-submit-probe.mjs --port 1446 --dir <the audit session's project dir>
# or, as part of the recipe (one extra model turn):
pnpm accept --auq
```

It needs a running AUDIT instance with a live PTY session whose composer is reachable; each missing
precondition is a SKIP naming what is missing. It spends ONE model turn.

**Which PTY host it runs on (s842).** `pnpm accept --pty-host tmux` writes `pty_host: tmux` into the
audit instance's own `agents-config.yaml` before starting it, so the same recipe can be measured on
either host; the recipe prints the host it used as a step. Batch 10 measured the AUQ card end to end
on the direct host only, and under tmux the attach triggers a full redraw — the host that masks the
backlog-replay class rather than the one that exposes it.

Two dumps ride along, because "the card looked right" has been wrong before:

- the hidden parser buffer's screen, through the app's own `Ctrl+Shift+B` path
  (`~/.claude-launcher/captures/`), and
- the **raw PTY bytes**, before anything interprets them, when the launcher was started with
  `LC_PTY_RAW_DUMP=<dir>` (`pty::raw_tap`; off and free otherwise). That tap is what settled the
  grid question in s842 — the CLI's own box rules measure exactly 200 columns, which is the grid the
  launcher gives it, so the batch-8 "PTY-grid vs emulator-grid mismatch" hypothesis is disproved.
  The real cause was that the parser buffer never replayed the session backlog; see
  `src/components/PtyLiveStatus.tsx`.

These probes start a real application and can touch the process table, so nothing runs them by
default. Run them by hand (`node e2e/run-all.mjs`) or from your own regression script.
