# Mizar — the five review states

Two ways to reach each state: **(A) the running app** (`pnpm tauri:dev`, or the built exe) and
**(B) the headless render** used for the shipped screenshots (`pnpm build && pnpm gate` — it renders the
built `dist/` under a mock Tauri backend in headless Chromium at 1440×900, dark and light, and writes
PNGs to `screenshots/render-audit/` (git-ignored); the copies in `screenshots/` are those files renamed).
States 1-3 and the README's hero come from `scripts/gate/states/88-readme-shots.mjs`: `npx vite build` once,
then `pnpm readme:shots` renders them and copies them over `screenshots/state-{1,2,3}-*.png` and
`screenshots/readme-hero-*.png`.
Every step below names the exact control by its visible label / tooltip.

Theme: the app remembers the last theme in `localStorage["theme"]`; toggle it from the sidebar footer
(the sun / moon button) or the palette action "Toggle theme". The gate renders both.

## State 1 — first launch, no session

A. Start the app with no open tabs (fresh install, or close every session with the pane's `✕`).
   The window shows the top bar, the sidebar (Projects + Recent sessions + footer) and the empty
   state "Pick a project to start" with the project cards and the kbd hints. If it is the very first launch the
   "First launch" onboarding card sits on top — press its close button (or `Esc`) to see the empty
   state itself.
B. `88-readme-state-1-dark` / `-light` (five mock projects under `/mock/projects/`).

Screenshots: `screenshots/state-1-dark.png`, `screenshots/state-1-light.png`.

## State 2 — three sessions side by side, one waiting for input

A. In the sidebar click three different project rows (e.g. `alpha`, `beta`, `gamma`) — each click
   opens one session pane; the grid becomes the 3-pane layout (left dominant 3fr, two stacked 2fr).
   Send a prompt in each and let the left one finish its turn: that pane warms up, its header and
   its row under Open sessions say "your turn" and for how long; the other two say "working".
B. `88-readme-state-2-dark` / `-light` — alpha has finished a turn (Read → Edit → tests → answer),
   beta and gamma are mid-turn.

Screenshots: `screenshots/state-2-dark.png`, `screenshots/state-2-light.png`.

## State 3 — a permission prompt and an inline question visible in a pane

A. Open two sessions in a permission mode that asks. In one, let Claude run a command (e.g. ask it to
   run `git status`): Claude Code's permission prompt becomes a "PERMISSION · BASH COMMAND" card at the
   end of the conversation (click an option or press its number). In the other, ask something that
   makes it use `AskUserQuestion` (e.g. "Ask me which of two options I prefer before continuing"): a
   "Question" card with numbered options, a field for your own answer and "Chat about this".
B. `88-readme-state-3-dark` / `-light` — Claude Code's own screens fed to two panes: gamma asks one
   question (`AskUserQuestion`), beta asks to run a Bash command; each becomes a card at the end of
   the conversation.

Screenshots: `screenshots/state-3-dark.png`, `screenshots/state-3-light.png`.

## State 4 — the command palette open

A. Press `Ctrl+K` (⌘K on macOS) anywhere, or click the "Search sessions, files, actions" field in the
   top bar. Type to filter; `↑↓` moves, `Enter` runs, `Esc` closes.
B. `03-palette-dark.png` / `19-palette-light.png`.

No checked-in screenshot: the gate renders it (step B).

## State 5 — the resume list / resume viewer

A. The sidebar section "Recent sessions" lists every resumable transcript across projects (title,
   agent · #n, age; `RUNNING` marks one this launcher currently hosts). Click a row to resume it in a
   new pane. The per-session resume *modal* ("Resume previous session", 720 px dialog) opens from a
   pane's `/resume` slash command; the transcript *viewer* opens from a row's context in that modal.
B. `14-resume-list-dark.png` / `15-resume-list-light.png` — three mock transcripts in the sidebar list.
   The modal/viewer are not rendered by the gate (they need a live pane + slash command); step A
   covers them.

No checked-in screenshot: the gate renders it (step B).

## Honesty note

Light renders: under the gate's mock the app boots into the default theme *variant* (`dark-stone`,
`initThemeVariant`) which re-adds `.dark` regardless of the stored `theme` key, so the "light" shots
used to come out dark (pre-existing). The gate now forces the requested class after boot
(`render-audit.mjs`) — the light PNGs are the real light token set, not a toggled dark one.

The PNGs are headless-Chromium renders of the real built frontend over a mock backend — the same
pixels WebView2 paints, minus the native window frame. They are not captures of the Tauri window
itself.
