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

import type { AuqMenu } from "@/lib/pty-auq/types";

const MARKERS: RegExp[] = [
  /^\s*Choose the text style that looks best with your terminal\s*$/,
  /^\s*Select login method:\s*$/,
  /^\s*Security notes:\s*$/,
  /^\s*Use Claude Code's terminal setup\?\s*$/,
];
/** Claude Code's prompt footer: once it is drawn below, the setup is over. */
const PROMPT_ROW_RE = /\? for shortcuts|shift\+tab to cycle|bypass permissions|manual mode on|auto mode on/i;
/** The row above a marker that belongs to its screen (the theme picker's greeting). */
const LEAD_RE = /^\s*(?:Let's get started\.|Claude Code can be used with your Claude subscription\b.*)\s*$/;

/** Claude Code's first-run setup on screen, as the rows-as-drawn card, or null. */
export function parseFirstRunScreen(screen: string[]): AuqMenu | null {
  const lines = screen.map((l) => (l ?? "").replace(/\s+$/, ""));
  let at = -1;
  for (let i = lines.length - 1; i >= 0 && at < 0; i--) {
    if (MARKERS.some((re) => re.test(lines[i]!))) at = i;
  }
  if (at < 0) return null;
  if (lines.slice(at + 1).some((l) => PROMPT_ROW_RE.test(l))) return null;
  let start = at;
  for (let i = at - 1; i >= Math.max(0, at - 3); i--) {
    if (LEAD_RE.test(lines[i]!)) start = i;
  }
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
