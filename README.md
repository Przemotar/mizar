# Mizar - a desktop app for Claude Code

**Run your Claude Code sessions side by side - and always know which one is waiting for you.**

Mizar is a desktop app that shows several [Claude Code](https://docs.claude.com/en/docs/claude-code)
sessions in one window, as readable pages, and tells you which one needs you. It runs your own
`claude`, and the real terminal is one click away.

**[Download for Windows or macOS](../../releases/latest)** · [Linux: build from source](#building-from-source)

Needs Claude Code, installed and signed in; built and tested most on Windows 11 (x64). No Mizar account, no
telemetry. MIT. An independent project, not made by Anthropic.

<img alt="Three Claude Code sessions side by side: one has finished and waits for you, one is running the test suite, one asks a question drawn as a card; their sidebar rows say your turn, working and question" src="screenshots/readme-hero-dark.png" width="800">

## Why

Five terminal tabs, five sessions: one finished ten minutes ago, one is asking you something, one
is still working - and nothing tells you which. Mizar keeps them in one window and shows:

- **Who is waiting** - a pane that finished or is asking gets an amber glow, and its row in the
  sidebar says "your turn" or "question" and for how long; a click takes you there. A pane that
  finished while you looked elsewhere stays marked until you look at it.
- **What it is asking** - a multiple-choice question or a permission prompt becomes a card you click,
  at the end of the conversation.
- **How long its prompt cache lasts** - after it expires, your next message re-reads the whole
  conversation and uses more of your limit. The wait is measured against the expiry Claude Code itself
  reports (an hour on a subscription, five minutes on an API key).

<img alt="Real-speed demo: three sessions side by side; one finishes and its pane warms up, a question arrives as a card and is answered with a click, the sidebar rows follow" src="screenshots/readme-demo.gif" width="800">

## Install

1. Install [Claude Code](https://docs.claude.com/en/docs/claude-code) and sign in. Mizar uses the
   one on your computer; if there is none, or it is signed out, the first window helps with both.
2. Download Mizar from [Releases](../../releases/latest):
   - **Windows**: the `.exe`. Or with WinGet: `winget install Przemotar.Mizar --source winget`.
   - **macOS** 13 or later, Apple silicon or Intel: the `.dmg`; drag Mizar into Applications. Or with
     Homebrew: `brew install --cask przemotar/tap/mizar`.
   - **Linux** has no installer yet: [build from source](#building-from-source).
3. Neither is signed with a paid certificate, so the first start asks:
   - **Windows** shows "Windows protected your PC": click **More info**, then **Run anyway**. If **Smart
     App Control** is on (Windows Security > App & browser control), Windows blocks Mizar. Don't turn it
     off just for Mizar: Windows may not let you turn it back on. Wait for a signed installer.
   - **macOS** says it could not verify Mizar: click **Done**, then in System Settings > Privacy &
     Security, near the bottom, **Open Anyway**. Once; updates don't ask again.

   To check a download, compare its SHA-256 (`Get-FileHash <file>` in PowerShell, `shasum -a 256 <file>`
   on a Mac) with the one GitHub shows beside it on the release page.

Mizar checks for updates at start and every 6 hours, downloads a new version in the background and
installs it only when you agree. Each update is verified against a key built into the app. In Settings >
Updates you can turn the check off, switch to the Beta channel, or update Claude Code.

**To uninstall** on Windows, remove Mizar in Settings > Apps. What it added to Claude Code's settings and to
PATH, if you turned those on, goes with it. On macOS, turn those two off in Mizar's Settings first, then
move the app to the Bin. Its data stays: delete the folders named under [Privacy](#privacy-and-security).

## First steps

1. **Add a project** - any folder on your computer, or a new empty one. On the first run the window
   lists the folders Claude Code worked in recently (the busy ones already ticked): one click adds them.
   Each gets one small file, `.mizar.json` (its colour and name); commit it or ignore it.
2. **Click it** in the sidebar - Claude Code starts in that folder, in its own pane.
3. **Open more** - up to 12 run side by side. `?` lists the shortcuts; `Ctrl/Cmd+K` opens every
   command.
4. **Close a pane** when you are done: Mizar asks whether to end the session or keep it running.
   Sessions run in Claude Code's background, so they also survive a restart of Mizar. While Mizar is
   open, a session with no pane ends after 4 idle hours, also one you started with `claude --bg`; you can
   resume it later. Settings > New sessions > Idle background sessions changes that.

<table>
  <tr>
    <td width="50%"><img alt="The empty window: the project list on the left and project cards that start a session" src="screenshots/state-1-dark.png"></td>
    <td width="50%"><img alt="A question and a permission prompt from Claude Code, each drawn as a card you click at the end of the conversation" src="screenshots/state-3-dark.png"></td>
  </tr>
  <tr>
    <td align="center"><sub>Pick a project</sub></td>
    <td align="center"><sub>Prompts become cards</sub></td>
  </tr>
</table>

## What else it does

- **A grid you arrange** - resize, swap, maximize one pane, minimize others to a dock.
- **Sessions in a worktree** - turn **Worktree** on (the `+` beside Projects, "New sessions"): each new
  session gets its own git worktree and branch, so two sessions in one repository do not edit the same
  files.
- **Notifications that say what** - when the window is in the background, a finished turn, a
  question or a permission raises a system notification naming the project and what it asks;
  clicking it brings that pane forward. Each project can be quieted (only when it asks, silent for
  an hour, silent) from its menu.
- **What it costs** - a spend rate in dollars per hour across every Claude Code session on the
  machine, which session spends most, and an alert when the rate jumps well above your usual pace.
- **Review what a session changed** - one view of every file the session wrote (this session, the
  last turn, or everything uncommitted), with comments on lines that go back to the session as one
  message.
- **Subagents** - every subagent a session started, what it is doing, its model and effort; open
  any one's transcript.
- **Resume** - reopen past sessions from Claude Code's own logs, with the model and reasoning effort
  they had.

[Everything else it does](docs/features.md): broadcast, a Repo view, search, Remote Control, a status
API for other apps, and more.

## How it compares

Mizar hosts the `claude` you already set up, in its own terminal, and makes it readable; it does not
replace the runtime with an SDK or show a bare terminal.

|  | Mizar | [Claude Desktop](https://code.claude.com/docs/en/desktop) | [Agent View](https://code.claude.com/docs/en/agent-view) | [T3 Code](https://github.com/pingdotgg/t3code) |
| --- | --- | --- | --- | --- |
| Every Claude Code session of the machine | yes, including ones you started in a terminal | its own | yes, the background ones | its own (it imports Claude Code's projects) |
| Shows a session as | a readable page, the terminal one click away | its own app view, with a session rail | a list; attach for the terminal | its own app view |
| Which session waits for you | yes, how long, and the cache time left | a notification when one finishes | yes, and how long | yes (status per thread, notifications) |
| Questions and permission prompts | cards for both | in the conversation for both | questions in the list; permissions need an attach | in the app for both |
| Windows / macOS / Linux | yes / yes / from source, experimental | yes / yes / beta | yes / yes / yes | yes / yes / yes |

Checked November 2026, from each project's own documentation and code. [Four more tools, and more
rows](docs/comparison.md); corrections welcome.

In 13 scenarios written by Mizar's maintainer and driven by a Claude model (Windows 11, 2026-11-26, one
run each), Mizar passed 13, Claude Code in a console 10 and T3 Code 7. The console was faster: 485 s
against Mizar's 841 s over the 10 scenarios both passed. [Method and every run](docs/scorecard/SCORECARD.md).

**Why not just tmux?** tmux keeps sessions alive and lets you switch between them, and if that is
enough, use it. Mizar adds what a terminal multiplexer cannot see: which session finished or is
asking, for how long, how warm its prompt cache still is, the question as a card you click, the
subagents it started, and the conversation as a page you can read and search - while the real
terminal is there too.

## How it works

<img alt="Each pane runs your own claude in a pseudo-terminal; the Rust side tails the transcript and reads the terminal screen; a parser turns both into the conversation the panes render; what you type goes back as keystrokes" src="docs/architecture.svg" width="800">

Each pane starts your own `claude` in a pseudo-terminal. Mizar reads the session's transcript and the
terminal screen, draws them as a page, and sends what you type or click back as keystrokes. Nothing is
intercepted on the way to Anthropic. For each session Mizar adds:

- its own status line command, for the usage figures; your own `statusLine` does not run in these
  sessions;
- `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS=400000`, unless you set it: Claude Code compacts an idle session
  only above 400k tokens;
- rules that keep Claude Code's file tools out of Mizar's own files (a shell command is not held by
  them; it goes through Claude Code's permission prompt like any other);
- a setting that lets the session edit your project's folder directly; otherwise Claude Code moves a
  background session to a git worktree first;
- a small plugin that records permission prompts and turn ends on your machine, for the panes. It
  lives in Mizar's data folder, nothing under `~/.claude`.

Of your own settings (`~/.claude/settings.json`) Mizar writes two. When its own `/model` changed Claude
Code's model or effort default, it puts the old value back. And if you turn on **Usage from every
session** (Settings, off by default), it puts itself in front of your `statusLine`, keeps a copy of the
file first, and puts your line back when you turn it off.
The full story: [CONTRIBUTING.md](CONTRIBUTING.md#architecture).

## Privacy and security

No telemetry, no Mizar account, no Mizar server. On its own, Mizar contacts only these hosts, over
HTTPS; GitHub may redirect a download to its download host (`*.githubusercontent.com`). Claude Code
still talks to Anthropic as usual.

| Host | Why | What is sent |
|---|---|---|
| `github.com` | the update check and the update download (`releases/latest/download/latest.json`) | an ordinary download request |
| `storage.googleapis.com` | the newest Claude Code version number, from Claude Code's own release bucket (the file its updater reads; that path only), when Settings > Updates opens | an ordinary download request |

That list is code (`src-tauri/src/net_allow.rs`): every caller refuses any other host, and the tests
fail on a new host, a new HTTP client or an analytics SDK (`pnpm privacy:check`, run by `pnpm verify`).

These go online when you use them:

- **The Artifacts panel** previews an HTML page a session published, in a sandboxed frame that runs
  the page's scripts. Like the same page in a browser, it can load from and send to any host.
- **Add project** runs GitHub's own `gh`, to read your account, organizations and repositories, and
  `git clone`, with your `gh` sign-in. If you sign in there, it also runs `gh auth login` and
  `gh auth setup-git`, which makes `gh` Git's credential helper for github.com.
- **Install Claude Code** runs Anthropic's installer (`claude.ai/install.ps1` or `install.sh`).

**Usage figures without your token.** The 5-hour and 7-day gauges show only what Claude Code itself
reports to its status line: in the sessions Mizar starts, and with **Usage from every session** on, in
every session of the machine. Mizar never reads Claude Code's sign-in token
and never asks Anthropic for your usage (a subscription's sign-in is for Claude Code and claude.ai);
until a session has reported a window, its gauge says `?` and why.

**Your shell's environment.** Opened from Finder, the Dock or a desktop menu (macOS, Linux), Mizar runs
your login shell once per start and takes its `PATH` and variables, so a session finds the same `claude`
and provider as in your terminal. They stay in memory and go only to what Mizar runs for you.

**Files Mizar reads.** Mizar sends none of these files anywhere.

| Path | Why |
|---|---|
| `~/.claude/projects/` | the transcripts of the sessions it shows and lists; on the first run, the folders Claude Code worked in recently |
| `~/.claude/sessions/`, `~/.claude/jobs/` | which Claude Code sessions run on the machine, and in its background |
| `~/.claude/settings.json`, `settings.local.json` | the model / effort default, put back when Mizar's own `/model` changed it; your `statusLine`, changed only while Usage from every session is on |
| `~/.claude.json` | the signed-in account and the models you used |
| `~/.claude/file-history/` | the copies Claude Code keeps for `/rewind`, for a session's Changes view |
| `~/.claude/commands/`, `skills/`, `agents/`, `plugins/` and a project's `.claude/` | the `/` menu |
| `CLAUDE.md` in the project, the folders above it and `~/.claude/`; `~/.claude/cache/model-catalog/` | the Context panel; the list of models |
| a project's folder (`git status`, its files when you open them) | the Changes view, the file drawer |
| Mizar's own data folder | its settings, logs, the session host's plans |

**Files Mizar keeps.** On Windows the project list is in `%APPDATA%\com.ptarkowski.mizar`; settings,
logs, unsent text and each pane's last 50 prompts are in `%LOCALAPPDATA%\com.ptarkowski.mizar`. A
third folder, `~/.claude-launcher/` (the app's name before it was Mizar), holds `mod/out/<session
id>.jsonl`: each session's last 40 permission prompts and turn ends, the prompt's tool input included
(a command, a file's text, up to 200,000 characters a field). When a menu cannot be read or a turn
looks stuck, the terminal screen is saved in `captures/` there, to find out why. Images you paste into
a pane are saved in the system's temp folder (`claude-launcher-images`). When it starts, Mizar deletes
what is older than a week of all three, except pictures a waiting message still names.

Sessions, transcripts and settings stay on your machine. A small local control server on `127.0.0.1` accepts control requests only with this
launch's token, answers the read-only status API without one (what each pane is doing and its
project, never a session's title, id or content), and refuses any request made by a web page. Details: [CONTRIBUTING.md](CONTRIBUTING.md#security-what-a-session-is-allowed-to-do-and-who-can-start-one).

## Status

0.2 is the first public release. Windows is where Mizar was built and is tested most; macOS has an
installer since 0.2.2 and is tested less; Linux is **experimental** and is not tested before
each release yet. Problems and ideas: the app's **Feedback** button, or an issue here.

**Known limits.**
- The installers carry no paid certificate: Smart App Control blocks Mizar on Windows, and macOS asks at
  the first start (see [Install](#install)).
- Mizar reads Claude Code's own screens. A new Claude Code release can move one before Mizar
  is adapted to it; until then the app says so and the session's real terminal is one click away.
- Claude Code does not let a background session ask for the Artifact tool's consents (reading another
  person's artifact, sharing one, replying to its comments): it refuses them, and the pane says so. Do
  those from a session started in a terminal (`claude`). Ordinary permission prompts work in the pane.

## Building from source

You need Node 22+, pnpm (`corepack enable`), Rust stable and your platform's Tauri prerequisites (on
Windows the MSVC C++ Build Tools; see [CONTRIBUTING.md § Quickstart](CONTRIBUTING.md#quickstart)).

```bash
git clone https://github.com/Przemotar/mizar.git
cd mizar
pnpm install --frozen-lockfile
pnpm tauri:build     # the app, under src-tauri/target/release/bundle/
```

On Windows, clone to a short path (deep paths fail at link time). `pnpm tauri:dev` runs a development
build with hot reload. How it is built, tested and released, how it drives Claude Code, and the gates
every change passes: [CONTRIBUTING.md](CONTRIBUTING.md).

## Support

Mizar is free and open source. If it saves you from hunting through terminal tabs and you want to say
thanks, you can [leave a tip on Ko-fi](https://ko-fi.com/przemotar). A star on GitHub or telling
someone who runs several Claude Code sessions helps just as much.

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
