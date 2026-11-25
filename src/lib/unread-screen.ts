// B425 (owner 2026-11-02) - a newer Claude Code than the one the screen readers were tested on must
// degrade gently.
//
// Strangers update Claude Code the day it ships; the readers in `pty-auq/`, `pty-plugin-tui.ts`,
// `pty-usage-tui.ts` and friends are adapted to each release by hand (the `cc-update` skill). On an
// untested release a reader does not throw, it returns `null`, and the pane shows nothing while
// Claude Code waits on a prompt. The unknown-menu sensor (`looksLikeMenuButUnparsed`, s792 / s842)
// already turns a screen with TWO numbered rows and one of today's hint lines into the "cannot read
// this menu" card; this module covers what it cannot see when the wording moves: one option only,
// or a hint line it does not know.
//
// THE SIGNAL (cheap and conservative; all three must hold, only on a SETTLED frame, and only when
// no reader recognised the screen - the caller's job):
//   1. a numbered row under Claude Code's selection caret (`❯ 1. Yes`; Windows draws `>`), among
//      the bottom rows of the screen - a live selection is waiting for a key;
//   2. a row that asks: a key hint (`Esc to cancel`, `Enter to confirm`, `↑/↓`, `arrow keys`, ...)
//      or a question in Claude Code's prompt wording (`Do you want to ...?`, `Would you like to ...?`);
//   3. no usage-limit row (its `esc to cancel` cancels a wait, T1817).
// Only rows BELOW a prompt box count when one is on screen (Claude Code hides its prompt box while
// a prompt waits, B150), and the box is the box even when he typed `1. ...` into it.
//
// Claude Code's own list views that the launcher SENT (`/mcp`, `/hooks`, `/permissions`, `/rewind`,
// a `/model` list: the `cmd.tui` slash commands, and the full-screen views) draw a `❯ 1.` row with
// Enter / Esc hints too. They are not new screens, so from the send until the input box is back
// (`ownScreenStep`) the screen counts as recognised: no note, no log. Claude Code's background-tasks
// dialog is recognised by its own reader (`looksLikeBackgroundDialog`).
//
// FALSE NEGATIVES BY DESIGN (no note; the stuck-turn banner and the pane menu's Terminal remain):
// a prompt without numbered rows (`tui-fixtures/background-dialog.txt`, a dialog of bare caret
// rows); a prompt drawn above a visible input box (only the rows below the box count); a caret
// row above the bottom 20 rows (a very tall option list); a menu framed by rules whose first row
// is the caret row (it reads as the input box holding `1. ...`); a list view opened by keys in the
// terminal window itself (Esc Esc there opens the rewind list) - the user is in the terminal then.
//
// What it does: on an installed version NEWER than the tested one the pane shows one quiet note
// with "Show terminal"; on the tested version (or an older / unread one) it is only logged, once
// per screen shape, so the maintainer's behaviour does not change and the next report carries it.

import { compareCcVersions } from "./tui-drift";
import { findComposerBlock } from "./pty-activity";

/** `❯ 1. Yes` / `> 2) No` / `❯ 1  Submit answers` (B301's dotless form). */
const CARET_CHOICE_RE = /^\s*[❯>][\s ]*\d+(?:[.)]\s|[\s ]{2,})\s*\S/u;
/** A key hint that asks for a choice. `esc to interrupt` (the working spinner) is not one. */
const KEY_HINT_RE =
  /\b(?:Esc|Enter|Return)\s+to\s+(?:cancel|select|confirm|choose|continue|submit|go back|exit|navigate|amend|skip|dismiss|close)\b|↑\s*\/\s*↓|arrow keys/i;
/** Claude Code's prompt question (permission prompts, plan approval, dialogs). */
const QUESTION_RE = /\b(?:Do you want to|Would you like to)\b[^?]*\?/i;
/** T1817: the usage-limit rows end in "esc to cancel" too, but cancel a wait. */
const LIMIT_ROW_RE = /usage limit|continuing (?:automatically|shortly)|hit your .* limit/i;
/** A prompt's options and footer sit at the bottom; the caret is looked for only there. */
const BOTTOM_ROWS = 20;

export interface UnreadSignal {
  /** the caret row, trimmed */
  caret: string;
  /** the bottom rows with digits and carets blanked: the same prompt under another caret row or
   *  another countdown second is the same shape (the log's dedupe key). */
  shape: string;
}

/**
 * The signal of a screen that looks interactive (see THE SIGNAL above), or `null`. Says nothing
 * about whether a reader recognised the screen: call it only when none did.
 */
export function unreadPromptSignal(lines: string[]): UnreadSignal | null {
  const box = findComposerBlock(lines);
  const region = box ? lines.slice(box.row + 1) : lines;
  let last = region.length - 1;
  while (last >= 0 && !(region[last] ?? "").trim()) last--;
  const bottom = region.slice(Math.max(0, last + 1 - BOTTOM_ROWS), last + 1);
  const caret = bottom.find((l) => CARET_CHOICE_RE.test(l ?? ""));
  if (!caret) return null;
  if (bottom.some((l) => LIMIT_ROW_RE.test(l ?? ""))) return null;
  const asks = region.some((l) => KEY_HINT_RE.test(l ?? "") || QUESTION_RE.test(l ?? ""));
  if (!asks) return null;
  const shape = bottom
    .map((l) => (l ?? "").replace(/[❯>]/g, " ").replace(/\d+/g, "#").trim())
    .filter(Boolean)
    .join("|");
  return { caret: caret.trim(), shape };
}

/** What a pane does with an unread prompt: a note only on a version newer than the tested one. */
export function unreadScreenMode(installed: string | null | undefined, tested: string): "note" | "log" {
  const v = installed?.trim();
  if (!v || !/^\d+\.\d+\.\d+/.test(v)) return "log";
  return compareCcVersions(v, tested) > 0 ? "note" : "log";
}

/** What the pane's note says; `null` = no note. */
export interface UnreadScreenNote {
  installed: string;
  tested: string;
}

/** A Claude Code screen the launcher asked for: `sent` until it draws, `open` until the input box
 *  is back. */
export interface OwnScreen {
  phase: "sent" | "open";
  at: number;
}
/** A sent command that never drew a list (it printed and left) stops covering the screen. */
export const OWN_SCREEN_OPEN_WAIT_MS = 30_000;

/** One settled frame's step of the own-screen window; `null` = the screen is no longer his command's. */
export function ownScreenStep(prev: OwnScreen | null, lines: string[], signal: boolean, now: number): OwnScreen | null {
  if (!prev) return null;
  if (signal) return prev.phase === "open" ? prev : { phase: "open", at: now };
  // The view closed: the input box is back (a sub-screen without numbered rows keeps the window).
  if (prev.phase === "open") return findComposerBlock(lines) ? null : prev;
  return now - prev.at > OWN_SCREEN_OPEN_WAIT_MS ? null : prev;
}

/**
 * One settled frame's verdict: the note to show (or `null`), the shape to log (or `null`), and the
 * own-screen window after this frame. `recognised` = some reader (a question, permission, dialog,
 * plugin, usage, feedback, survey or background-tasks screen, or the unknown-menu card) took it.
 */
export function unreadScreenVerdict(
  lines: string[],
  o: { recognised: boolean; installed: string | null | undefined; tested: string; own?: OwnScreen | null; now?: number },
): { note: UnreadScreenNote | null; shape: string | null; own: OwnScreen | null } {
  const signal = o.recognised ? null : unreadPromptSignal(lines);
  const own = ownScreenStep(o.own ?? null, lines, signal !== null, o.now ?? 0);
  if (!signal || own) return { note: null, shape: null, own };
  const note = unreadScreenMode(o.installed, o.tested) === "note" ? { installed: o.installed!.trim(), tested: o.tested } : null;
  return { note, shape: signal.shape, own };
}
