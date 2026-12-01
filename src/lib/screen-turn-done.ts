// B317 (Mac QA run, Claude Code 2.1.309, C01 / C04 / C43): Claude Code repaints its screen at the
// end of a turn - the spinner leaves, its done line `✻ Baked for 3s · done 3:34 PM` sits above the
// prompt box, the footer says `? for shortcuts` - and writes the turn's last transcript records (the
// closing reply, `turn_duration`) seconds later. The pane read the turn as open until those records
// landed: a spinner on its own clock and "working" in the header for 2-5 s on an idle session.
//
// The screen is the earlier witness. Its done line ends the turn when it is the LAST thing drawn
// above the prompt box (only blank rows and right-aligned chrome such as `◐ medium · /effort` below
// it): after a send the old done line has his prompt and the new work below it, so it cannot match.
// The caller adds the second half of the proof - this turn's spinner was on screen first.

import { findComposerBlock } from "@/lib/pty-activity";
import { isPromptRule } from "@/lib/prompt-rule";

/** `✻ Baked for 3s · done 3:34 PM`, `✻ Sautéed for 26m 11s · done 12:57`, `✻ Brewed for 1s · done
 *  15:00 · 1 shell still running` (MEASURED fixtures); a short turn with no verb, `✻ done 12:56`; the
 *  clock as the locale writes it (`3.34 p.m.`). */
const DONE_ROW_RE =
  /^\s*[✀-➿*·]?\s*(?:\p{L}[\p{L}'’-]+ for \d[\dhms ]*\s*·\s*)?done\s+\d{1,2}[:.]\d{2}(?:\s*[ap]\.?\s?m\.?)?(?:\s*·.*)?\s*$/iu;
/** A row drawn at the right edge (the effort indicator, a background-task count): not content. */
const RIGHT_CHROME_RE = /^\s{16,}\S/;
/** B707: Claude Code's fullscreen view scrolled up away from the end shows its 'Jump to bottom' pill
 *  (2.1.332's bundle; '(click)' / 'fn+' beside it) - what is drawn above the prompt box is then an
 *  older part of the conversation, and an old turn's done row there ends nothing. */
const SCROLLED_PILL_RE = /Jump to bottom/;
// B530: the same rule as the composer finder (a named session's rule carries its name)
const isRule = (l: string) => isPromptRule(l);

/** The done row when it is the last content above the prompt box, else null. */
export function findScreenTurnDone(lines: string[]): string | null {
  if (lines.some((l) => SCROLLED_PILL_RE.test(l))) return null;
  const box = findComposerBlock(lines);
  if (!box) return null;
  // the prompt row sits under the box's opening rule
  let i = box.row - 1;
  if (!isRule(lines[i] ?? "")) return null;
  for (i -= 1; i >= 0; i--) {
    const row = lines[i] ?? "";
    if (!row.trim() || RIGHT_CHROME_RE.test(row)) continue;
    return DONE_ROW_RE.test(row) ? row.trim() : null;
  }
  return null;
}

/**
 * The decision StreamView makes on a done row: end the turn only when THIS turn's spinner was seen
 * on screen first (`spinnerTurn` = the start of the turn whose spinner was seen). For an open turn
 * that is the turn's own start; a turn the spinner armed and its leaving closed (`parserClosedTurn`)
 * has its spinner row gone already, but its turn end is still owed to the header. A pane mounted on
 * an idle screen, or a send whose spinner has not been drawn yet, never ends a turn here.
 * Review S1: the row must differ from the one on screen when that spinner came (`armDoneRow`) - a
 * wrong end cannot be undone (the turn's own spinner then reads as a leftover, stale-status.ts).
 * Review S2: never during a compaction (B181: it ends quietly, with no turn-done sound).
 */
export function screenEndsTurn(args: {
  doneRow: string | null;
  turnInProgress: boolean;
  turnStartedAt: number | null;
  spinnerTurn: number | null;
  parserClosedTurn: number | null;
  armDoneRow?: string | null;
  compacting?: boolean;
}): boolean {
  if (!args.doneRow || args.spinnerTurn === null || args.compacting) return false;
  if (args.doneRow === args.armDoneRow) return false;
  return args.turnInProgress ? args.spinnerTurn === args.turnStartedAt : args.spinnerTurn === args.parserClosedTurn;
}
