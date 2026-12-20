// B850 - an MCP server's own question (MCP "elicitation"): a form to fill or a URL to open, asked by
// the server in the middle of a tool call. No reader saw it, so the pane looked busy or idle while
// Claude Code waited, and a message typed meanwhile went into the form.
//
// THE SCREENS, MEASURED (Claude Code 2.1.332, a live probe server in a 120x30 ConPTY, fixtures
// `tui-fixtures/mcp-elicitation-*-2.1.332.txt`), drawn below the (empty) prompt box:
//
//   MCP server “probe” requests your input                         <- the title (form mode)
//   Which colour do you like?                                      <- the server's message
//   ❯ * Colour: ▸ not set                                          <- the fields (a list expands
//       Note: not set                                                 under its row with →)
//     Accept    Decline
//   Esc to cancel · ↑/↓ to navigate · Backspace to unset · → to expand
//
//   MCP server “probe” wants to open a URL                         <- the title (url mode)
//   Sign in to the probe service to continue.
//   https://example.com/sign-in
//   ❯ Accept    Decline
//   Esc to cancel · ←/→ to switch
//
// The title is Claude Code's own (its strings: `MCP server “<name>” requests your input`, `... wants to
// open a URL`), with the curly quotes it draws. The card does not drive the form - its fields take
// typing, a list, Backspace - so it shows the rows as drawn with Show terminal (the unreadable card,
// s842 obs 28), and as an open question it holds sends and the queue (`menuOnScreen`).

import type { AuqMenu } from "@/lib/pty-auq/types";
import { isHintRow, offers } from "@/lib/cc-key-hints";
import { rowsBelowComposer } from "@/lib/pty-activity";

const TITLE_RE = /^\s*MCP server [“"].+[”"] (?:requests your input|wants to open a URL)\s*$/;
/** Claude Code's key row under the dialog. */
const isFooter = (l: string) => isHintRow(l) && offers(l, { esc: "cancel" });
/** How far below its title the key row may sit (a long form). */
const MAX_ROWS = 40;

/** The MCP server's question on screen, as the rows-as-drawn card, or null. */
export function parseMcpElicitation(screen: string[]): AuqMenu | null {
  const lines = rowsBelowComposer(screen).map((l) => (l ?? "").replace(/\s+$/, ""));
  let title = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (TITLE_RE.test(lines[i]!)) {
      title = i;
      break;
    }
  }
  if (title < 0) return null;
  // the key row says Claude Code is waiting on it (the title alone may be prose quoting it)
  const end = lines.findIndex((l, i) => i > title && i <= title + MAX_ROWS && isFooter(l));
  if (end < 0) return null;
  const rows = lines.slice(title, end + 1).filter((l) => l.trim());
  // the rows keep their indent relative to the title (a list's rows sit under their field)
  const indent = Math.min(...rows.map((l) => l.length - l.trimStart().length));
  return {
    header: rows.map((l) => l.slice(indent)).join("\n"),
    options: [],
    tabTitles: null,
    multiSelect: false,
    source: "unreadable",
  };
}
