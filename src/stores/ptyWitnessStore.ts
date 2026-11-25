// s841 point 1 - what the OPERATOR actually typed into a PTY session, as witnessed by the launcher.
//
// The amber "Unsent text in claude's terminal input" bar was reported three times for text the
// owner never typed (s837, s839, s841 obs 17). Every fix so far argued from how the screen LOOKS:
// Claude Code draws its own suggestion dim (SGR 2), so dim text is not his.
//
// MEASURED s841: the same bytes prove that rule is not enough. Replayed offline (a real 2.1.272
// Haiku session at his 61x17 grid, direct PTY and `pty_host: tmux` alike) the ghost row comes out
// dim and the parser calls it a suggestion; live in the launcher, with the CLI's predicted next
// prompt on screen ("no tmux needed", audit instance 21:52), the amber bar fired anyway. A rule
// that depends on one attribute of a repainting TUI surviving into one more buffer cannot carry a
// claim about who wrote something.
//
// This store carries the other half, which depends on no attribute at all: every byte the operator
// sends to a session passes through the launcher (the composer's submit path, or a keystroke in
// the terminal tile), so the launcher can simply remember what he typed. Only text it witnessed
// him type may wear a bar that says he left it behind.
//
// Unknown is not zero, and it is not a licence either: `witnessed()` returns `null` when this
// session has no record at all (resumed into a fresh launcher process, or driven by a script), and
// the caller then declines to make the claim - the text still reaches the operator as the composer
// ghost, which is where Claude Code draws it too.

import { create } from "zustand";

/** Printable text the operator has sent to the PTY since the last submit, per session. */
interface WitnessState {
  bySession: Record<string, string | undefined>;
  /** Operator keystrokes / pasted text on their way to the PTY. */
  note: (sessionId: string, data: string) => void;
  /** A submit (CR) went out: the composer row is empty again from the operator's side. */
  reset: (sessionId: string) => void;
  /** What the operator typed since the last submit; `null` = no record for this session. */
  witnessed: (sessionId: string) => string | null;
  /** Does `text` on the CLI's composer row match what the operator typed? */
  isWitnessed: (sessionId: string, text: string) => boolean | null;
}

/** Escape sequences (arrows, bracketed-paste markers, mouse reports) are not typed characters. */
// eslint-disable-next-line no-control-regex
const ESCAPE_SEQUENCE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|.)/gu;
/** Only the characters that end up ON the composer row are worth remembering. */
// eslint-disable-next-line no-control-regex
const PRINTABLE = /[^\x00-\x1f\x7f]/gu;
/** A rolling cap: a composer row is short, and an unbounded per-session string is a leak. */
const MAX_WITNESS = 4096;

/** Compare the way a terminal does: a redraw may re-wrap and re-space the same text. */
function normalise(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** B44: Claude Code turns a pasted image path or a long paste into a placeholder on its input row
 *  (`[Image #1] [Image #2]<text>`); the launcher witnessed the PATH, never the placeholder. */
const ATTACHMENT_PLACEHOLDER = /\[(?:Image|Pasted text)\b[^\]]*\]/gu;

export const usePtyWitnessStore = create<WitnessState>((set, get) => ({
  bySession: {},
  note: (sessionId, data) => {
    // B44: a line break inside the text is a space on the row, not nothing - the composer's
    // payload is `<text>\n\n<attachment paths>`, and dropping the breaks glued the words together.
    const printable = (
      data.replace(ESCAPE_SEQUENCE, "").replace(/[\r\n]+/gu, " ").match(PRINTABLE) ?? []
    ).join("");
    const submitted = data.includes("\r") || data.includes("\n");
    set((s) => {
      const prev = s.bySession[sessionId] ?? "";
      // Everything before the CR was typed, then sent: only what follows it is still on the row.
      const next = submitted ? printable.trim() : prev + printable;
      return {
        ...s,
        bySession: { ...s.bySession, [sessionId]: next.slice(-MAX_WITNESS) },
      };
    });
  },
  reset: (sessionId) => set((s) => ({ ...s, bySession: { ...s.bySession, [sessionId]: "" } })),
  witnessed: (sessionId) => get().bySession[sessionId] ?? null,
  isWitnessed: (sessionId, text) => {
    const seen = get().bySession[sessionId];
    if (seen === undefined) return null; // no record: cannot tell
    if (!normalise(text)) return true; // an empty row claims nothing
    // B44: the placeholders are Claude Code's words for an attachment, not text to look up.
    const needle = normalise(text.replace(ATTACHMENT_PLACEHOLDER, " "));
    if (!needle) return normalise(seen) !== ""; // only attachments: the operator's if anything was sent
    return normalise(seen).includes(needle);
  },
}));
