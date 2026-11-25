// s804 (user-reported, with a screenshot of the TUI) — one place that tells the truth about what
// changing the effort level actually does.
//
// WHAT WAS WRONG. Three call sites (the statusline dropdown, the effort picker, `/effort <level>`)
// each wrote `/effort <level>` to the PTY and then announced "applied live, no restart". Claude Code
// does NOT apply it on the spot: it opens a confirmation asking
//
//     Change effort level?
//     Your next response will be slower and use more tokens
//     This conversation is cached for the current effort level. Switching to medium means the full
//     history gets re-read on your next message.
//     > 1. Yes, switch to medium
//       2. No, go back
//
// So the launcher asserted a state change that had not happened, while the session sat in a dialog
// the rich view cannot draw — the pane header even flipped to "NEEDS YOU" and nobody could see why.
// Same defect class as the `auto` effort label and the model the statusline invented: a UI claiming
// to know something it does not.
//
// WHAT WE DELIBERATELY DO NOT DO: auto-answer the dialog. That confirmation states a real cost —
// the conversation cache is dropped and the whole history is re-read on the next message. Clicking
// "yes" on the operator's behalf, for a dialog we never showed him, would be a worse bug than the
// one being fixed.

import { sendSessionOnly } from "@/lib/cc-global-default";

// s839 obs 3 (owner, 14:31) -- "why, and what for?". Changing the effort from the bottom bar DOCKED THE
// RAW TERMINAL under his pane and showed the command being typed. That was this function, opening
// it deliberately so the confirmation dialog above would be answerable.
//
// The dialog is gone. MEASURED on his own transcript (CC 2.1.272, a project session
// 4560f0e9…, 12:30:41Z): `/effort high` is followed immediately by
// `<local-command-stdout>Set effort level to high (saved as your default for new sessions)…` — no
// confirmation record, no dialog, applied on the spot. Same for `/model` one line earlier. So the
// terminal was being docked for a prompt that never appears, and the s804 copy promised a
// confirmation that never comes.
//
// The dock is therefore removed rather than made conditional: if a future CC reintroduces the
// confirmation, it arrives as a blocking TUI menu, which the composer's readiness gate and the AUQ
// card already surface — a mechanism that did not exist when s804 reached for the terminal.

/**
 * Send `/effort <level>` and report what actually happened.
 *
 * Returns the message the caller should show, so the wording lives in exactly one place.
 */
export async function requestEffortChange(
  sessionId: string,
  level: string,
): Promise<string> {
  // B255: this session only - CC's user-wide default is put back the moment CC saves it.
  await sendSessionOnly(sessionId, `/effort ${level}`);
  // Claude Code's own one-line answer arrives in the transcript a moment later and renders as the
  // status row; this says only that the command went out.
  return `effort -> ${level} - sent.`;
}
