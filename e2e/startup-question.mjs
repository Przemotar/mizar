// L13 point 3 (finding s844 22:05) — why `accept.mjs` failed on a FRESH throwaway dir, and the
// policy that fixes it.
//
// ## What was measured (2026-09-16, CC 2.1.273, macOS)
//
// A fresh dir ALWAYS gets Claude Code's workspace-trust dialog. Captured live under a bare PTY:
// the dialog is painted 0.22 s after spawn, its caret defaults to "No, exit", and the affirmative
// row sits one row BELOW it. The launcher reads that exact screen correctly - the capture is
// shipped as `src-tauri/tests/fixtures/pty-screens/trust-dialog-2.1.273.txt` and
// `pty_transcript::tests::the_2_1_273_fresh_dir_trust_dialog_is_read_and_driven` drives it to
// `MoveDownThenConfirm(1)` - and its watchdog answers it within its confirm window.
//
// So the recipe's bug is a RACE, not a parser: `accept.mjs` waited for the composer ELEMENT (which
// the launcher renders while the dialog is still up) and typed immediately. The launcher then did
// the right thing and REFUSED the send - "session not started: Claude Code is waiting for an answer
// to its own start-up question" - and the recipe, having no retry, sat out its 90 s transcript wait
// and reported a red about a launcher that was behaving correctly.
//
// ## The fix, and what it must NOT be
//
// The guard stays exactly as it is (it is the thing that stops a blind CR from answering "No, exit"
// and killing the session), the fresh-dir rule stays (the probe identifies the session by the
// NEWEST jsonl in the project dir), and `~/.claude.json` is NOT written to: pre-trusting a folder
// on the owner's machine outside the recipe is the FALSE ZERO this card names, and `pty-auq.ts`
// already states the launcher's rule that trusting a folder is his click.
//
// What changes is the recipe: the priming send is RETRIED while the launcher says the start-up
// question is what stopped it, so the send lands the moment the launcher's own watchdog has
// answered the dialog. A retry is only allowed for that reason - any other refusal is a real red.

/** The launcher's own refusal text, and the dialog rows behind it. Lower-cased comparison. */
const STARTUP_QUESTION_MARKERS = [
  "session not started",
  "waiting for an answer to its own start-up question",
  "yes, i trust this folder",
  "is this a project you created or one you trust",
];

/** Does this pane text say the session is parked on Claude Code's own start-up question? */
export function looksLikeStartupQuestion(text) {
  if (typeof text !== "string" || !text) return false;
  const t = text.toLowerCase();
  return STARTUP_QUESTION_MARKERS.some((m) => t.includes(m));
}

/**
 * s850 (3 reds in 11 runs): the priming message WAS delivered and Claude Code was mid-turn (spinner
 * "…(20s · esc to interrupt)", the launcher's "written, not confirmed by the session"), but the first
 * turn took longer than one wait window, so the transcript directory did not exist yet and the run
 * went red about a launcher that had worked. A live turn is not a refusal: wait for it, never retype
 * (a second "say ok" would be a second message).
 */
const LIVE_TURN_MARKERS = ["esc to interrupt", "written, not confirmed by the session"];

/** Does this pane text show the primed message is being worked on right now? */
export function looksLikeLiveTurn(text) {
  if (typeof text !== "string" || !text) return false;
  const t = text.toLowerCase();
  return LIVE_TURN_MARKERS.some((m) => t.includes(m));
}

/** Extra seconds to wait for the transcript while the primed turn is visibly running. */
export const LIVE_TURN_WAIT_SECONDS = 90;

/** How many times the priming message may be typed before the run is a red. */
export const MAX_PRIMING_ATTEMPTS = 5;

/** Seconds to wait for the transcript directory after each attempt (the dialog is answered in ~1 s). */
export const PRIMING_WAIT_SECONDS = 20;

/**
 * What the recipe does after an attempt.
 *   "done"    - the transcript directory appeared: the message landed.
 *   "retry"   - the launcher is holding the send for the start-up question, and attempts are left.
 *   "wait"    - the message landed and the turn is visibly running: wait longer, do not retype.
 *   "failed"  - anything else: out of attempts, or a refusal that is NOT the start-up question.
 */
export function nextPrimingAction({ transcriptDirExists, paneText, attempt }) {
  if (transcriptDirExists) return "done";
  if (looksLikeStartupQuestion(paneText)) return attempt >= MAX_PRIMING_ATTEMPTS ? "failed" : "retry";
  if (looksLikeLiveTurn(paneText)) return "wait";
  return "failed";
}
