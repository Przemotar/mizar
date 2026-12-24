// B15 (owner, 2026-09-29): his message is drawn with Markdown, and Markdown joins lines that are
// separated by a single newline - so seven lines he typed with Shift+Enter read as one paragraph.
// What he typed is what the bubble shows: every single newline outside a code fence becomes a hard
// break. Blank lines, lists and fences keep their Markdown meaning.

const FENCE_RE = /^\s*(```|~~~|\$\$\s*$)/;
const BLOCK_START_RE = /^\s*([-*+]\s|\d+[.)]\s|#{1,6}\s|>|\|)/;
// B250 B4 (the assistant's text uses this too): a line that is a block of its own - a heading, a
// table row, a thematic break - takes no break (a backslash would print), nor does a line above a
// setext underline (`===` / `---` would stop being one).
const OWN_BLOCK_RE = /^\s*(#{1,6}\s|\||(?:[-*_]\s*){3,}$)/;
const SETEXT_RE = /^\s*(=+|-+)\s*$/;
const QUOTE_RE = /^(?:\s*>)+\s?/;
const quoteDepth = (line: string): number => (line.match(QUOTE_RE)?.[0].match(/>/g) ?? []).length;
/** An odd run of backslashes or two spaces at the end: CommonMark's own hard break. */
const HAS_BREAK_RE = /(?:^|[^\\])(?:\\\\)*\\$| {2,}$/;

/** `typed`: his own words, where a backslash at a line's end is one he wrote (a shell command over several
 *  lines), not a break: Markdown took it, and the bubble showed the command without them. */
export function withHardBreaks(text: string, { typed = false }: { typed?: boolean } = {}): string {
  const lines = text.split("\n");
  let inFence = false;
  return lines
    .map((line, i) => {
      if (FENCE_RE.test(line)) {
        inFence = !inFence;
        return line; // a fence line is never a line of prose
      }
      const next = lines[i + 1];
      if (inFence || next === undefined) return line;
      // B520: a line that already ends in a hard break keeps it (a second backslash would print).
      const own = HAS_BREAK_RE.test(line);
      if (own && !(typed && line.endsWith("\\"))) return line;
      // B520: two lines at the same quote depth are prose of one quote: Claude Code keeps each on
      // its own row, so they are judged by what follows their `>` marks.
      const depth = quoteDepth(line);
      const takesBreak =
        depth > 0 && quoteDepth(next) === depth
          ? breaksBefore(line.replace(QUOTE_RE, ""), next.replace(QUOTE_RE, ""))
          : breaksBefore(line, next);
      const kept = own ? `${line}\\` : line.replace(/\s+$/, "");
      return takesBreak ? `${kept}\\` : own ? kept : line; // CommonMark hard break
    })
    .join("\n");
}

function breaksBefore(line: string, next: string): boolean {
  if (!line.trim() || !next.trim()) return false; // a paragraph break already
  // A next line that starts its own block (list item, heading, quote, table row, fence) ends
  // this paragraph anyway, and a backslash before it would print as a literal `\`.
  if (FENCE_RE.test(next) || BLOCK_START_RE.test(next)) return false;
  return !(OWN_BLOCK_RE.test(line) || OWN_BLOCK_RE.test(next) || SETEXT_RE.test(next));
}
