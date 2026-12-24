// s836 point 13 (owner incident, 16:13) — every AUTOMATIC write into a claude PTY goes through
// this module. Two rules the incident bought:
//
//   1. Ctrl+C (\x03) is NEVER an automatic write. The operator clicked "Clear" on the unsent-text
//      bar; the handler sent \x03; claude code interrupted the running turn AND stopped two live
//      subagents. An interrupt is a user decision, not a side effect of tidying an input line.
//   2. Every automatic write carries a REASON, logged by the Rust command (reason and size; B264
//      removed the opt-in keystroke file log), so "the terminal types by itself" is answerable.
//
// MEASURED, not assumed (Claude Code v2.1.270, live PTY probe, s836 16:20-16:26, pyte screen dump):
//
//   idle  : typed "ZZPROBEZZ" -> composer row read `> ZZPROBEZZ`; after \x15 the row read `>` with
//           the rotating placeholder back and the hint "Ctrl+Y to paste deleted text". Nothing else
//           on the screen changed.
//   BUSY  : turn running ("Fiddle-faddling..."), typed "ZZPROBEZZ", sent \x15 -> composer cleared,
//           the spinner kept running and the turn COMPLETED normally ("Thought for 33s" + the full
//           answer 25 s later). So Ctrl+U is safe mid-turn; that is why the Clear / move-to-input
//           buttons stay enabled instead of being disabled during a turn.
//
// The same probe is why the prompt separator is U+00A0 in the composer parser: claude code writes
// `❯ `, not a plain space.

import { useTabsStore } from "@/stores/tabsStore";
import { ptySendKeys } from "@/lib/tauri";

/** The measured safe way to clear claude's input line. Ctrl+U. Never \x03. */
export const SAFE_LINE_CLEAR = "\x15";

/** B202, MEASURED (Claude Code 2.1.300, live PTY, 2026-10-15): Ctrl+U clears only the line the
 *  cursor is on and does nothing at column 0, so "one Ctrl+U per line" left every earlier line of a
 *  multi-line input in place (the owner's 2026-10-14 report: 782 of 815 characters stayed after a
 *  tray Remove and went in as a cut message). Backspace x n then forward Delete x n empties the
 *  whole input wherever the cursor sits; the extra keys on an empty input do nothing, and neither
 *  interrupts a running turn. `n` covers the text the caller expects there, never less than 256. */
export function inputClearKeys(text = ""): string {
  const n = Math.min(Math.max(text.length + text.split("\n").length + 32, 256), 16384);
  return "\x7f".repeat(n) + "\x1b[3~".repeat(n);
}

/**
 * Reasons are short, stable tokens so the log can be grouped with grep/jq.
 *
 * T1773: the LIST is a value, not only a type, so a test can ask the question the owner asked —
 * "what does the launcher type by itself, and when" — of the code instead of of a log.
 */
export const PTY_AUTO_WRITE_REASONS = [
  "composer-clear",
  "composer-move-to-input",
  "composer-clear-after-interrupt",
  // B890: Ctrl+S, Claude Code's own stash: text it holds that the screen shows only in part
  "input-stash",
  // B48: Claude Code answered `Unknown command` and put the text back in its input line; the text
  // goes to the launcher's input box instead, so the line is cleared (Ctrl+U, never an interrupt).
  "unknown-command-to-input",
  // the same for a message a hook refused (2.1.358 puts its text back)
  "hook-blocked-to-input",
  // B215: Esc before a reply made Claude Code rewind and put the message back in its input line; the
  // text goes to the launcher's box, so the line is cleared (the next send would be glued to it).
  "interrupt-to-input",
  // T1813: the operator clicked Send on a message stranded in claude's input line - one Enter.
  "composer-send",
  // T1855: a launcher send whose Enter was lost (the text sits in claude's input line, unconfirmed)
  // gets ONE more Enter, and only once the input line shows the whole message.
  "stranded-enter",
  "auq-answer",
  "auq-submit",
  "permission-mode-cycle",
  "subagent-view-open",
  // B13: the keys that walk CC's agents list into a subagent's view and back, for a message the
  // operator typed in the launcher's view of that subagent.
  "subagent-direct-send",
  "stop-auto-continue",
  // T1778: the `/plugin` TUI card. Two reasons, because the log has to tell "the operator picked a
  // row in the card" apart from "the operator left the screen" — the second one is CC's own Esc.
  "plugin-tui-select",
  "plugin-tui-back",
  // T1794: the /usage = /cost report card. The period keys CC prints (d / w) and its own Esc.
  "usage-tui-period",
  "usage-tui-back",
  // B250 B3: the report's own `r to retry` while its per-model breakdown is unavailable (2.1.303).
  "usage-tui-retry",
  // B250 B8: Esc pressed in the pane while a full-screen slash view is opening or open closes that
  // view with Claude Code's own Esc - never an interrupt of a model turn there is none of.
  "fullscreen-view-esc",
  // B117: the /feedback card - open a row, discard (CC's d), type a new report, Send (the review
  // screen's Enter - the only one that reaches Anthropic), and CC's own Esc.
  "feedback-tui-open",
  "feedback-tui-discard",
  "feedback-tui-text",
  "feedback-tui-send",
  "feedback-tui-back",
  // B726: a CC dialog with unnumbered choices (/chrome and its kind) - a choice, and its Esc.
  "dialog-tui-select",
  "dialog-tui-close",
  // B797: a tabbed panel's ←/→ (/sandbox's Mode, Overrides, Config).
  "dialog-tui-tab",
  // B729: the text a dialog's field takes (/add-dir's path), then its Enter.
  "dialog-tui-text",
  // B147: the tray's Remove clears a message Claude Code never queued out of its input line (Ctrl+U).
  "tray-remove",
  // B633: Rewind to here - the keys that walk Claude Code's own /rewind list and menu, and the
  // input line emptied after his message came back into it (the words go to the launcher's box).
  "rewind-drive",
  "rewind-to-input",
] as const;

export type PtyAutoWriteReason =
  | "composer-clear"
  | "interrupt-to-input"
  | "composer-move-to-input"
  | "input-stash"
  | "composer-clear-after-interrupt"
  | "unknown-command-to-input"
  | "hook-blocked-to-input"
  | "composer-send"
  | "stranded-enter"
  | "auq-answer"
  | "auq-submit"
  | "permission-mode-cycle"
  | "subagent-view-open"
  | "subagent-direct-send"
  // T1773: Claude Code's own Esc, sent for the operator when he has set the agent to resume
  // quietly (or when he clicks the affordance). Never a message - one key, and CC's own.
  | "stop-auto-continue"
  | "plugin-tui-select"
  | "plugin-tui-back"
  | "usage-tui-period"
  | "usage-tui-back"
  | "usage-tui-retry"
  | "fullscreen-view-esc"
  | "feedback-tui-open"
  | "feedback-tui-discard"
  | "feedback-tui-text"
  | "feedback-tui-send"
  | "feedback-tui-back"
  | "dialog-tui-select"
  | "dialog-tui-close"
  | "dialog-tui-tab"
  | "dialog-tui-text"
  | "tray-remove"
  // B621: his Stop - a queue Claude Code handed back, or a send stranded in its input line, went to the box.
  | "stop-draft"
  // B517: Esc on Claude Code's /login screen (the login card's Cancel).
  | "login-cancel"
  | "rewind-drive"
  | "rewind-to-input";

/** Anything the operator did not type with his own keyboard. Logged with its reason. */
export async function ptyAutoWrite(
  sessionId: string,
  keys: string,
  reason: PtyAutoWriteReason,
): Promise<void> {
  if (keys.includes("\x03")) {
    // Defence in depth: no automatic path may ever interrupt a turn (see rule 1 above).
    throw new Error(`ptyAutoWrite refused Ctrl+C (reason=${reason})`);
  }
  return ptySendKeys(sessionId, keys, reason);
}

/** Clear claude's TUI input the measured-safe way (works while a turn is running). `held` is the
 *  text the caller expects in it (B202: sizes the clear; a short default when unknown). */
export async function ptyClearInputLine(
  sessionId: string,
  reason: PtyAutoWriteReason,
  held = "",
): Promise<void> {
  return ptyAutoWrite(sessionId, inputClearKeys(held), reason);
}

/** A folded paste or a picture stands in the line as its label (`[Pasted text #1 +66 lines]`): the
 *  screen's text is not what would be sent. */
const LABEL_RE = /\[(?:Pasted text|Image|File) #\d+/i;
/** Is the text on screen the whole of what Claude Code's input line holds? */
export const wholeOnScreen = (text: string, cut = false): boolean => !cut && !LABEL_RE.test(text);

/** Claude Code's own stash (Ctrl+S, measured on 2.1.353): the line empties, whatever it holds, and comes
 *  back by itself after the next message. */
export async function stashInputLine(sessionId: string): Promise<void> {
  return ptyAutoWrite(sessionId, "\x13", "input-stash");
}

/** Move the unsent text of Claude Code's own input line into the message box of the session's pane, then empty the
 *  line (s836 point 13: never an interrupt). The line is emptied only once a box took the text, and never
 *  when the screen shows only a part of it: words are never lost. */
export function moveInputLineToBox(sessionId: string, text: string): boolean {
  if (!wholeOnScreen(text)) return false;
  const tabId = useTabsStore.getState().tabs.find((t) => t.session?.session_id === sessionId)?.tabId;
  const detail: { name: string; content: string; tabId?: string; handled?: boolean } = { name: "tui-composer", content: text, tabId };
  window.dispatchEvent(new CustomEvent("lc-insert-prompt", { detail }));
  if (!detail.handled) return false;
  void ptyClearInputLine(sessionId, "composer-move-to-input", text).catch((err) => console.warn("composer clear (move-to-input) failed", err));
  return true;
}
