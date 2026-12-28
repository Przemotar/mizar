# Developing Mizar

How to build, run, test and release Mizar from source, how it drives Claude Code, and how the
codebase keeps itself honest. The user-facing introduction and install guide is `README.md`.

**Stack:** Tauri 2.10 · React 19 · TypeScript 6 · Tailwind 4 · Zustand 5 · xterm.js 5 · CodeMirror 6
· Rust backend with `portable-pty`. Five review states, with the exact clicks that reach each one,
are in [`STATES.md`](STATES.md); screenshots in [`screenshots/`](screenshots).

**Names you will meet.** The product was called Coorbit before 0.2 and Claude Launcher before
that; the code still carries the internal name `claude-launcher` (the binary, the npm package, the
tmux socket, the updater key file), and the macOS local signing identity keeps the name
`Coorbit Local` so existing privacy grants survive. References such as `B123`, `s842` or `T1786` in
these notes and in code comments point to the maintainer's private tracker; the text around them
says what they are about.

---

## What a contribution looks like

Review time is what runs out here, not code. These rules keep a pull request reviewable:

- **Bug fixes first.** A new feature, a new setting or a redesign starts as an issue (the "Idea"
  template); open its pull request once the issue says yes.
- **One problem per pull request.** No drive-by refactors, renames or reformatting beside the fix.
- **Evidence in the pull request:** a test that fails before the fix and passes after it, or for
  something you see, a gate state (`scripts/gate/states/`) with its screenshots before and after,
  at a narrow pane and in both themes; for speed or memory, the numbers before and after and how
  they were measured. A fix with no evidence waits.
- **Run the checks yourself.** `pnpm verify` and `pnpm build && pnpm gate --changed` on your machine,
  and say in the pull request what you ran and on which OS. CI (`.github/workflows/ci.yml`) runs the
  same checks on Windows on every push to `main` and every pull request, and on macOS every night `main` has changed. Mizar runs on Windows and macOS: a change that is platform-specific says
  how it behaves on the other one.
- **At most two open pull requests per person.** More are closed with a note; reopen one when an
  earlier one is merged or closed.
- **Written with an agent?** Welcome, under the same rules; say so, and answer the review yourself.
- **Security problems** go privately, as [`SECURITY.md`](SECURITY.md) says, never in an issue.

An accepted change is merged here, with you as its author, and ships in the next release.

## Quickstart

**Prerequisites:** Node 22+ (developed on 25.9), pnpm 10, Rust stable (crate sets
`rust-version = 1.77.2`), and the `claude` CLI on `PATH` — the app hosts it, it does not bundle it.
Windows / macOS / Linux: `portable-pty` uses ConPTY on Windows and openpty elsewhere.

**On Windows, also:** the Microsoft C++ Build Tools ("Desktop development with C++" workload, the
MSVC linker Rust needs) and the WebView2 Runtime (already present on current Windows 10/11): the
standard Tauri prerequisites. pnpm comes with Node: `corepack enable` once gives you the exact
version `package.json` pins in `packageManager`. Every fenced command in this file is **bash**:
run them from Git Bash. In PowerShell, `a && b` needs PowerShell 7 (5.1 rejects it) and
`NAME=value cmd` becomes `$env:NAME = "value"; cmd`.

**Windows and a deep folder.** Rust's build writes paths far below `src-tauri/target/`; in a deeply
nested checkout (a git worktree inside another project, say) the MSVC linker fails with `LNK1104:
cannot open file`. Clone to a short path such as `C:\src\mizar`, or point the build at a
short folder: `CARGO_TARGET_DIR=C:/t/cl cargo build` (bash; PowerShell: `$env:CARGO_TARGET_DIR =
"C:\t\cl"`). Turning on Windows long paths (`LongPathsEnabled`) alone does not help the linker.

**On Linux, also:** the WebKitGTK and build packages Tauri 2 needs. On Debian / Ubuntu:
`sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev
libayatana-appindicator3-dev librsvg2-dev`. Other distributions: the list per distribution is on
[Tauri's prerequisites page](https://v2.tauri.app/start/prerequisites/).

**On macOS, also:** the Xcode Command Line Tools (`xcode-select --install`).

**Optional: `tmux` (macOS / Linux).** With it installed and `pty_host: tmux` set at the top level of
`agents-config.yaml`, each session's `claude` runs in a detached tmux session and the app only
attaches to it — closing the launcher, or rebuilding it, then leaves the session and its subagents
running, and reopening re-attaches to the same screen. Off by default; without tmux the app spawns
`claude` directly, which is the behaviour every other section describes, and says so in the log
(Windows has its own host, below). To turn it off: delete that one config line — no rebuild. How it works, what it pins and
how to roll it back: [`docs/PTY_TRANSPORT.md § tmux host`](docs/PTY_TRANSPORT.md).

**The session host (Windows, on by default).** On Windows each session's `claude` runs in its own
detached `claude-session-host.exe` (built by `cargo build` next to the launcher exe; nothing else to
install) and the app attaches to it over a named pipe: closing or updating the launcher leaves the
session running, reopening re-attaches, closing a tab ends it. This is what a config without a
`pty_host` key gets (`pty_host: host` says the same explicitly). Without the host binary, or when the
launcher's own job forbids a child to leave it, the app spawns `claude` directly and says so in the
log. To turn it off: set `pty_host: direct` at the top level of `agents-config.yaml`. Details and
rollback: [`docs/PTY_TRANSPORT.md § Windows session host`](docs/PTY_TRANSPORT.md).

**Remote Control (opt-in).** With `remote_control: true` at the top level of `agents-config.yaml`,
every interactive session the launcher starts or resumes runs with Claude Code's
`--remote-control <project>`, so it shows in claude.ai/code and the Claude phone app like a session
started from a terminal (it needs a claude.ai login). Unset = off. It was on by default up to
0.1.69: an install that already had a config when it updated got `remote_control: true` written
into it once, so it keeps working as before (`false` turns it off).

```bash
pnpm install --frozen-lockfile          # exactly the lockfile, as CI installs it
cd src-tauri && cargo build && cd ..   # do this FIRST — see the note below (binaries land in src-tauri/target/debug/)
pnpm tauri:dev                          # hot-reload dev shell
pnpm tauri:build                        # desktop bundle (exe + NSIS setup on Windows)
```

**Run it.** `pnpm tauri:dev` opens a dev window with hot reload. After `pnpm tauri:build`, start
`src-tauri/target/release/claude-launcher(.exe)`, or install from the bundle under
`src-tauri/target/release/bundle/` (the NSIS `-setup.exe` on Windows, the `.app` on macOS). The Windows
setup is per-user: no administrator rights, no UAC prompt. The debug binary
from a plain `cargo build` has no frontend inside it: it loads the dev server, so it shows a blank
window unless `pnpm dev` is running. For a self-contained debug build use
`pnpm tauri build --debug --no-bundle` (output in `src-tauri/target/debug/`).
DevTools (F12, right-click > Inspect) open in debug builds only; a release build gets them with
`pnpm tauri build --features devtools` (never in a shipped copy).

**A stable signature on macOS (optional).** A build without a certificate is signed ad-hoc, which
macOS treats as a new app every time: folder and privacy grants are asked for again after each
update. With a code-signing identity named `Coorbit Local` (the pre-0.2 name, kept) in the login keychain, the in-app rebuild
signs with it (it sets `APPLE_SIGNING_IDENTITY`; one you set yourself wins), and the grants survive
rebuilds. For a manual build, pass the same variable. One way to create it (the trust step asks for
your password):

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=Coorbit Local" \
  -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=critical,codeSigning" \
  -keyout key.pem -out cert.pem
openssl pkcs12 -export -legacy -inkey key.pem -in cert.pem -name "Coorbit Local" -out cs.p12 -passout pass:tmp
security import cs.p12 -k ~/Library/Keychains/login.keychain-db -P tmp -T /usr/bin/codesign
security add-trusted-cert -r trustRoot -p codeSign -k ~/Library/Keychains/login.keychain-db cert.pem
rm key.pem cs.p12                       # the key now lives in the keychain only
security find-identity -v -p codesigning   # lists "Coorbit Local"
```

Only one copy per app identifier runs at a time: starting the same build again hands its arguments
to the running window and exits. To run a second copy next to it, see
[Auditing a second instance](#auditing-a-second-instance-isolated-next-to-a-running-one).

**Why `cargo build` first.** Tauri's build script generates `src-tauri/gen/schemas/`, and one
frontend test asserts the ACL manifest that lands there (it is how the app avoids shipping a
permission gap that only fails at runtime). On a checkout that has never built Rust that test skips
itself with a stated reason — so `pnpm test` is green either way — but the check only really runs
after a build. The Rust build is also the long pole; get it out of the way first.

**Projects.** The project list is this launcher's own `agents-config.yaml` (in its app config
folder; the log names the path). A fresh install starts empty: add a project from the app's
empty state. Every project is renamed, recoloured, reordered, hidden and removed in the app
(Project settings). A relative project path resolves against the **Projects root** in Settings >
New sessions (stored per launcher identity, never shared with another copy on the machine).

---

## Using it

- **Add a project:** sidebar → *Add project…* (a folder path, a GitHub URL or `owner/name`; with the
  GitHub CLI signed in it also lists your repositories and clones one into the projects root, and a
  repository already cloned is matched by its git origin, never cloned twice) or *New empty project*
  (creates `~/claude-projects/<name>`, or the folder set in Settings). Saved to this identity's
  `agents-config.yaml` in the app config folder (the log names the path).
- **Start a session:** click the project row (or its card in the empty state).
- **Resume:** click a row under *Recent sessions* in the sidebar - it works after quitting the app.
- **Model and effort for new sessions:** whatever Claude Code's own settings say for that folder
  (`.claude/settings.json` in the project, then `~/.claude/settings.json`); hover a project to see
  what it starts on. The launcher has no global default of its own.
- **Model or effort of a live session:** click it in the pane's status line. Claude Code also saves
  that choice as its GLOBAL default in `~/.claude/settings.json`, which every Claude Code session on
  the machine reads - including ones this launcher never started.

Two more things the launcher does to Claude Code's own files, so nobody finds them by surprise:
- **Workspace trust.** Claude Code asks whether to trust a folder the first time a session starts
  there; Mizar shows that question as a card and you answer it (a folder's hooks do not run before
  you do). Only the audit build answers it by itself, for its own throwaway test folders (details:
  `docs/PTY_TRANSPORT.md § Workspace trust`).
- **Permission mode.** New sessions follow each project's Claude Code settings
  (`permissions.defaultMode`; unset = Claude asks before running tools). The first chip above the
  project list switches every new session to `--dangerously-skip-permissions` (`skip`) and back
  (`project`); see [Security](#security-what-a-session-is-allowed-to-do-and-who-can-start-one).

## How it drives Claude (PTY transport)

Every session runs on the PTY transport (B264 removed the old `-p` / stream-json one):

- **off-`-p` PTY** — spawns the *interactive* `claude` under a PTY. A hidden, full
  xterm.js emulator (sized to the PTY) answers the terminal capability queries so Claude renders at
  full FPS; the launcher reads the live status line (verb · elapsed · tokens · effort) straight out
  of that buffer, and message content comes from the transcript JSONL. It is the full interactive
  Claude Code, so it can surface interactive `AskUserQuestion` menus and permission prompts inline. Detail: [`docs/PTY_TRANSPORT.md`](docs/PTY_TRANSPORT.md).

## Update from the stale-build banner

The app is built from the checkout it lives in, so the app bar answers two different questions with
two different chips: `✓` / `⟳ update +N` = is this BUILD behind my code, and `⚠ pull blocked` = the
rebuild would stop before it started, because the `git pull --ff-only` it begins with cannot
fast-forward (a rebuild cannot fix that one — only resolving the branch can). A `?` means the check
could not run at all (a build made in an unmerged worktree, no git) — it is never read as "current".

Clicking `⟳ update +N` opens a panel: **Rebuild & update** builds the launcher from that checkout with
the transcript streaming into the panel, then swaps the running install and restarts. Nothing is
deleted — the old app is renamed to `<name>.old`, and a marker written before the swap turns "the new
build never reached a working UI" into a `↺ rollback?` pill on the next start instead of a puzzle. A
failed build leaves the tail plus **Open build log** (full transcript under the app data dir).

**On Windows** a running `.exe` cannot be overwritten, so the running one is renamed aside before the
build and put back if the build fails; the build still streams into the panel with the app open. Only
the restart differs: the app exits and a small detached script starts the new exe in a visible
console window, so a failed start is on screen (`rebuild.rs`, `self_update.rs`). On every platform the
app asks before a restart interrupts a pane that is still mid-turn.

Which checkout gets built is resolved from the project list: the one whose working dir holds the
launcher's source AND the running binary (its build output under `src-tauri/target`), so a folder
that only looks like the source (anyone's repository can) is never built and started. Pin it
explicitly with `launcher: { source_agent: <agent-id> }` in `agents-config.yaml` when more than one
checkout carries the source, or when the binary runs from somewhere else.

## Release updates (installed copies)

Settings > Updates checks an update feed for a newer signed release, shows its notes and installs it
(on Windows the app exits and hands over to the installer, which is asked to restart it). Every download is verified against the
public key in `tauri.conf.json` (`plugins.updater.pubkey`); one that does not match is refused and
nothing is installed. The automatic check (a few seconds after start, then every 6 hours) is on by
default and has a switch in the same place. A build with an empty key or no feed address says the
channel is not configured; it never reads as "up to date". For a test against a local feed, set
`LC_UPDATE_ENDPOINT=<url of a latest.json>`: it changes where the app looks, not which key it trusts.

**Building a release's installers (maintainer).** The installers carry no paid certificate (Windows
SmartScreen and macOS Gatekeeper ask once). For one version:

- **Windows, on the maintainer's machine:** `pnpm release:bundle` builds the installer in
  `src-tauri/target/installer` (never the `target/release` a running launcher was started from), signs
  the update artifact with the updater key and writes `release/<version>/latest.json`.
- **macOS, on GitHub:** the `mac-installer` workflow, started by hand on the version's tag, builds one
  app for Apple silicon and Intel, signs it with the project's own certificate ("Mizar Release",
  self-signed, the same for every version, so macOS keeps what the user allowed across updates),
  starts it on both processors (`scripts/mac-installer-check.mjs`) and keeps the `.dmg` and the update
  file as its artifact. On a Mac, `pnpm release:bundle` builds the same two files; it needs both Rust
  targets and `APPLE_SIGNING_IDENTITY`.
- **The Mac's update is signed where the key is:** `node scripts/release-mac.mjs <dir with the two
  files>` signs it and adds macOS to `latest.json`.

The updater key is read from `TAURI_SIGNING_PRIVATE_KEY` (+ `_PASSWORD`), else from
`~/.tauri/claude-launcher-updater.key` (+ `.key.password`); it never enters the repository or GitHub, and
losing it means installed copies can never take another update - keep a backup. Download addresses
come from `release.config.json` (`repo`, the public repository) or `--base-url`; then upload the
files and `latest.json` to that release. `plugins.updater.endpoints` in `tauri.conf.json` names the
feed (the public repository's `releases/latest/download/latest.json`).

**The beta channel (B630).** Settings > Updates > Channel: Stable (the default) or Beta, which a user
opts into. A copy on Beta reads the beta feed beside the stable one and takes the newer version
(semver: `0.2.1` passes `0.2.1-beta.3`, which passes `0.2.0`); a stable copy never reads it. The beta
feed is the public repository's moving `beta` release - a prerelease, so `releases/latest` stays the
stable feed: `releases/download/beta/latest.json`, derived from the stable address
(`LC_UPDATE_BETA_ENDPOINT` points a test build at a local one). A beta is cut as
`pnpm release:cut x.y.z-beta.N --title "..."`: its CHANGELOG section takes a copy of § Unreleased
(the notes stay there for the stable) and the backlog's DONE lines wait for the stable;
`pnpm release:bundle` then says to upload its files to the `vx.y.z-beta.N` prerelease and its
`latest.json` to the `beta` release. **A stable is a build a beta already ran:** once a
`vx.y.z-beta.N` tag exists, `release:cut x.y.z` refuses unless `--from-beta` names the newest of them
and HEAD's code is that tag's code (only the release files, the backlog, `*.md`, `docs/` and the
root's hidden tool folders may differ). A version with no beta (0.2.0 itself) is cut as before.
Nothing is published or run on GitHub by any of this: the uploads are the maintainer's.

**A stored format changes: copy, never convert (B630).** A format the app stores lives under a
versioned key (`lib/versioned-storage.ts`: `<base>-v<N>`). A change of its shape bumps N; the first
read of the new version copies the newest older one, migrates the copy and writes the new key, and
the old key is never written again, so a rolled-back Mizar (or a copy back on Stable after a beta)
reads its own data as it left it. The attention settings are the first (`cl-attention-v1` -> `-v2`,
B629's notification rules).

**Dead code by tool.** `pnpm knip` (config `knip.json`: the tests, `scripts/`, `e2e/` and the maintainer's design mockups, where present, are entry points; an export used in its own file is not reported) lists unused files, exports, types and dependencies. Since B269 (1) the list is empty and `pnpm knip` is a step of `release-check`: a new finding fails the suite, so a dead export is removed or un-exported in the change that orphans it.

**The suite before a release.** `pnpm release-check` runs `pnpm verify`, `pnpm knip` (dead code, B269), `cargo test --all-targets`,
`pnpm build`, the full gate (`--jobs 3`) and the perf gate (`pnpm perf-check`, `--no-perf` skips it)
one after another, stops at the first failure (a build
log with a TypeScript error counts as one even when it exits 0), prints each step's time and what it
covered, and keeps one log per step in the system temp folder. `--from <step>` resumes after a fix.

**Quick and full.** For a 0.1.x release `pnpm release-check` runs the QUICK suite: the JS checks
(lint, `tsc -b`, `test:types`, vitest, `identity:check`, `version:check`), `pnpm knip`, the Rust checks (fmt,
clippy, `cargo test --all-targets`) only when `src-tauri/` changed since the last tag, and the gate
for the areas the change reaches plus a fixed smoke set, dark theme only (a macOS light state runs
dark, so the platform stays covered) - about 8-10 minutes instead of about 23. It turns FULL by
itself when the last full run is over a week old (stamp `.release-check-full`, untracked).
B490 trimmed the quick suite without dropping an assertion: the gate's change map reads a class or
test id written as a selector in code as no name, sets aside names found in over 30 % of the areas,
and lets a `.ts` logic module pull areas only by narrow names (the scroll logic runs the areas that
measure scrolling); a light Mac state run dark that is the very state a dark one runs is left out
(`scripts/gate/twins.mjs`); the light contrast scan (warn-only) and the README shots run in the full
gate only; and `pnpm test` stamps a green whole-suite run on a clean commit (`.vitest-green`,
untracked), so the quick verify does not run vitest again on that commit.
`pnpm release-check --full` (both themes, every state, the Rust checks) runs before every minor
release and before 0.2. Before it starts, the suite waits (up to 10 minutes) for enough free memory
and disk; a gate state that fails under load is re-run alone and, if it passes, counts as green and
is named as flaky. A green run writes `.release-check-green` with the commit it checked, which
`pnpm release:cut` requires.

**Going back a release.** Install the previous release's installer from the repository's Releases
page. Releases before 0.2.0 were not public: the `Rollback` lines of their changelog entries name
tags that are not in this repository.

**The identifier change.** The app identifier names its per-user folders (the app config,
data, local data and log dirs, and the WebView's storage: layout, settings, drafts). It is
`com.ptarkowski.mizar` (the audit twin: `<identifier>-audit`). Earlier builds used
`com.tarkowski.claude-launcher` and then `com.ptarkowski.coorbit`; a newer build copies the folders
of the newest older identifier that has them, hop by hop, as described here. On its first start a B279 build copies each old folder to the new name when
the new one is not marked done yet (`src-tauri/src/identifier_migration.rs`, before any plugin or
window; done = `.migration-complete` inside the new folder): copied, never moved, so the old
folders stay as they were at the update and a build of an older tag still finds them (without what
changed since). It waits for the old WebView to let go of its folder, holds a lock next to the new
folder so two starts at once give one copy, and treats the session host's token and the WebView's
localStorage as must-haves: a copy without one stays unmarked and a later start (within a day)
completes it. Left out: lock files, the per-launch control-token files, the session host's exe
copies and spawn plans, and the WebView's caches. The log says what was copied. Session hosts the old build started keep running and re-attach (their token is copied).

---

## How this codebase stays honest

The interesting engineering here is not the widgets — it is that the app talks to another program's
TUI, which changes without notice. Four habits carry that, and they are visible in the tree:

1. **Verbatim fixtures, never remembered shapes.** Parsers for Claude Code's screens are built from
   captured buffers (`tests/fixtures/pty-buffers/`, `Ctrl+Shift+B` in a live session dumps one) and
   the tests quote them unchanged, with the version they came from. Guessing a footer or a checkbox
   glyph is how a menu silently stops being detected.
2. **Property tests where examples run out.** `src/lib/__tests__/pty-parsers.property.test.ts`
   throws arbitrary screens — box drawing, half-repainted frames, replayed conversation — at every
   screen parser. The load-bearing property is *a menu must never be invented*: a false-positive
   menu steers a live session. It found a real one (options numbered `1, 2, 2`, which a
   caret-relative click would have answered wrongly).
3. **A generated capability manifest instead of hand-copied enums.**
   `scripts/cc-capabilities.mjs` extracts effort levels, hook events and CLI flags from the
   *installed* `claude` binary into `src/generated/cc-capabilities.json`, each entry declaring how
   it is sourced (`pin` / `discover` / `hardcode`) and why. `pnpm cc:drift` re-extracts and fails on
   any difference; a companion test fails if an enum value is spelled anywhere outside
   `src/generated/`. Values that must NOT be frozen (the model list) are recorded as `discover` with
   the incident that taught it.
4. **Gates that encode past incidents.** A sync `#[tauri::command]` runs on the main thread and can
   freeze the window → `src-tauri/tests/command_threading.rs` fails on any new one, with an
   allow-list that only shrinks. A Tauri JS call with no matching permission fails silently at
   runtime → `src/__tests__/capabilities-contract.test.ts` checks the call sites against the
   capability files. Both exist because those bugs shipped once.

A periodic **parity sweep** complements them: drive a live session through every feature Claude
Code's own terminal offers, record what works / renders raw / is missing / is broken, and turn each
row into a fixture or an issue; what it changed is in [`CHANGELOG.md`](CHANGELOG.md).

## Patch release for a new Claude Code

Claude Code ships every few days and people update it the day it ships, while the screen readers
are adapted to one version, the **baseline** (`ccVersion` in
`src/generated/cc-capabilities.<version>.json`). On a newer installed version the app says so (a
banner, dismissed per version) and degrades instead of guessing: a prompt no reader recognises puts
one quiet note in its pane with **Show terminal**, which opens the session's terminal, where Claude
Code's own screen can always be answered. On the baseline the same miss is only written to the app
log (`B425: an interactive screen no reader recognised ...`). The signal and its limits:
`src/lib/unread-screen.ts`.

To catch up (maintainer):

1. Compare the versions and read Claude Code's changelog, then run `pnpm cc:drift`, the TUI drift
   test with `CC_TUI_DRIFT_BIN=1` and a live probe of the screens.
2. Re-capture what moved: a probe screen that differs from its fixture becomes
   `src/lib/tui-fixtures/<surface>-<version>.txt` with its expectation, and the reader is fixed
   against it; `pnpm cc:capabilities` moves the baseline (commit the manifest and its Rust pointer
   together).
3. Release a patch: `pnpm release-check`, then `pnpm release:cut 0.x.y --title "..." --push`, its
   `CHANGELOG.md` entry saying "Adapted to Claude Code X"; installers as in
   [Release updates](#release-updates-installed-copies).

## Tests and gates

One command: `pnpm test` (the frontend suite, vitest). The full gate is `pnpm verify`.

```bash
pnpm test                      # the one-command test: vitest --run
pnpm nightly                   # ALL of the below, one at a time, in order — the nightly regression (see under this block)
pnpm verify                    # the whole gate, in CI's order: eslint + tsc -b + the frontend suite + `cargo fmt --check` + `cargo clippy -- -D warnings` + `pnpm identity:check` (needs a Rust toolchain)
pnpm lint                      # eslint over src/, scripts/ and e2e/ — the JS/TS half of the lint gate
cd src-tauri && cargo test     # Rust suite
cd src-tauri && cargo clippy --all-targets -- -D warnings   # the Rust half of the lint gate
pnpm cc:drift                  # re-extract Claude Code's enums and diff the manifest
pnpm build && pnpm gate        # visual/UX gate — it serves dist/, so the build comes first (needs a browser, see below)
pnpm perf-check                # nine panes and the window actions (x1 and CPU x4) against this machine's baseline (see below)
pnpm send-check                # every message reaches Claude Code once: real Claude Code in the audit instance (see below)
pnpm qa:night                  # 12 cases on real Claude Code: restarts, a woken session, six panes, a take over (see below)
pnpm export:check              # every path here is whitelisted for publication, or deferred with a reason
pnpm identity:check            # no agent name, owner path or Polish text inside the files that ship
node e2e/smoke-mac.mjs --no-spawn   # macOS live smoke against a running app
node e2e/smoke.mjs                  # Windows CDP smoke (DOM-level)
```

### `pnpm send-check` — every message reaches Claude Code once

The check after any change to the send path (`src-tauri/src/sessions/write.rs`,
`src/components/pane-input/send-message.ts` and what they call) and a step of every `release-check`.
It builds the audit instance (incremental; `--no-build` skips it), then drives the cases of
`docs/qa/send/CATALOG.json` against real Claude Code with `e2e/qa-run.mjs --count-sends`: the first
message to a new session and one sent mid-turn, a pane closed with Keep running and opened again,
a long conversation resumed into a fresh attach, a slash command sent mid-turn (held to the turn's
end, B621), and a Stop right after a mid-turn message went in (never read: it comes back to the box;
timing-bound, the Stop must land within 1-3 s), and Retry under a turn that ended on a 529 (B622: the
case appends the measured API-error record to the session transcript, `append_transcript`; the retried
message counts twice). Each sent message must be in Claude Code's
transcript exactly once (a user row, the `queued_command` attachment of a mid-turn send, or a
command's `local_command` record) and show as exactly one bubble (`e2e/send-count.mjs`), unless
its step says otherwise (`expect`); any other count fails it. Steps may also check the box
(`expect_box`) and fail the case on a missed wait (`must`). A few Haiku turns, about $0.25. `--only S1,S3` runs some of them.

### `pnpm qa:night` — the shapes where faults came back

Twelve cases of `docs/qa/night/CATALOG.json` against real Claude Code in the audit instance (off screen, about 15
minutes, some 30 Haiku turns): a permission, a question, the mid-turn queue, Esc right after a send, a restart with a turn
running, a long conversation restarted, a session Claude Code stopped while Mizar was closed, six panes restarted, an
old minimized pane that must sleep through a start, the X with Undo, the X on a working pane, a take over by another
terminal. A row `{ "from": <catalogue>, "id": <case> }` borrows a case. Each case checks itself (what the pane shows,
one bubble per message, what the instance's log says); the shots and Claude Code's own screens stay in the run's
folder for a judge. `--only N1,N3` runs some, `--no-build` skips the build. The steps it added to `e2e/qa-run.mjs`:
`restart` on Windows too (`stop_between` stops the session while Mizar is closed), `open_more`, `attach_elsewhere`
(Windows), `expect_log`.

`docs/qa/attention/CATALOG.json` (B628 + B629) runs the same way (`node e2e/qa-run.mjs --catalog
docs/qa/attention/CATALOG.json --port 1447 --cdp 9334 --out <dir>`): a turn end announced only after
its grace, Settle (E) and Undo (Ctrl+Z) in the Inbox, and the in-app notice for a minimized pane. Its
steps read the page with `eval` (a script, its value logged) and `expect_eval` (a condition the page
must reach within `timeout_s`, else the case fails). The Windows toast itself (its tag, its project's
group, its removal when the pane is opened) is measured by hand:
`cargo test --lib live_toast -- --ignored` puts one real toast on screen for a moment.

`docs/qa/perf-a/CATALOG.json` (B680, same command) checks that a pane reads on change, not on a
clock: an Edit shows as `1 mod` in the status line, a finished subagent's row carries its tokens,
and 60 s at rest make under 0.5 IPC calls a second with no `git status` and no subagent read. Its
mock twin, without Claude Code: `pnpm gate --jobs 1 --states scripts/perf/idle-ipc.mjs` (six idle
panes, IPC calls per command).

### `pnpm lag` — what slows the running app

A dev run and a `pnpm build:exe` copy keep a flight recorder (`<app log dir>/flight-recorder.jsonl`,
capped and rolled; public installers carry none): IPC calls by command every 30 s, each slow IPC call,
the main thread's stalls, long frames and the script behind them, the process's memory, handles and
spawns, and a dump of the main thread when it hangs. `pnpm lag` sums the last 20 minutes of the copy
running now (`--min N` another window, `--watch` a new summary every 30 s, `--file <path>` another
copy's recorder, `--json` for a before / after). At rest the IPC figure should stay under 0.5 a second.

### `pnpm perf-check` — the perf gate with budgets

`pnpm perf-check` builds nothing: it runs `scripts/perf/nine-panes.mjs` through the gate against the
`dist/` already built (`pnpm gate --states scripts/perf/nine-panes.mjs --out <tmp>`, about 40 s) and
holds six figures to a budget: main-thread work per second with nine long-conversation panes idle
and with five of them mid-turn (CDP `TaskDuration`, ms/s), and Full window on one pane and back,
click to the second frame (ms, the median of three), each with all panes idle and with five working.
The state writes them to `<out>/perf9.json` next to its shot. Then (B395) it runs
`scripts/perf/window.mjs` the same way, once at x1 and once with the CPU slowed 4x (a weaker
machine; its figures carry the suffix `X4`), one pass each: four long-conversation panes all working,
and per action the ms from the action to the first settled frame (two rAFs): the window maximized
(1400x800 -> 2048x1112) and restored, restored after 8 s minimized, one pane's Full window and
Restore the grid, a pane to the dock and back, and a press into another pane (it becomes the active
one); written to `<out>/perfw.json`. The minimize there is the way WebView2 reports it (a resize to
0x0; the page itself stays visible), and two figures are a level, not a frame: the main thread's
ms/s while minimized (`winHiddenTaskMsPerSec`, B443) and while one pane fills the window with three
working siblings parked (`soloTaskMsPerSec`, B616). All of them are held to a budget (B395: they
were report-only until the baseline carried a noise band). The same file prints, per
action, the longest task and the main thread's busy / layout / style time in the 2 s after it
(`perfw:` lines); `PERF_CPU=4` slows the CPU, `PERFW_RUNS` sets the passes (default 3 on its own,
1 under perf-check), `PERFW_TRACE=<action prefix>` prints a timeline trace of
one action, `PERFW_LAYERS=1` the composited layers by reason (what B395 was found with).

- **Budget:** a figure fails only past +30 % over its baseline, +20 ms absolute (the floor keeps a
  24 -> 36 ms/s wobble from failing) *and* twice its own noise: the spread (max - min) of the runs
  its baseline was recorded from, kept in the entry as `noise` (B395, T3 plan row 14: the window
  figures move up to ~2x on the same build). A failing figure is measured again once (a second full
  run, the lower reading counts); only a second miss fails. Prints a table: figure, baseline, now,
  budget, verdict.
- **Baseline:** `scripts/perf/baseline.json`, one entry per machine, keyed by os + cpu model, because
  the numbers differ per machine. With no entry for this machine the run records one (the median of
  three runs, and their spread as the noise band) and passes, saying so; commit the file. `pnpm perf-check --update-baseline` rewrites
  this machine's entry the same way, after an intended change in cost or on a new machine.
- `pnpm release-check` runs it as its last step (`perf`, after the gate); `--no-perf` skips it.
  Set `GATE_PORT` when another gate may be running; never run two perf runs (or a perf run and a
  gate) at once, the numbers then measure the machine.
- Proven on a planted regression: putting back the old `background-position` gloss on the spinner
  verb took the five-working figure from ~250 to ~590 ms/s (budget 325) and failed both runs.

**Profiling a running copy (Windows).** Start the app with `MIZAR_CDP_PORT=9229` (any free port
from 1024) and WebView2 opens its DevTools protocol on `127.0.0.1:9229` for that run; unset, nothing
listens. `node scripts/perf/attach-live.mjs --port 9229 --seconds 20 --out <dir>` then records a
read-only CPU profile (`.cpuprofile`, opens in Chrome DevTools), the long tasks, the JS heap and the
DOM size, and prints the top functions by self time. It never clicks, types or reloads. macOS's
WKWebView has no such port; the variable is logged and ignored there.

### `pnpm nightly` — the nightly regression

One command runs the whole surface above in a fixed order, one step at a time under `nice -n 19`
(two of these in parallel once pushed the machine to load 37 and froze the launcher being tested):
frontend build → `pnpm verify` → `cargo test --all-targets` → `pnpm gate` → `pnpm accept` → the perf
harness against the checked-in budgets in `tests/perf/thresholds.json` → the Claude Code TUI-shape
drift smoke → `pnpm export:check`. It prints one table — step, result, key number, seconds — and
writes the same table to `nightly/<date>.md` and `nightly/latest.md` (only `latest.md` is tracked).
A red step keeps its exit code, the run exits non-zero, and a `CARD:` line per red step says what to
fix; nothing is ever silenced into a pass. The perf step waits for the machine to cool below the
load ceiling in `thresholds.json` and, if it never does, reports INCONCLUSIVE rather than a verdict:
measured here, the same code read 2.5 ms/s at load 2.3 and 3.9 ms/s at load 6.1, so a number taken
on a busy machine is evidence about the machine. Without `--send` the acceptance recipe's real-send leg is
reported as SKIPPED — and a SKIP is not a pass. `--only <fragment>` runs one step, `--list` prints
the plan. Two things to know before the first run: the `accept` step builds and **starts a second
launcher** (the audit identity, its own port, see [Platform status](#platform-status)), so the
nightly is not a headless command; and every step is spawned through `nice`, which on Windows exists
in Git Bash, so start it from there. Honestly: it is run **by hand, or by whatever scheduler you set up yourself** — nothing
here installs a timer, and **no CI has ever executed it**.

**`smoke-mac.mjs` COSTS MONEY without `--no-spawn`.** Its guard step POSTs `/orchestrator/spawn`,
which starts a real `claude` session against your account. `--no-spawn` drops exactly that step and
reports it as UNPROVEN rather than counting it as passed — which is the flag to use unless you meant
to spend a session. `e2e/run-all.mjs` forwards it and never passes `--with-spawn` on its own.

Measured on 2026-09-16, macOS 26.5, Node 25.9.0 / pnpm 10.29.1 / cargo 1.95.0, every gate run one at
a time:

| gate | result |
|---|---|
| `npx tsc --noEmit` | 0 errors |
| `pnpm vitest run` | 2178 passed, 3 skipped, 274 files (`vmThreads` pool, now the configured default) |
| `cargo test` | 586 lib + 5 + 3 integration, 0 failed, 9 ignored, 0 warnings |
| `pnpm lint` | 0 errors, 37 warnings (30 `no-explicit-any` at untyped boundaries + 7 `exhaustive-deps`; both stay visible rather than switched off) |
| `cargo clippy --all-targets -- -D warnings` | 0 findings. `grep -rn '#\[allow' src-tauri/src` returns **12** sites, each with its reason written above it: **7 clippy** (4 × `too_many_arguments`, `large_enum_variant`, `items_after_test_module`, `type_complexity`) and **5 rustc** (2 × `dead_code`, 2 × `unused_imports`, `non_snake_case`) |
| `pnpm build` | 0.64 s, entry chunk 1.96 MB / 568 kB gzip (and a chunk-size warning it earns) |
| `pnpm build && pnpm gate` | 28 UX states × both themes, `ok` on every one, no crash, no dark-theme WCAG hard-fail |
| `pnpm vitest run` on a copy that has **never** built Rust | one more skip than above, and it is the generated ACL manifest, which the Rust build writes. The other three name themselves: the TUI anchors against the *installed* `claude` binary, the live drift check (`CC_DRIFT=1`), and the opt-in perf measurement. |

Re-measured on 2026-09-23 on **Windows 10** (Git Bash), Node 24.16.0 / pnpm 10.29.1 / cargo 1.94.0,
on a fresh export of the tree with a cold `target/`. The tree grew since the table above:

| gate | result |
|---|---|
| `pnpm install --frozen-lockfile` | exit 0, 18 s |
| `cargo build` (cold) | exit 0, 1 m 46 s |
| `npx tsc --noEmit` | 0 errors |
| `pnpm vitest run` | 2754 passed, 4 skipped, 356 files; exit 0 on 10 of 10 runs |
| `cargo test` | 688 lib + 5 + 3 + 5 + 3 integration, 0 failed, 10 ignored, 0 warnings |
| `cargo fmt --check` · `cargo clippy --all-targets -- -D warnings` | 0 findings · 0 findings |
| `pnpm lint` | 0 errors, 40 warnings (34 `no-explicit-any` at untyped boundaries + 6 `exhaustive-deps`; both stay visible rather than switched off) |
| `pnpm identity:check` | 0 hits over 882 shipped paths |
| `pnpm verify` | exit 0 on 3 of 3 runs, about 1 min each with a warm Rust build |
| `pnpm build && pnpm gate` | 47 UX states, `ok` on every one, 1 light-theme contrast warning, about 4 min; `pnpm gate --self-test` catches all three planted positives |
| `pnpm export:check` · `pnpm cc:drift` | exit 0 · no drift |

The two tables above are historical measurements (September 2026); `pnpm release-check` prints
the current figures.

CI (`.github/workflows/ci.yml`) runs these on Windows on every push to `main` and every pull request,
and on macOS every night `main` has changed, the same commands in three jobs side by side; `export:check` scores this repository in
`--exported` mode. The steps are: `export:check`, `identity:check` (each preceded by its own `--self-test`), `pnpm lint`,
`tsc`, the frontend suite, `cargo fmt --check`, `cargo test`, `cargo clippy -- -D warnings`,
`pnpm build`, `pnpm gate` (preceded by `pnpm gate --self-test`). Three things are deliberately
NOT there, and the workflow says so in place rather than leaving the silence to be read as a pass:
the two live smokes (they drive a running app and can start a real, billed session), `pnpm cc:drift`
(it reads the installed `claude` binary, which a runner has none of) and `pnpm tauri:build` (a signed
bundle is a release job: `mac-installer.yml` on macOS, the maintainer's machine on Windows).

Notes for a new machine:

- The frontend suite runs on the `vmThreads` pool, set in `vite.config.ts` (s842). It used to be a
  flag this note asked you to remember, and forgetting it cost a `pnpm verify` that sat at 0 % CPU
  for about 17 minutes before it was killed: the default forks pool can hit worker-spawn timeouts on
  long paths, and a deep git-worktree checkout is the usual one. Pass `--pool=forks` to get the old
  behaviour back.
- The suite does not require the checkout to be a git repository. A copy with no `.git` builds and
  tests green; the build stamp then reads `build … · no git` (`AppBar.tsx:233`) and the freshness
  chip says `?`, which is the honest answer rather than a failure. `pnpm export:check` and `pnpm identity:check` hold there
  too — they fall back to a `.gitignore`-aware walk of the tree and print that they did.
- `pnpm export:check` has two modes and prints which one it scored. In the SOURCE tree a `defer`
  line that matches nothing is a stale promise and fails; in a published EXPORT the deferred files
  are correctly gone, so that is the expected state and the failure inverts — a deferred file that
  came ALONG is the defect. It infers the mode (a parent repository above this directory means
  source) and `--exported` / `--source` force it; CI passes `--exported`.
- `pnpm gate` renders every UX state under a mock Tauri backend in headless Chromium and checks
  crash-robustness plus WCAG contrast in both themes. It needs a Chromium-family browser binary, and
  it looks for one already installed first: Chrome or Edge in their standard install paths on
  Windows / macOS / Linux (it prints `render-audit: browser → local browser: <path>`), or the one you
  name with `--chrome <path>` or `LC_CHROME=<path>`. With none of those it uses a Playwright browser
  that is already downloaded and never downloads one itself; to get one without touching
  `package.json`, run what CI runs: `npx --yes playwright@1.61.1 install chromium`. It writes its
  PNGs to `screenshots/render-audit/` (git-ignored) and takes about 4 minutes on a laptop.
  `pnpm gate --self-test` plants a pageerror, an ErrorBoundary crash and unreadable dark-theme text
  next to a clean control, and exits 1 unless all three are caught and the control is not.
  While working, `pnpm gate --only <a,b>` runs the states whose names contain those fragments, and
  `pnpm gate --changed [ref]` runs the state areas the change against `ref` (default: the working
  tree against HEAD) can reach, printing why each one runs and which drawing files no area covers.
  Both are a look, not the verdict: the full gate runs before a release. `pnpm gate --list` (with
  or without `--only` / `--changed`) prints the state names a run would render and renders nothing;
  an unknown flag is refused rather than ignored, so a typo never starts a full run.
  A change to the style sheets that should change no style (moving rules between sheets) is proven
  with `GATE_STYLE_DUMP=<dir> pnpm gate` before and after (every element's computed style, hashed
  per element; `GATE_STYLE_DUMP_RAW=1` keeps the text) and `node scripts/style-dump-diff.mjs
  <before> <after>`. A full parallel run is not timing-stable (a state whose rows animate in can
  dump a different look on a busy machine), so a state it flags is dumped again alone, raw, with
  `--jobs 1` before and after; only a difference that holds there is a changed style. Tests read the sheets through `src/__tests__/helpers/app-css.ts` (`appCss()`, every
  sheet `main.tsx` imports), so a rule may move between sheets without its tests following it.
  Each state pins its platform (default macOS, `platform: "win"` for Windows), so the gate gives the
  same verdict on either machine; anything platform-specific (window chrome, key names, paths,
  shortcuts) gets a state on each platform.
- `pnpm readme:shots` (after `npx vite build`) redraws the README's pictures: it renders the gate's
  `88-readme-*` states (mock projects, `/mock/projects/...`) and, only when all are green, copies
  them over `screenshots/state-{1,2,3}-dark.png` and `screenshots/readme-hero-dark.png` (Mizar is shown in its dark theme only; the light states stay gate material). Run it when the
  UI those pictures show changes, and update their alt text in `README.md` to match.
- `pnpm test:types` (part of `pnpm verify` and of the quick `pnpm release-check`) typechecks src and
  tests together (`tsconfig.tests.json`) and fails on any type error - `tsc -b` leaves the tests
  out. A test fixture is typed like the code it feeds; `as unknown as T` only where a test
  deliberately feeds a partial shape. A plain `.mjs` script a test imports is typed by inference
  (`allowJs`), so no `@ts-expect-error` on its import; a module TypeScript cannot type at all gets a
  declaration in `tests/types/`. `pnpm test:imports` is the old name of the same check.
- `pnpm clean:target [--dry-run]` removes whole every profile but `release` that nothing was built in
  for a week, Rust's incremental caches and all but the newest three renamed-aside exe copies from `src-tauri/target` (it grows by tens of GB otherwise).
- `pnpm check:changed [--base <ref>]` runs the fast checks for what changed, before a commit (for Rust, the changed modules' tests; every Rust test only when lib.rs, Cargo.toml or an integration test changed; the whole suite stays for the push):
  eslint (errors) on the changed files, `tsc -b` and `test:types` when TypeScript changed, `cargo fmt`
  and clippy when `src-tauri/` changed, the script guard tests when `scripts/` changed, `vitest
  related` for the changed sources, and the identity check; it then names `pnpm gate --changed`.
- `pnpm build:exe` builds the release exe of this checkout (on the Mac the app bundle
  `target/release/bundle/macos/Mizar.app`, signed with the local `Coorbit Local` identity when
  the keychain lists it as valid and checked with `codesign --verify --deep --strict`, B362). Run it with an absolute working
  directory in the same command (an agent's shell may reset its cwd between calls). On Windows a
  running launcher started from `src-tauri/target/release` locks its exe, `conpty.dll`,
  `x64/OpenConsole.exe` and `claude-session-host.exe` (os error 32): the script renames each aside to
  `<name>.bak-<stamp>.<ext>` right before the build (a running exe can be renamed, not overwritten;
  `rebuild.rs` does the same) and never stops the running copy. The lock outlives an exiting process
  by a moment, so an `os error 5` is retried once after a pause - never answered by killing the
  process by name. The build counts only when all three hold: the exe's mtime advanced, the log is
  clean (`built in`, no `error TS` / `ELIFECYCLE` - a `tsc -b` error inside `pnpm build` can end
  behind exit 0), and the frontend is inside the exe (`index.html` appears in it); then it prints
  "exe ready". A failed build whose `cargo check` is clean is re-run once before debugging.
  `pnpm clean:target` removes all but the newest three renamed copies.
- `pnpm release:cut <x.y.z> --title "..." [--notes <file.md>] [--push]` cuts a release: it refuses
  unless the last green `pnpm release-check` checked this exact commit (`.release-check-green`),
  then bumps the version in the four files, writes the CHANGELOG section with its rollback line
  (the notes are CHANGELOG § Unreleased, folded under its heading, unless a --notes file is given),
  moves the maintainer's `**DONE (next release)**` backlog lines to its archive when that private
  backlog is present (it is not part of the public repository), commits and tags.
- `pnpm ki ...`: the maintainer's edits to a private backlog that stays out of the public
  repository; here it says so and stops. Bugs and ideas go to GitHub issues.
- `pnpm wt new <id>` / `pnpm wt rm <id>` / `pnpm wt ls`: the worktrees parallel work runs in
  (`../claude-launcher-<id>` on `w-<id>`, dependencies installed; removal keeps an unmerged branch).
- `CC_DRIFT=1` additionally runs the live manifest comparison from inside the test suite; by default
  that check lives in `pnpm cc:drift`, because reading a ~200 MB CLI binary inside a test worker is
  not something `pnpm test` should do.

## Auditing a second instance (isolated, next to a running one)

An audit or an experiment should not have to close the launcher you work in.

**An identifier of its own, first.** A second copy with the same app identifier hands its arguments
to the running launcher and exits (the single-instance plugin), so a port alone is not enough. Build
the second copy with its own identifier - it then also gets its own config folder, its own project
list and its own projects root:

```bash
pnpm tauri build --debug --no-bundle -c '{"identifier":"com.example.claude-launcher-2","productName":"Mizar 2"}'
LC_HOOK_PORT=1447 src-tauri/target/debug/claude-launcher
```

Two more things used to make a second instance useless, and both are now settings rather than
constants:

**A hook port of its own.** The hook server also carries `/orchestrator/*` and the `/ui/*` driver
channel, and its port used to be the constant `1436` - so a second instance logged
`hook server bind failed`, lost all three, and still looked alive. Name a port instead:

```bash
LC_HOOK_PORT=1446 ./claude-launcher          # or any free port
```

`./claude-launcher` is the built binary: `src-tauri/target/debug/claude-launcher(.exe)` after
`cargo build`, `src-tauri/target/release/` after `pnpm tauri:build`. PowerShell:
`$env:LC_HOOK_PORT = "1446"; .\src-tauri\target\debug\claude-launcher.exe`.

If the named port is taken the launcher walks up to ten ports above it and logs
`hook server on port N` - so the port in use is a fact in the log, never a guess. The token file
and the refusal hints name the port the process actually serves.

**A window to address.** Every `/ui/*` verb accepts `label`, and the command goes to exactly that
webview (`emit_to`) instead of being broadcast to all of them:

```bash
curl -s localhost:1446/ui/query -d '{"label":"detached_ptydebug_abc12345","selector":"[data-testid=raw-terminal-host]"}'
```

Without a `label` the command still goes to the main window, as before — and only there: every
window carries the driver bridge, so each one answers exactly the commands addressed to it (s839).
`/ui/health` lists the live window labels in its `windows` field.

**Where the traffic lights are (macOS, B349).** `/ui/traffic-lights` reads the main window's native
close / miniaturize / zoom buttons off the NSWindow and answers their frames (window-content
points, top-left origin), the title bar height, the window frame, full screen, and a `check` whose
`verdict` is `pass` when every centre sits on the header line `traffic_lights.rs` aims for. No
Screen Recording needed; on Windows it answers `501 NOT_ON_THIS_PLATFORM`. The verb table is in
`e2e/README.md`; from a shell:

```bash
node --input-type=module -e 'import { UiDriver, lightsVerdict } from "./e2e/ui-driver-client.mjs"; const v = lightsVerdict(await new UiDriver(1446).trafficLights()); console.log(v.state, v.detail); process.exit(v.state === "pass" ? 0 : 1)'
```

A separate identity keeps the two instances apart in the dock and in the permission prompts:

```bash
pnpm tauri build -c '{"identifier":"com.ptarkowski.mizar-audit","productName":"Mizar Audit"}'
```

**Home-folder state and the tmux socket follow the identifier too.** Outside its app folders the
launcher keeps statusline readings, the quota cache, captures, perf snapshots and the tmux config in
`~/.claude-launcher`, and hosts tmux sessions on the socket `claude-launcher`. Only the shipped
identity uses those names; the audit twin (`<identifier>-audit`) uses `~/.claude-launcher-audit`
and the socket `claude-launcher-audit`, and any other identifier `-<identifier>` (the rule:
`src-tauri/src/app_identity.rs`). The binary learns its identifier at build time (`build.rs` reads
the same config and `-c` override Tauri does), because the statusline shim runs before Tauri boots.
End the twin's sessions before its first rebuild after this change: older twin sessions sit on the
shipped socket `claude-launcher`, which the rebuilt twin no longer looks at.

### Screen Recording consent (one time, by hand)

Screenshots of a REAL window (by CGWindowID) need macOS Screen Recording permission, and macOS
grants it per binary. The audit build is a different binary, so it asks again. Grant it ONCE, by
hand - nothing in this repo automates a consent dialog:

Do it BEFORE the first probe run, not in the middle of one: the prompt appears over whatever is on
screen, and the permission only takes effect in a freshly started process — so answering it mid-run
costs you the launcher you were working in.

1. **System Settings -> Privacy & Security -> Screen Recording**,
2. enable the entry for the audit binary (add it with `+` if it is not listed — pick the `.app`),
3. start the audit build after that; macOS applies the permission to a fresh process only,
4. confirm with `curl -s localhost:1436/ui/health` — it reports
   `"screen_recording": "granted" | "denied" | "unknown"` and asks nothing.

Until it says `granted`, `/ui/screenshot` refuses with `SCREEN_RECORDING_DENIED` instead of raising
the dialog, and the probes take no screenshots unless you pass `--shots`. The CDP/DOM channel above
needs no permission at all and is the default way to drive the app.

## Controlling a running launcher

`/orchestrator/spawn` starts a real `claude` session and `/orchestrator/write` types into one, so
neither may be reachable by anything that merely happens to run on this machine — a web page the
user visits can POST cross-origin to `127.0.0.1` without being able to read the reply, and starting
an agent needs no reply. Two gates stand in front of that:

- **A per-launch token.** When the server binds, the app mints 256 random bits and writes them to
  `<app config dir>/control-token-<port>` with mode `0600` (macOS:
  `~/Library/Application Support/com.ptarkowski.mizar/`; Windows:
  `%APPDATA%\com.ptarkowski.mizar\`, where there is no mode bit and the file carries a
  protected ACL of its own instead: this user and SYSTEM). Send it as
  `X-Launcher-Token: <token>` (or `Authorization: Bearer <token>`) on every `/orchestrator/*` verb
  except `health`, and on every `/ui/*` verb. The token never survives the process; the startup log
  names the file it went to. `LC_CONTROL_TOKEN` overrides the lookup for a client talking to a
  launcher whose config dir is elsewhere.
- **No browser origins.** Any request carrying `Origin` or `Referer` is refused with
  `CROSS_ORIGIN_REFUSED` before it is parsed, on every route.
- **No skipped permissions from outside without the user's word** (B419). The token keeps web pages
  out, not local programs: any process running as the user can read it. A spawn over
  `/orchestrator/spawn` or `--spawn` that asks for `bypassPermissions` (or `on`) is refused with
  `403 BYPASS_PERMISSIONS_REFUSED` and a reason unless Settings > New sessions > "Let local tools
  start sessions that skip permissions" is on (off by default; `allow-external-bypass.txt` in the
  app config dir). While it is off, the same 403 answers `/orchestrator/write` into a session that
  skips (or may skip) permission prompts, and an outside resume that would join such a running
  process (an attach, a session-host re-attach); and every outside spawn gets
  `permissions.disableBypassPermissionsMode: "disable"`, so a `defaultMode: bypassPermissions` in
  Claude Code's own settings cannot reach it either. The mode each session started in is kept in
  `session-permission-modes.json` beside the setting, with whether it came from outside (a restored
  tab of such a session keeps the lock), and as unknown when Claude Code's default mode cannot be
  read (managed settings and `CLAUDE_CONFIG_DIR` included). `/orchestrator/write` also refuses, 400
  `TEXT_REFUSED`, text that starts with `!` (Claude Code's shell mode) or carries a control
  character other than newline and tab; and, while the same setting is off, 409 `SESSION_ASKS`
  answers a write into a session whose pane shows a question or a permission prompt (its Enter would
  answer it; the app's own screen state decides, not the text). Every spawned session's per-spawn `--settings` also denies
  Read and Edit of the whole app config dir and of the session-host folder (its pipe token)
  (permission rules, plus the sandbox's `filesystem.denyRead` / `denyWrite` for a user who runs
  Claude Code's sandbox).
- **Link launches only focus** (B419). An argv that carries a `mizar:` link (or the older `coorbit:`) (Windows hands a
  clicked link to the exe as `"%1"`) yields at most a focus; any `--spawn` beside it is ignored.

`GET /orchestrator/health` stays open, because the bind doubles as the "is a launcher running?"
probe. Unauthenticated it answers `{"app":"claude-launcher","ok":true}` and nothing else; the live
session count comes back only for a caller that presents the token.

In JS, `e2e/control-token.mjs` resolves the file and `authHeaders(port)` builds the header —
`e2e/ui-driver-client.mjs` and the probes use it. A probe that cannot read a token must SKIP with
that reason, never fall back to an unauthenticated call.

## Security: what a session is allowed to do, and who can start one

Two facts a new user should read before the first launch, because both of them let a `claude`
process do real work on this machine.

**Permission skipping is OFF by default.** `--dangerously-skip-permissions` lets a session run
every tool - file edits, shell commands, network - without asking once. A fresh install does NOT
pass it. The launcher is a wrapper over Claude Code's own settings, never a second source of them:
a session starts in whatever `permissions.defaultMode` the project's `.claude/settings.json` (then
your `~/.claude/settings.json`) sets, and the same goes for its model and effort. To skip prompts
for one project, set it there:

```json
{ "permissions": { "defaultMode": "bypassPermissions" } }
```

The *Permissions: project / skip* chip at the top of the sidebar is the one launch-wide override:
while it is lit every new session gets `--dangerously-skip-permissions`. It starts OFF on a fresh
install and remembers what you last chose. A default that skips prompts for someone who has not read
this paragraph is not a default, it is a surprise.

**The local control surface starts agents, so it is authenticated.** `POST /orchestrator/spawn`
starts a real `claude` session and `/orchestrator/write` types into one. Both require this launch's
control token (a `0600` file, see [Controlling a running launcher](#controlling-a-running-launcher)),
and any request carrying an `Origin` or `Referer` - i.e. one made by a web page the user merely
visited - is refused before it is parsed. `GET /orchestrator/health` stays open, because the bind
doubles as the "is a launcher running?" probe, and unauthenticated it answers nothing but that.

**The webview is locked down.** A Content-Security-Policy allows only the app's own scripts (no
inline or eval'd script, no plugins, network only to Tauri's IPC); the webview has no filesystem
and no shell permission (every file read and process start goes through the Rust commands); and
assistant markdown renders no raw HTML, so a message cannot inject a script or a `javascript:` link.

## Architecture

- **Rust backend** — `src-tauri/src/`, 46 files (`ls src-tauri/src/*.rs`): 44 modules plus the
  crate root and the binary entry point, and a second binary, `src/bin/claude-session-host.rs`. Spawn pillars: `sessions.rs` (`spawn_session` +
  `spawn_session_pty`), `pty.rs` + `pty_transcript.rs` (submit paths, JSONL tail, TUI screen
  parsing), `resume.rs`, `secondary_pty.rs`. Plus `agents.rs` (registry × YAML overlay),
  `git_cmds.rs`, `worktree.rs`, `files.rs`, `slash.rs`, `search.rs`, `path.rs`, `model.rs`,
  `projects.rs`, `observability.rs`, `diagnostics.rs`, `auth.rs`, `askuser.rs`, `hooks.rs`,
  `occupancy.rs`, `quota.rs`, `self_update.rs`, … The crate root keeps `run()` + shared state types;
  no `#[tauri::command]` lives there.
- **Frontend pipeline** — `StreamView` (NDJSON → `RenderedMessage[]`) → `Messages` (virtualised) →
  per-block components and per-tool widgets. Stores are Zustand slices under `src/stores/`; pure
  logic lives in `src/lib/` and is where the tests concentrate.
- **Components** — `src/components/` holds folders only: `app/` (root-level gates, banners and
  effects), `top-bar/`, `sidebar/`, `pane/` (the session pane's shell, header, grid and dock),
  `stream-view/` (the conversation), `claude/` and `conversation/` (message and tool rendering),
  `pane-input/` (the composer and its pickers), `prompts/` (permission and question cards),
  `terminal/`, `files/`, `session/` (resume, background sessions, export), `command-palette/`,
  `modals/`, `settings/`, `diagnostics/`, `observability/`, `widgets/`, `ui/` (shared primitives),
  and a few single-surface folders; the component tests sit in `src/components/__tests__/`.
- **Local control channel** — a small `tiny_http` server on `127.0.0.1:1436` serves Claude Code hook
  callbacks plus two authenticated surfaces: `/orchestrator/*` (health, sessions, spawn, write — the
  last two ACT: they start a `claude` session and type into one) and, only when the app was started
  with `--audit-driver`, the `/ui/*` driver channel. Every verb except `/orchestrator/health`
  requires this launch's control token, and any request carrying an `Origin` or `Referer` header —
  i.e. one made by a web page — is refused outright. See [Controlling a running launcher](#controlling-a-running-launcher).
  Its limits: a body over 1 MiB is refused 413, a chunked one (`Transfer-Encoding`) 411 - send
  `Content-Length`; at most 32 requests are handled at once (more: 503), one per connection at a
  time, and at most 64 connections are open at once (more: a bare 503 and close); a socket idle or
  stalled for 60 s is closed. `tiny_http` is vendored (`src-tauri/vendor/tiny_http`, B421): a body
  the app leaves unread is skipped by the connection's own thread through a small buffer instead
  of upstream's drain into one allocation of the declared size, and request lines and headers are
  capped. A client that sends a whole body over 4 MiB may see a connection reset instead of the
  413: past 4 MiB the server closes without reading the rest.

## Platform status

- **Windows** — the daily-driver target; the DOM-level E2E (`e2e/smoke.mjs`) runs there over CDP,
  and the acceptance recipe runs there too (T1786): `node e2e/accept.mjs --no-send --port 1446`
  builds a SECOND identity (`claude-launcher-audit.exe`, its own Tauri identifier, so its own
  `%APPDATA%` config dir and its own single-instance mutex), starts it on its own port and stops
  only that pid. **A fresh clone on Windows runs that one command** — it never touches, and never
  needs you to close, the launcher you are working in. `smoke.mjs` refuses while one is live.
- **macOS** — builds and runs; the webview is WKWebView, which speaks no CDP, so DOM assertions are
  structurally unavailable and `e2e/smoke-mac.mjs` covers what is assertable (backend, spawn path,
  log oracles) and prints the rest as honest SKIPs.
- **Linux** — experimental: the stack is portable and nothing is Windows-only in the spawn path;
  it builds from source, but no installer is published and it is not tested before each release.

Design notes: [`DESIGN.md`](DESIGN.md) · open issues: the repository's GitHub issues · changelog:
[`CHANGELOG.md`](CHANGELOG.md).
