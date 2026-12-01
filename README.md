# Mizar

**Run your Claude Code sessions side by side - and always know which one is waiting for you.**

Your own Claude Code: several sessions as readable pages in one window, who is waiting, what it is
asking and how long its cache has left - and the real terminal one click away. No account, no
cloud, no telemetry.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/readme-hero-dark.png">
  <img alt="Three Claude Code sessions side by side: one has finished and waits for you, one is running the test suite, one asks a question drawn as a card; their sidebar rows say your turn, working and question" src="screenshots/readme-hero-light.png" width="800">
</picture>

Mizar is a desktop app for people who already work with [Claude Code](https://docs.claude.com/en/docs/claude-code)
in several projects at once. Each pane runs your own `claude` - your login, settings, plugins and
`CLAUDE.md` apply, with a small per-session settings layer Mizar adds (see
[How it works](#how-it-works)) - and shows the conversation as a readable page instead of a terminal.

<img alt="Real-speed demo: three sessions side by side; one finishes and its pane warms up, a question arrives as a card and is answered with a click, the sidebar rows follow" src="screenshots/readme-demo.gif" width="800">

[Download](../../releases/latest) · Windows · macOS · Linux (build from source, experimental) · needs Claude Code installed and logged in · MIT · an independent project, not made by Anthropic

## Why

Five terminal tabs, five sessions: one finished ten minutes ago, one is asking you something, one
is still working - and nothing tells you which. Meanwhile the prompt cache of the one that waits
the longest is running out, and the reply after it does will re-read the whole context.

Mizar keeps them in one window and tells you:

- **Who is waiting** - a pane that finished or is asking warms up, and its row in the sidebar says
  "your turn" or "question" and for how long; a click takes you there. A pane that finished while
  you looked elsewhere stays marked until you look at it.
- **How warm its cache is** - the wait is measured against the prompt-cache expiry Claude Code
  itself reports (an hour on a subscription, five minutes on an API key) and turns orange as the
  cache nears its end.
- **What it is asking** - a multiple-choice question or a permission prompt becomes a card you click,
  at the end of the conversation.

## Install

1. Install [Claude Code](https://docs.claude.com/en/docs/claude-code) and log in (`claude` on your
   PATH). Mizar hosts it; it does not bundle it.
2. Download the installer from [Releases](../../releases/latest): Windows `.exe` or macOS `.dmg`.
   Linux has no installer yet: build it from source (below); it is experimental. A Linux AppImage
   needs `libfuse2` to start; a session Mizar starts never inherits the AppImage's own variables
   or library paths.
3. The installers are **not code-signed yet**, so the system asks once:
   - **Windows**: "Windows protected your PC" - click **More info**, then **Run anyway**. With
     **Smart App Control** on (a fresh Windows 11 can have it on), an unsigned app is blocked with no
     "Run anyway"; until the installers are signed, Mizar cannot run there unless Smart App Control
     is turned off (Windows Security > App & browser control), which cannot be turned back on
     without resetting Windows - so weigh that first.
   - **macOS**: right-click the app, **Open**, then **Open** again. Or:
     `xattr -dr com.apple.quarantine "/Applications/Mizar.app"`.

Updates arrive by themselves: the app checks for a new release, shows what changed, and installs it
when you agree. Every download is verified against a signing key built into the app, and the app
accepts an update feed only over https (or from the machine itself, which the release tests use).
Settings > Updates turns the automatic check off, and switches the channel to Beta if you want each
release before it becomes stable (a stable release is always a beta someone already ran). The same
page says when a newer Claude Code is out and runs Claude Code's own `claude update` on a click.

## First steps

1. **Add a project** - any folder on your computer, or a new empty one. On the first run the window
   lists the folders Claude Code worked in recently (the busy ones already ticked): one click adds them.
2. **Click it** in the sidebar - Claude Code starts in that folder, in its own pane.
3. **Open more** - up to 12 run side by side. `?` lists the shortcuts; `Ctrl/Cmd+K` opens the
   command palette.

<table>
  <tr>
    <td width="33%"><picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/state-1-dark.png"><img alt="The empty window: the project list on the left and project cards that start a session" src="screenshots/state-1-light.png"></picture></td>
    <td width="33%"><picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/state-2-dark.png"><img alt="Three sessions open: the first has finished, its pane glows warm and its sidebar row says your turn; the other two are still working" src="screenshots/state-2-light.png"></picture></td>
    <td width="33%"><picture><source media="(prefers-color-scheme: dark)" srcset="screenshots/state-3-dark.png"><img alt="A question and a permission prompt from Claude Code, each drawn as a card you click at the end of the conversation" src="screenshots/state-3-light.png"></picture></td>
  </tr>
  <tr>
    <td align="center"><sub>Pick a project</sub></td>
    <td align="center"><sub>Three sessions, one waiting for you</sub></td>
    <td align="center"><sub>Prompts become cards</sub></td>
  </tr>
</table>

## What else it does

- **A grid you arrange** - resize, swap, maximize one pane, minimize others to a dock.
- **Sessions in a worktree** - start a session on its own git worktree and branch from the
  project's menu, so two sessions in one repository do not edit the same files.
- **Notifications that say what** - when the window is in the background, a finished turn, a
  question or a permission raises a system notification naming the project and what it asks;
  clicking it brings that pane forward. Each project can be quieted (only when it asks, silent for
  an hour, silent) from its menu.
- **A line per session** - the sidebar says what each busy session is doing or asking right now
  (the current command, the question), without a model call.
- **One prompt to every session** - broadcast a message to all ready sessions at once, after a
  confirmation step.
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
- **Context and usage** - context %, message age and the 5-hour / 7-day usage figures per pane, a
  row that says when a usage limit is hit and when it resets; a Context panel shows what went into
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
  titles come back only with the control token (see CONTRIBUTING).
- **The small things** - light and dark themes, export to Markdown, a waiting room for messages you
  are not ready to send, search across past sessions, and "Report a problem", which opens a
  prefilled GitHub issue (no conversation, log, session title or folder in it: those stay in the
  report file on your machine).

## How it compares

Anthropic's own tools and several good open-source projects run Claude Code sessions in parallel
too. Mizar's difference is that it hosts the `claude` you already set up, in its own terminal, and makes
it readable; it does not replace the runtime with an SDK or show a bare terminal. From each project's own
documentation and code, November 2026 ("-" = not in its documentation; corrections welcome):

|  | Mizar | [Claude Desktop](https://code.claude.com/docs/en/desktop) | [Agent View](https://code.claude.com/docs/en/agent-view) | [T3 Code](https://github.com/pingdotgg/t3code) | [Conductor](https://www.conductor.build) | [Orca](https://github.com/stablyai/orca) | [herdr](https://github.com/herdrdev/herdr) | [cmux](https://github.com/manaflow-ai/cmux) |
|---|---|---|---|---|---|---|---|---|
| Your own `claude`, settings, plugins and hooks | yes, the interactive CLI, plus a per-session settings layer | mostly (reads the CLI's settings, sets some variables itself) | yes | your `claude` binary driven through the Agent SDK, not its interactive CLI | - | yes, in terminals | yes, in terminals | yes, in terminals |
| Every Claude Code session of the machine | yes, including ones started in a terminal or on the phone | its own | yes, the background ones | its own (it imports Claude Code's projects) | - | its own | its own | its own |
| Shows a session as | a readable page, the terminal one click away | its own app view, with a session rail | a list; attach for the terminal | its own app view | its own app view | terminals, plus a worktree UI | terminals | terminals |
| Which session waits for you | yes, how long, and the cache time left | a notification when one finishes | yes, and how long | yes (status per thread, notifications) | - | yes | yes | yes |
| Questions and permission prompts | cards for both | in the conversation for both (2026-10-15) | questions in the list; permissions need an attach | in the app for both | - | - | - | - |
| Subagents of a session | yes | listed under their parent (2026-10-15) | not as rows | yes, as tabs | - | - | - | yes, as panes |
| Files, changes and a terminal beside the session | yes | side panel tabs on macOS; Windows and Linux "coming soon" (2026-11-23) | - | yes | - | - | - | - |
| Windows / macOS / Linux | yes / yes / experimental | yes / yes / beta | yes / yes / yes | yes / yes / yes | - / yes / - | yes / yes / yes | beta / yes / yes | - / yes / - |
| Telemetry of its own | none (checked by a test, see [Privacy](#privacy-and-security)) | - | Claude Code's own, opt-out | on by default (PostHog), opt-out | - | - | - | - |
| Open source | MIT | no | no | MIT | - | MIT | Apache 2.0 | GPL-3.0 |

**Measured, not claimed.** On Windows 11 (2026-11-26) a fresh Claude model (Opus 5.5), a runner that
knows Claude Code's commands, drove each product through 13 everyday multi-session scenarios written by
Mizar's maintainer, using only a UI Automation tool; a second model judged the logs with the products'
names replaced by letters (window classes and a console's own text stayed, so a console could be told
apart). One run per product per scenario; every verdict decided on time is a gap of 65 % or more, and
the times are a model's (screenshots and turns), not a person's. Mizar passed 13, T3 Code 0.1.11 passed
7, bare Claude Code in a console 10. Against T3 Code, Mizar won 10 and lost 3 (four sessions side by
side, a mid-turn send and stop, Claude Code's own commands); six of the wins are scenarios T3 Code could
not do, three of them for one reason (it cannot open a conversation started outside it). Against bare
Claude Code it won 4 (a new file in the diff, scrolling back through a long conversation, closing the
window while sessions work, a problem report) and lost 9: 5 on time and 4 on more stumbles (continuing
yesterday's session, taking a session back from another terminal, the usage figures, Claude Code's own
commands). Over the 10 scenarios both passed Mizar took 841 s and the console 485 s; by our own estimate
168 s of Mizar's were text that keys posted by UI Automation could not type into its web view, and
without them Mizar still took about 40 % longer, most in continuing a past session (92 of the 188 s), then
in four sessions side by side and in adding a project; a fix for the first is in, re-measured once. The
console runner knew the transcript view and the agents list but did not start sessions with `claude --bg`
or run `git status`, so its three failures are partly its own choices. Not measured yet: the Claude
desktop app, a clean install, a weaker machine, macOS. Method, every run and the rerun recipe:
[docs/scorecard/](docs/scorecard/SCORECARD.md).

**Why not just tmux?** tmux keeps sessions alive and lets you switch between them, and if that is
enough, use it. Mizar adds what a terminal multiplexer cannot see: which session finished or is
asking, for how long, how warm its prompt cache still is, the question as a card you click, the
subagents it started, and the conversation as a page you can read and search - while the real
terminal is there too.

## How it works

<img alt="Each pane runs your own claude in a pseudo-terminal; the Rust side tails the transcript and reads the terminal screen; a parser turns both into the conversation the panes render; what you type goes back as keystrokes" src="docs/architecture.svg" width="800">

Each pane starts your own `claude` in a pseudo-terminal. The Rust side tails the session's transcript
and reads the terminal screen (that is where permission prompts and questions come from); a parser
turns both into the page the pane renders, and what you type or click goes back as keystrokes.
Nothing is intercepted on the way to Anthropic: the session is Claude Code's, Mizar only starts,
watches and shows it. Each session gets a small settings layer of its own: a status-line hook that
passes Claude Code's usage figures to the app, deny rules that stop Claude Code's own file tools
from reading or editing Mizar's own files (a shell command the session runs is not held by them; it
goes through Claude Code's permission prompt like any other), and the choice to work in place rather
than in a worktree. Each session also loads Mizar's small Claude Code mod (`--plugin-dir`, written to
Mizar's data folder, nothing under `~/.claude`): it changes nothing and notes the permission prompts
and turn ends the panes show. One setting of yours is written: when Mizar's own `/model` changed
Claude Code's model or effort default in `~/.claude/settings.json`, Mizar puts the old value back.
Every minor release renders about 960 screen states of the app from a mock backend, a
dark and a light one counted apart (`pnpm gate --list` names each), and checks them before it is
tagged (a patch release checks the states its change touches); the full story is in [CONTRIBUTING.md](CONTRIBUTING.md#architecture).

## Privacy and security

No telemetry, no account, no server of its own. Mizar talks to the Claude Code processes it
starts on your machine, and itself to at most three hosts, all over HTTPS:

| Host | Why | What is sent |
|---|---|---|
| `github.com` | the update check and the signed installer (`releases/latest/download/latest.json`) | an ordinary download request |
| `api.anthropic.com` | **only if you turn it on** (Settings > Interface > Usage figures from Anthropic; off by default): the 5-hour / 7-day usage figures (`/api/oauth/usage`) | Claude Code's stored sign-in token, as Claude Code itself sends it |
| `storage.googleapis.com` | the newest Claude Code version number, from Claude Code's own release bucket (the file its updater reads; that path only), when Settings > Updates opens | an ordinary download request |

That list is code (`src-tauri/src/net_allow.rs`): every caller refuses any other host, the window's
page cannot open a connection at all (its Content Security Policy allows only the app's own channel),
and the tests fail on a new host, a new HTTP client or an analytics SDK (`pnpm privacy:check`, run by
`pnpm verify`). Claude Code's own traffic is Claude Code's.

Two exceptions to the page rule, and the programs that go online when you ask them to:

- **The Artifacts panel** previews an HTML page a session published in a sandboxed frame that runs
  the page's scripts. That frame is not held to the window's policy: like the same page in a
  browser, it can load from and send to any host.
- **Add project** runs GitHub's own `gh` (`gh auth status`, `gh api user`, `gh repo list`) and
  `git clone`, which talk to GitHub with your `gh` sign-in.
- **Install Claude Code** runs Anthropic's installer (`claude.ai/install.ps1` or `install.sh`).
- **The installer download** from `github.com` may be redirected by GitHub to its download host
  (`*.githubusercontent.com`).

**Usage figures without your token.** By default the 5-hour and 7-day gauges show only what Claude
Code itself reports to its status line in the sessions Mizar starts (no token is read; until a
session has answered once the gauge says `?` and why). The Anthropic request above fills that gap
and is yours to turn on.

**Files Mizar reads.** Everything stays on your machine unless the last column says otherwise.

| Path | Why | What leaves |
|---|---|---|
| `~/.claude/projects/` | the transcripts of the sessions it shows and lists; on the first run, the folders Claude Code worked in recently | nothing |
| `~/.claude/sessions/`, `~/.claude/jobs/` | which Claude Code sessions run on the machine, and in its background | nothing |
| `~/.claude/settings.json`, `settings.local.json` | the model / effort default; Mizar puts it back when its own `/model` changed it | nothing |
| `~/.claude.json` | the signed-in account and the models you used | nothing |
| `~/.claude/file-history/` | the copies Claude Code keeps for `/rewind`, for a session's Changes view | nothing |
| `~/.claude/commands/`, `skills/`, `agents/`, `plugins/` and a project's `.claude/` | the `/` menu | nothing |
| `~/.claude/.credentials.json` (the Keychain item on macOS) | Claude Code's login token, for the usage figures, **only while the usage request is on** | the token, to `api.anthropic.com` |
| a project's folder (`git status`, its files when you open them) | the Changes view, the file drawer | nothing |
| Mizar's own data folder | its settings, logs, the session host's plans | nothing |

**Files Mizar keeps.** Besides its settings and logs, Mizar's data folder (`~/.claude-launcher/`)
holds `mod/out/<session id>.jsonl`: each session's last 40 permission prompts and turn ends, the
prompt's tool input included (a command, a file's text, up to 200,000 characters a field). Images
you paste into a pane are saved in the system's temp folder (`claude-launcher-images`). Neither is
deleted by Mizar; delete them when you like.

Sessions, transcripts and settings stay on your machine. A small local control server on `127.0.0.1` accepts control requests only with this
launch's token, answers the read-only status API without one (what each pane is doing and its
project, never a session's title, id or content), and refuses any request made by a web page. Details: [CONTRIBUTING.md](CONTRIBUTING.md#security-what-a-session-is-allowed-to-do-and-who-can-start-one).

## Status

0.2 is the first public release. It is used daily by its author on Windows; macOS works; Linux
is **experimental**: it builds from source, but no installer is published and it is not tested
before each release yet. Problems and ideas: the app's **Report a problem** button, or an
issue here.

**Known limits.**
- The installers are not code-signed yet: Windows SmartScreen and macOS Gatekeeper ask once (see
  [Install](#install)).
- Mizar reads Claude Code's own screens. A new Claude Code release can move one before Mizar
  is adapted to it; until then the app says so and the session's real terminal is one click away.
- Linux is experimental (above).
- Mizar runs new sessions in Claude Code's background, so they survive a restart of Mizar. Claude Code
  does not let such a session ask for the Artifact tool's consents (reading another person's artifact,
  sharing one, replying to its comments): it refuses them, and the pane says so. Do those from a
  session started in a terminal (`claude`). Ordinary permission prompts work in the pane.

**Going back a release.** Install the previous release's installer from [Releases](../../releases).
Releases before 0.2.0 were not public, so the `Rollback` lines of their changelog entries name tags
that are not in this repository.

## Building from source

Node 22+, pnpm (`corepack enable`), Rust stable and your platform's Tauri prerequisites (on
Windows the MSVC C++ Build Tools; see [CONTRIBUTING.md § Quickstart](CONTRIBUTING.md#quickstart)),
then `pnpm install --frozen-lockfile` and `pnpm tauri:dev`. On Windows, clone to a short path (deep
paths fail at link time). How it is built, tested and released, how it drives Claude Code, and the
gates every change passes: [CONTRIBUTING.md](CONTRIBUTING.md).

## About the name

Mizar looks like one star and is six - like your sessions in one window. The app shows you the one
you would miss.

## Licence

MIT - see [LICENSE](LICENSE). Mizar is an independent project. It is not made, endorsed or
supported by Anthropic; Claude and Claude Code are Anthropic's.

Third-party assets: the flag emoji drawn on Windows come from a subset of Twemoji (art CC BY 4.0,
Twitter, Inc and contributors; font subset MIT, TalkJS) - see
[src/assets/fonts/LICENSE-twemoji-flags.md](src/assets/fonts/LICENSE-twemoji-flags.md).
Vendored code under `src-tauri/vendor/` keeps its own licence: Microsoft's ConPTY (`conpty.dll`,
`OpenConsole.exe`; MIT), `tiny_http` and `tauri-plugin-single-instance` (MIT / Apache-2.0), each
with its licence file beside it.
