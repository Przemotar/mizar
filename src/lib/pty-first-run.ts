// B847 - Claude Code's first-run setup, read in the pane. A Claude Code that never finished it (a new
// machine, a new config folder) draws a theme picker, then the login method, security notes and the
// terminal-setup question before its prompt. The pane looked ready, and the first message went into
// the theme picker. The backend holds a send while one is up (src-tauri/src/first_run.rs, the same
// markers); this reader makes it an open question in the pane: the rows as drawn with Show terminal,
// the composer locked, queued messages held until it goes (`menuOnScreen`).
//
// THE SCREENS, MEASURED (2.1.332 with a fresh CLAUDE_CONFIG_DIR, 120x30 ConPTY, fixtures
// `tui-fixtures/first-run-*-2.1.332.txt`): "Let's get started." / "Choose the text style that looks
// best with your terminal" over seven theme rows and a diff preview; after Enter, "Select login
// method:" over three numbered rows (no "Login" title and no key row, so the /login card's reader
// does not take it). The security notes ("Security notes:") and "Use Claude Code's terminal setup?"
// come after a sign-in and are read from 2.1.332's strings.

// THE GUARDS (an independent review, 12.12): its words can appear in a conversation and in Claude
// Code's /login screen, and a card that takes a permission prompt's place locks the user out of
// answering it. So each screen is recognised by a PAIR of Claude Code's own first-run rows next to
// each other, never by one phrase; nothing is read while Claude Code's prompt box is on screen (the
// setup has none); and the reader runs after the /login card's (its "Select login method:" sits under
// a "Login" title with an "Esc to cancel" row, which this reader never takes).

import type { AuqMenu } from "@/lib/pty-auq/types";
import { findComposerBlock } from "@/lib/pty-activity";

// The second review (12.12): a pane under ~58 columns wraps a marker row, so rows are matched with
// their whitespace squashed and up to three rows joined (as the backend reads them); the security
// notes are a numbered list in 2.1.332 ("1. Claude can make mistakes."), and outside Apple Terminal
// the terminal-setup screen says "This changes your terminal's settings". And it runs after the
// question reader: a real permission or question prompt drawn under a reply that quotes these rows
// always wins.

/** One first-run screen: its marker row and a row Claude Code draws next to it (squashed, lower case). */
interface Screen {
  marker: string;
  partners: string[];
  /** rows to look for the partner: negative above the marker, positive below */
  near: number;
}
const SCREENS: Screen[] = [
  // the theme picker: "Let's get started." right above (/theme has no greeting)
  { marker: "choosethetextstylethatlooksbestwithyourterminal", partners: ["let'sgetstarted."], near: -5 },
  // the login method of the first run: the subscription preamble above it, and no Login title
  { marker: "selectloginmethod:", partners: ["claudecodecanbeusedwithyourclaudesubscription"], near: -6 },
  // the security notes: their first point below
  { marker: "securitynotes:", partners: ["claudecanmakemistakes"], near: 6 },
  // the terminal-setup question: its explanation below
  {
    marker: "useclaudecode'sterminalsetup?",
    partners: ["thischangesyourterminal'ssettings", "recommendedforyourterminal", "fortheoptimalcodingexperience"],
    near: 8,
  },
];
/** /login's own title: its method screen belongs to the login card. */
const LOGIN_TITLE_RE = /^\s*Login\s*$/;

const squash = (l: string) =>
  l
    .replace(/^\s*(?:\d+\.|[•·*-])\s+/, "")
    .toLowerCase()
    .replace(/\s+/g, "");
/** Does the text starting at row `i` (up to three rows, wraps joined) begin with `what`? */
function startsAt(rows: string[], i: number, what: string): boolean {
  if (!rows[i]) return false;
  return rows.slice(i, i + 3).join("").startsWith(what);
}

/** Claude Code's first-run setup on screen, as the rows-as-drawn card, or null. */
export function parseFirstRunScreen(screen: string[]): AuqMenu | null {
  const lines = screen.map((l) => (l ?? "").replace(/\s+$/, ""));
  if (findComposerBlock(lines)) return null;
  const rows = lines.map(squash);
  let start = -1;
  for (let i = rows.length - 1; i >= 0 && start < 0; i--) {
    for (const s of SCREENS) {
      if (!startsAt(rows, i, s.marker)) continue;
      const [from, to] = s.near < 0 ? [i + s.near, i - 1] : [i + 1, i + s.near];
      let p = -1;
      for (let j = Math.max(0, from); j <= Math.min(rows.length - 1, to) && p < 0; j++) {
        if (s.partners.some((w) => startsAt(rows, j, w))) p = j;
      }
      if (p < 0) continue;
      if (lines.slice(Math.max(0, i - 6), i).some((l) => LOGIN_TITLE_RE.test(l))) continue;
      start = Math.min(i, p);
      break;
    }
  }
  if (start < 0) return null;
  const kept = lines.slice(start).filter((l) => l.trim());
  const indent = Math.min(...kept.map((l) => l.length - l.trimStart().length));
  return {
    header: kept.map((l) => l.slice(indent)).join(String.fromCharCode(10)),
    options: [],
    tabTitles: null,
    multiSelect: false,
    source: "unreadable",
  };
}
