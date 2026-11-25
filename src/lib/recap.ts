// B493 (19): Claude Code prints its recap of the session as `※ recap: …`; the pane drew the text
// as a grey italic line with no label. A system row carrying this title is drawn with a small
// "recap" label in front (SystemTextMessage), on the live path and in a replayed history alike.
//
// B527 (owner 2026-11-18, the maintainer's pick R2): the LATEST recap is a "While you were away" card above the
// input (where he looks when he comes back) until he sends or closes it; the conversation keeps a
// thin "recap <time>" marker that opens the text. Claude Code writes a recap 3 minutes after a turn
// ends with nothing new (measured on 2.1.327, --bg sessions); off: `awaySummaryEnabled: false`.
//
// B534 (owner 2026-11-18, seeing the recap twice: "remove the marker, keep only the card that goes
// away after I write"): the conversation draws no recap row at all; the card is the recap's only place.
import type { RenderedMessage } from "./claude-session";

export const RECAP_TITLE = "lc:recap";

/** Claude Code's hint on its first three recaps of a session; the card's tooltip says it instead. */
const OFF_HINT = /\s*\(turn off recaps in \/config\)\s*$/i;

export function cleanRecap(text: string): string {
  return text.replace(OFF_HINT, "").trim();
}

/** B534: a recap row (never drawn in the conversation; the card above the input reads it). */
export function isRecapRow(m: RenderedMessage): boolean {
  const b = m.role === "system" ? m.contentBlocks[0] : undefined;
  return !!b && b.type === "system" && b.title === RECAP_TITLE;
}

export interface OpenRecap {
  id: string;
  text: string;
  ts: number;
}

/** The latest recap when nothing came after it (no send of his, no new turn); else null. */
export function latestOpenRecap(messages: RenderedMessage[]): OpenRecap | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "user" || m.role === "assistant") return null;
    const b = m.contentBlocks[0];
    if (b && b.type === "system" && b.title === RECAP_TITLE) {
      const text = cleanRecap(b.text);
      return text ? { id: m.id, text, ts: m.timestamp } : null;
    }
  }
  return null;
}
