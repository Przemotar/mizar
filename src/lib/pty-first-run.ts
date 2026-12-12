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

/** One first-run screen: its marker row and a row Claude Code draws next to it (within `near`). */
interface Screen {
  marker: RegExp;
  partner: RegExp;
  /** rows to look for the partner: negative above the marker, positive below */
  near: number;
}
const SCREENS: Screen[] = [
  // the theme picker: "Let's get started." right above (/theme has no greeting)
  { marker: /^\s*Choose the text style that looks best with your terminal\s*$/, partner: /^\s*Let's get started\.\s*$/, near: -3 },
  // the login method of the first run: the subscription preamble above it, and no Login title
  { marker: /^\s*Select login method:\s*$/, partner: /^\s*Claude Code can be used with your Claude subscription\b/, near: -3 },
  // the security notes: their first point below
  { marker: /^\s*Security notes:\s*$/, partner: /^\s*\S?\s*Claude can make mistakes\.?\s*$/, near: 4 },
  // the terminal-setup question: its recommendation below
  { marker: /^\s*Use Claude Code's terminal setup\?\s*$/, partner: /^\s*(?:Recommended for your terminal|For the optimal coding experience)/, near: 6 },
];
/** /login's own title: its method screen belongs to the login card. */
const LOGIN_TITLE_RE = /^\s*Login\s*$/;

function partnerNear(lines: string[], at: number, s: Screen): number {
  const [from, to] = s.near < 0 ? [at + s.near, at - 1] : [at + 1, at + s.near];
  for (let i = Math.max(0, from); i <= Math.min(lines.length - 1, to); i++) {
    if (s.partner.test(lines[i]!)) return i;
  }
  return -1;
}

/** Claude Code's first-run setup on screen, as the rows-as-drawn card, or null. */
export function parseFirstRunScreen(screen: string[]): AuqMenu | null {
  const lines = screen.map((l) => (l ?? "").replace(/\s+$/, ""));
  if (findComposerBlock(lines)) return null;
  let start = -1;
  for (let i = lines.length - 1; i >= 0 && start < 0; i--) {
    for (const s of SCREENS) {
      if (!s.marker.test(lines[i]!)) continue;
      const p = partnerNear(lines, i, s);
      if (p < 0) continue;
      if (lines.slice(Math.max(0, i - 6), i).some((l) => LOGIN_TITLE_RE.test(l))) continue;
      start = Math.min(i, p);
      break;
    }
  }
  if (start < 0) return null;
  const rows = lines.slice(start).filter((l) => l.trim());
  const indent = Math.min(...rows.map((l) => l.length - l.trimStart().length));
  return {
    header: rows.map((l) => l.slice(indent)).join("\n"),
    options: [],
    tabTitles: null,
    multiSelect: false,
    source: "unreadable",
  };
}
