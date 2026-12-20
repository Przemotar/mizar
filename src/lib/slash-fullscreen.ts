// s825-fix2 C5 — which Claude Code slash commands take over the whole terminal.
//
// A full-screen TUI view (an alternate screen the operator answers with arrow keys and leaves with
// Esc) produces NOTHING the rich transcript can render: no assistant text, no `local_command`
// block, no result. The s825 parity sweep measured `/usage` doing exactly that — the rich view sat
// on `Skedaddling… (29s· esc to interrupt)` for 57 s while the whole answer (usage tables, Skills,
// Subagents) was already on screen in the raw terminal the launcher had opened for it. The fallback
// worked; the pane just refused to say so.
//
// Membership is by MEASUREMENT, never by guess. `/diff` is a candidate — CC 2.1.260 made it
// full-screen and the sweep's `C:\Bare` was not a git repo, so it only saw the message path — but a
// hypothesis in this list would mislabel a command that renders fine, so it stays out until someone
// drives it in a real repo.

import type { RenderedMessage } from "@/lib/claude-session";

/** Commands measured to open a full-screen (alternate-screen) TUI view. */
// s827, measured live on CC 2.1.263: `/cost` is now the SAME full-screen view as `/usage`
// (header `Settings  Status   Config   Usage   Stats`, closed with Esc) and writes NOTHING to the
// transcript — no `local_command`, no result. The C5 premise ("`/cost` gets the local_command route
// for free") was true of 2.1.260 and is false now: the pane sat on `Pollinating… (2m 25s)` with no
// notice and no raw terminal.
// B250 B7 (2026-10-19, CC 2.1.303, QA case C36): `/plugin` measured the same way - Claude Code takes
// the input over with its own screen (after a `Loading…` row while the marketplace loads) and
// writes nothing to the transcript until the view closes (then a `(no content)` stdout). Sent as a
// message it opened a turn nothing ended; `plugins` is the name CC echoes for the same view.
// B726 (report 2026-11-30-2255, 2.1.332): `/chrome` opens its own dialog (Status / Extension / By
// default, then Manage permissions / Reconnect extension / Turn on by default, Esc to close) and writes
// nothing to the transcript while it is up; the pane mirrors it as a card (lib/pty-dialog-tui.ts).
export const FULLSCREEN_TUI_COMMANDS: ReadonlySet<string> = new Set(["usage", "cost", "plugin", "plugins", "chrome", "tasks", "workflows", "mobile", "ide", "passes", "usage-credits", "privacy-settings", "rewind", "add-dir", "autocompact", "theme", "bug", "import", "auto-mode-setup", "artifacts", "sandbox", "access"]);

/**
 * `true` when this command takes over the whole terminal.
 *
 * T1794: this no longer means "open the raw terminal". It means "expect nothing in the transcript",
 * which is still true and still load-bearing: the caller must send the command itself and NOT start
 * an optimistic turn, because a full-screen command produces no assistant text and nothing would
 * ever end that turn (`/cost` left the pane spinning for 2m 25s, s827). A command that is ALSO in
 * `CARD_BACKED_TUI_COMMANDS` gets a card instead of a terminal.
 */
export function isFullScreenTuiCommand(name: string): boolean {
  return FULLSCREEN_TUI_COMMANDS.has(name.replace(/^\//, "").trim().toLowerCase());
}

/** Commands the launcher must NOT answer for: Claude Code answers them itself, and the answer
 *  reaches the rich view through the `system/local_command` route that already renders
 *  `▸ … — local TUI command` blocks for `/context` and `/diff`.
 *
 *  Both entries were substitutions from the `-p` era, and both were wrong on the PTY transport:
 *  `/cost` printed a hint pointing at a repo-specific log path (a portability breach in a tool that
 *  ships generic), and `/compact` claimed "auto-compact is active in stream-json mode" — false on
 *  PTY — while blocking the only way to compact a session by hand. Neither ever reached CC: the
 *  sweep found zero trace of either in the transcript. */
// s827: `cost` moved OUT of this set — not because the launcher answers it again (it never will),
// but because this short-circuit returns before the raw-terminal + notice path, and a full-screen
// command needs that path. It is still forwarded verbatim; it just travels the full-screen route.
export const FORWARD_TO_CC: ReadonlySet<string> = new Set(["compact"]);

/** `true` when the launcher must forward this command verbatim instead of handling it. */
export function isForwardedToCc(name: string): boolean {
  return FORWARD_TO_CC.has(name.replace(/^\//, "").trim().toLowerCase());
}

/**
 * T1778 (owner ruling: it must not open the terminal; it has to be implemented as a custom UI
 * in the launcher) — the commands whose CC-owned TUI the launcher
 * DRAWS ITSELF, as a card.
 *
 * The list is what the pane says, not what it does: a command in here must never be answered with
 * "the launcher has no UI of its own for this — open the raw terminal", because it has one. One
 * table, so the follow-up screens (`/config`, `/permissions`, `/mcp`, `/model`) join it next to
 * their parser instead of each growing its own branch.
 *
 * Membership is by MEASUREMENT, as everywhere in this file: `plugin` is here because the card is
 * built against a real capture of that screen (`src/lib/tui-fixtures/plugin-tui.txt`, CC 2.1.278),
 * and `plugins` with it because that is the name Claude Code echoes for the same TUI.
 */
// T1794 (s847 batch-8): `usage` and `cost` join the table. Both were still answered by OPENING
// THE RAW TERMINAL - the launcher's own note said so - which is exactly what the ruling above
// forbids. They open ONE screen (measured s827 on 2.1.263, re-measured s847 on 2.1.278 from two
// captures: `tui-fixtures/usage-tui.txt` and `cost-tui.txt`), so they share ONE card and ONE
// parser (`parseUsageTui`).
export const CARD_BACKED_TUI_COMMANDS: ReadonlySet<string> = new Set([
  "plugin",
  "plugins",
  "usage",
  "cost",
  // B117 (2.1.296): the drafts picker, a draft's review and a new report - `pty-feedback-tui.ts`.
  "feedback",
  // B726: `/chrome`'s dialog - the generic dialog card (`pty-dialog-tui.ts`).
  "chrome",
  // B727 (2.1.332): info panels closed with Esc - the same card with no choices. (`/goal` shows one
  // bare too, but `/goal <condition>` sets a goal, so it stays an ordinary command.)
  "tasks",
  "workflows",
  "mobile",
  "ide",
  // B851 (2.1.352): the versions and one version's notes; the session's notifications.
  "changelog",
  "release-notes",
  "notifications",
  // B728 (2.1.332): Enter-and-Esc panels - Copy link, Continue, the two privacy rows.
  "passes",
  "usage-credits",
  "privacy-settings",
  // B734: typed /rewind's checkpoint list (never shown while Mizar's own Rewind drives it).
  "rewind",
  // B729: /add-dir's path field (/add-dir <path> adds at once, no model turn either way).
  "add-dir",
  // B730: /autocompact's window slider.
  "autocompact",
  // B732 (2.1.332): /theme's picker ("❯ ✔ Dark mode") and /bug's new-report field - the dialog card.
  "theme",
  "bug",
  // B737 (2.1.332): Space-toggle panels.
  "import",
  "auto-mode-setup",
  // B738 (2.1.332): the artifact browser (Attach, Copy URL).
  "artifacts",
  // B797 (2.1.334, qa-run C56): /sandbox's tabbed panel (Mode, Overrides, Config) and /access's info
  // panel. Sent as a message, /sandbox opened a turn nothing ended (a spinner over an idle Claude
  // Code, the next command held "until this turn ends").
  "sandbox",
  "access",
]);

/** `true` when the launcher mirrors this command's TUI as a card of its own. */
export function hasLauncherCard(name: string): boolean {
  return CARD_BACKED_TUI_COMMANDS.has(name.replace(/^\//, "").trim().toLowerCase());
}

// B250 B7 / B8 (QA run 2026-10-19, CC 2.1.303) - the life of a full-screen view the launcher opened.
//
// Measured: `/plugin` went out as an ordinary message, so an optimistic turn started; Claude Code
// then drew its own `Loading… (esc to interrupt)` row while the marketplace loaded, the pane showed
// that as a model turn (with the PREVIOUS command's answer as its live reply), and the Esc that
// should have closed the view was sent as an interrupt: "Interrupt sent · waiting for
// confirmation...", a `(no content)` row and "claude went quiet without a completion event". No turn
// ran. While a view the launcher sent is opening or open, CC's spinner arms no turn, the pane says
// "opening /plugin", and Esc is CC's own Esc for the view.

/** A full-screen view the launcher sent: waiting for its card (`opening`) or showing it (`open`). */
export interface FullScreenView {
  name: string;
  phase: "opening" | "open";
  since: number;
}

export type FullScreenEvent =
  | { kind: "sent"; name: string; at: number }
  | { kind: "card"; up: boolean; at: number }
  | { kind: "esc" }
  | { kind: "tick"; at: number };

/** How long a view may stay `opening` with no card before the pane stops waiting for it. */
export const FULLSCREEN_OPEN_TIMEOUT_MS = 20_000;

export function fullScreenReduce(view: FullScreenView | null, e: FullScreenEvent): FullScreenView | null {
  switch (e.kind) {
    case "sent":
      return { name: e.name.replace(/^\//, "").trim().toLowerCase(), phase: "opening", since: e.at };
    case "card":
      if (!view) return null;
      if (e.up) return view.phase === "open" ? view : { ...view, phase: "open", since: e.at };
      // The card went away after it was up: Claude Code closed the view.
      return view.phase === "open" ? null : view;
    case "esc":
      return null;
    case "tick":
      return view && view.phase === "opening" && e.at - view.since >= FULLSCREEN_OPEN_TIMEOUT_MS ? null : view;
  }
}

/** Does Claude Code's own spinner row arm a model turn? Not while a full-screen view is opening or
 *  open: that spinner is the view loading (`/plugin`'s marketplace), and nothing would end the turn. */
export function spinnerArmsTurn(view: FullScreenView | null): boolean {
  return view === null;
}

/** The window event the composer fires when it sends a full-screen command itself. */
export const FULLSCREEN_SENT_EVENT = "lc-fullscreen-sent";

/** The words of the note the composer prints when it sends a full-screen view that gets a card. */
export const CARD_PROMISE = "opens as a card here in a moment";

function isCardPromiseNote(m: RenderedMessage): boolean {
  return (
    m.role === "system" &&
    m.contentBlocks.some((b) => b.type === "system" && typeof b.text === "string" && b.text.includes(CARD_PROMISE))
  );
}

/**
 * B315 (Mac QA run, CC 2.1.309): the "opens as a card here in a moment" notes left out once the card
 * is up - the promise is kept, and a note that stayed would still promise a card after it closed
 * (`/usage` then `/cost` left two). The pane drops them when the view's card opens; a card that
 * never comes leaves the note, the only word on what was sent.
 */
export function withoutCardPromiseNotes(messages: RenderedMessage[]): RenderedMessage[] {
  return messages.some(isCardPromiseNote) ? messages.filter((m) => !isCardPromiseNote(m)) : messages;
}

/** B250 B15: built-ins Claude Code answers with a `local_command` block the pane draws (`/context`,
 *  `/diff`); B516: `/advisor [model]` the same way. B731 (measured on 2.1.332 with the transcript kept,
 *  run task 13): twelve more answer with a `<local-command-stdout>` line - in a system record or a user
 *  record, both drawn as the same row (LocalCommandRowBlock) - so none of them gets the "no UI of its
 *  own ... open the raw terminal" note. (`/fast` without usage credits opens an info panel instead: the
 *  dialog card, B727.) */
export const ANSWERS_IN_PANE: ReadonlySet<string> = new Set([
  "context", "diff", "advisor",
  "color", "output-style", "copy", "rename", "background", "focus", "recap", "tui", "voice", "fast", "list-agents", "terminal-setup",
  // B732 (2.1.332, the same probe): usage or status lines
  "btw", "cd", "fork", "reload-skills", "reload-plugins",
]);

export function answersInPane(name: string): boolean {
  return ANSWERS_IN_PANE.has(name.replace(/^\//, "").trim().toLowerCase());
}
