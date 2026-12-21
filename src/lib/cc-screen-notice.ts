// B573 (g) (QA C43, Claude Code 2.1.329): Claude Code's one-line notices drawn just above its prompt
// box that no transcript record carries - the screen is their only source, and the pane dropped
// them. MEASURED (C43): after "Use this MCP server" on the new-project-MCP card, in a folder not
// explicitly trusted, the row right above the prompt box's top rule read
//
//   your MCP server choices apply to this session only (workspace not explicitly trusted; .claude/
//   settings.local.json is gated) · to persist, add them to enabledMcpjsonServers in ~/.claude/settings.j…
//
// (one row, cut by Claude Code at the screen's width). Only known notices are read, and only in the
// rows just above the prompt box: a reply quoting the words higher up is not one.

import { findComposerBlock } from "@/lib/pty-activity";

interface KnownNotice {
  /** the notice's opening words, as drawn (compared case-insensitively) */
  head: string;
  /** the words after which the screen may cut the row; restored whole when the cut falls in them */
  tail?: { from: string; whole: string };
}

const KNOWN: KnownNotice[] = [
  {
    head: "your MCP server choices apply to this session only",
    tail: { from: "· to persist", whole: "· to persist, add them to enabledMcpjsonServers in ~/.claude/settings.json" },
  },
  // B871 (2.1.352): `/buddy` outside its fullscreen view answers only with this row, for a few seconds
  { head: "Buddies need fullscreen." },
];

/** How many rows above the prompt box's top rule a notice may sit (stacked notices). */
const ROWS_ABOVE = 3;

/** A notice read: `key` names its kind (a re-cut row after a resize is the same notice), `text`
 *  its words made whole. */
export interface ScreenNotice {
  key: string;
  text: string;
}

/** The notice's words made whole: a row cut by the screen ("…") gets its known tail back. */
function wholeNotice(row: string, known: KnownNotice): string {
  let text = row.trim().replace(/\s*\[-\]$/, ""); // the mark that folds the notice away
  const cut = text.endsWith("…");
  if (cut) text = text.slice(0, -1).trimEnd();
  if (known.tail) {
    const from = known.tail.from;
    const at = text.indexOf(from);
    if (at >= 0) text = text.slice(0, at).trimEnd();
    else if (cut) {
      // cut inside the tail's opening words ("… is gated) · to p", "… is gated) ·"): they go
      for (let n = from.length - 1; n >= 1; n--) {
        if (text.endsWith(from.slice(0, n))) {
          text = text.slice(0, -n).trimEnd();
          break;
        }
      }
      // cut before the tail: keep a closed parenthetical, drop a half one
      const open = text.indexOf("(", known.head.length);
      if (open >= 0 && !text.includes(")", open)) text = text.slice(0, open).trimEnd();
    }
    if (at >= 0 || cut) text = `${text} ${known.tail.whole}`;
  }
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A known Claude Code notice in the rows just above its prompt box, whole; null when none. The scan
 *  stops at the first row there that is no known notice (a reply's line above the box). */
export function extractScreenNotice(lines: string[]): ScreenNotice | null {
  const box = findComposerBlock(lines);
  if (!box) return null;
  const rule = box.row - 1; // the prompt box's top rule
  for (let i = rule - 1; i >= Math.max(0, rule - ROWS_ABOVE); i--) {
    const row = (lines[i] ?? "").trim();
    if (!row) continue;
    const known = KNOWN.find((k) => row.toLowerCase().startsWith(k.head.toLowerCase()));
    return known ? { key: known.head, text: wholeNotice(row, known) } : null;
  }
  return null;
}
