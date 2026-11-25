// Helpers for terminal-screen text shared by the menu and permission parsers: quote bars, dividers.
// B83: split out of `lib/pty-auq.ts`; import from `@/lib/pty-auq`.

/** L15 point 3 (owner, s845 09:30 screenshot; MEASURED on the audit instance 2026-09-17, CC 2.1.274,
 *  a 4-question AskUserQuestion in Polish - raw PTY bytes in
 *  `src/lib/tui-fixtures/auq-quote-bar-4q.txt`): Claude Code draws a QUOTE BAR at the start of the
 *  rows of a question block, and on a repaint it survives in front of rows that are not the
 *  question - including an option row (`|4. Type something.`).
 *
 *  What it cost, both defects from his screenshot: the bar reached the card as part of the question
 *  text (a leading `| `), and an option row wearing it did not match
 *  OPTION_RE at all, so it was swallowed as the DESCRIPTION of the option above it - which is
 *  exactly how "Type something." and "Chat about this" ended up glued into one row.
 *
 *  A bar is chrome, never content: it is stripped before anything else looks at the line. */
export const QUOTE_BAR_RE = /^(\s*)[\u2502\u2503\u258f\u2590\u258c|]\s?/;

/** T1849 item 6 (s850): is a menu's preamble the file excerpt Claude Code draws above a Write /
 *  Edit permission question (rows opened by a line number)? Such a block is DATA: its rows are
 *  the file's own lines and must stay rows (a Markdown table flattened into one sentence was the
 *  bug). Two or more rows, at least half of them numbered. */
export function isFileExcerpt(text: string): boolean {
  const rows = text.split("\n").filter((l) => l.trim());
  if (rows.length < 2) return false;
  const numbered = rows.filter((l) => /^\s*\d+\s/.test(l)).length;
  return numbered * 2 >= rows.length;
}

export function stripQuoteBar(line: string): string {
  return line.replace(QUOTE_BAR_RE, "$1");
}

export const DIVIDER_RE = /^[\s─—_=–-]+$/;
