// B430 stage 3 (docs/redesign/b430/SPEC.md): line comments on a session's changes and the message
// "Send N comments" composes. Pure: the store keeps the comments, the view draws them, this module
// picks a comment's line text from the drawn hunks and writes the message.
//
// The message (SPEC § What it looks like):
//
//   Review of my changes (N comments):
//
//   src/app.ts:42
//   > <the line(s), trimmed to 3>
//   <comment>
//
//   ...
//
//   Address each comment, then tell me what you changed.
//
// A range reads `path:41-45`; a removed line (the old side) `path:38 (removed)`, numbered as the
// file was before. Order: by file (the list's order, else by path), then by where the line sits in
// the new file (a removed line sits where it was cut out).

import type { DiffRow } from "./new-diff";

/** "new" = a line of the file as it is now (added or unchanged); "old" = a removed line. */
export type CommentSide = "new" | "old";

export interface ReviewComment {
  id: string;
  path: string;
  side: CommentSide;
  /** Line numbers on that side, start <= end. */
  start: number;
  end: number;
  /** The lines' text when the comment was written (quoted in the message). */
  lines: string[];
  body: string;
  /** Where the comment sorts in the file: a new-side line number (a removed line: the next one). */
  sortLine: number;
  /** The scope it was written in (a removed line's old numbers depend on it). */
  scope: string;
  createdAt: number;
  /** Set by a send; a sent comment stays, dimmed. */
  sentAt?: number;
}

export const CLOSING_LINE = "Address each comment, then tell me what you changed.";
/** Quoted lines per comment; a longer range shows the first ones and how many more. */
export const QUOTE_LINES = 3;
/** A quoted line longer than this ends in an ellipsis. */
export const QUOTE_LINE_CHARS = 200;

/** The row's own side and number (a gap or a row without a number on its side has none). */
export function rowAnchor(r: DiffRow): { side: CommentSide; line: number } | null {
  if (r.t === "del") return r.old === null ? null : { side: "old", line: r.old };
  return r.new === null ? null : { side: "new", line: r.new };
}

/** The drawn lines of [start, end] on one side, from the file's hunks (Rust's, the same diff that counted). */
export function linesOf(hunks: readonly (readonly DiffRow[])[], side: CommentSide, start: number, end: number): string[] {
  const out: string[] = [];
  for (const h of hunks) {
    for (const r of h) {
      const a = rowAnchor(r);
      if (a && a.side === side && a.line >= start && a.line <= end) out.push(r.text);
    }
  }
  return out;
}

/** Where a line sorts among the new file's lines: its own number, or (a removed line) the next new one. */
export function sortLineOf(hunks: readonly (readonly DiffRow[])[], side: CommentSide, line: number): number {
  if (side === "new") return line;
  for (const h of hunks) {
    for (let i = 0; i < h.length; i++) {
      const r = h[i]!;
      if (r.t !== "del" || r.old !== line) continue;
      for (let j = i + 1; j < h.length; j++) if (h[j]!.new !== null) return h[j]!.new! - 0.5;
      for (let j = i - 1; j >= 0; j--) if (h[j]!.new !== null) return h[j]!.new! + 0.5;
      return line;
    }
  }
  return line;
}

/** "42", "41-45". */
export function lineLabel(c: Pick<ReviewComment, "start" | "end">): string {
  return c.start === c.end ? String(c.start) : `${c.start}-${c.end}`;
}

/** The quote: common indentation dropped, trailing space trimmed, at most QUOTE_LINES lines. */
export function quoteOf(lines: readonly string[]): string[] {
  const clean = lines.map((l) => l.replace(/\s+$/, ""));
  const indents = clean.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  const cap = (l: string) => (l.length > QUOTE_LINE_CHARS ? l.slice(0, QUOTE_LINE_CHARS - 1) + "…" : l);
  const body = clean.map((l) => cap(l.slice(Math.min(cut, /^[ \t]*/.exec(l)![0].length))));
  if (body.length <= QUOTE_LINES) return body;
  const more = body.length - (QUOTE_LINES - 1);
  return [...body.slice(0, QUOTE_LINES - 1), `… (${more} more lines)`];
}

/** Comments in the message's order: file (the list's order, else by path), then line, then when written. */
export function orderComments<T extends Pick<ReviewComment, "path" | "sortLine" | "start" | "createdAt">>(comments: readonly T[], fileOrder: readonly string[] = []): T[] {
  const rank = new Map(fileOrder.map((p, i) => [p, i]));
  const fileRank = (p: string) => rank.get(p) ?? Number.MAX_SAFE_INTEGER;
  return [...comments].sort(
    (a, b) =>
      fileRank(a.path) - fileRank(b.path) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
      a.sortLine - b.sortLine ||
      a.start - b.start ||
      a.createdAt - b.createdAt,
  );
}

/** The message "Send N comments" puts into the composer. Comments with an empty body are left out. */
export function composeReview(comments: readonly ReviewComment[], fileOrder: readonly string[] = []): string {
  const list = orderComments(
    comments.filter((c) => c.body.trim()),
    fileOrder,
  );
  const n = list.length;
  const parts = [`Review of my changes (${n} ${n === 1 ? "comment" : "comments"}):`];
  for (const c of list) {
    const loc = `${c.path}:${lineLabel(c)}${c.side === "old" ? " (removed)" : ""}`;
    const quote = quoteOf(c.lines).map((l) => (l ? `> ${l}` : ">"));
    parts.push([loc, ...quote, c.body.trim()].join("\n"));
  }
  parts.push(CLOSING_LINE);
  return parts.join("\n\n");
}

/** "14:02". */
export function clockOfMs(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Where a comment sits in the drawn diff now; `why` when it has no row. */
export interface Placement<C> {
  c: C;
  /** The row it hangs under (side:line) and the lines it covers, after a move; null = above the box. */
  at: { start: number; end: number } | null;
  why?: "not-drawn" | "changed";
}

const same = (a: string | undefined, b: string | undefined) => a !== undefined && b !== undefined && a.replace(/\s+$/, "") === b.replace(/\s+$/, "");

/**
 * Places comments on the rows drawn now. A file re-read at a turn end can move or change the line a
 * comment was written on: the comment follows its quoted text. The row at side:end still holding
 * the quote's last line keeps it; otherwise the closest drawn row of that side holding it (the rest
 * of a range's quote must match above it too); none = above the box, "changed" when its number is
 * still drawn with other text, "not-drawn" when not. A removed line of another scope never places.
 */
export function placeComments<C extends Pick<ReviewComment, "side" | "start" | "end" | "lines" | "scope">>(
  rows: readonly DiffRow[],
  comments: readonly C[],
  scope: string,
): Placement<C>[] {
  const text = { new: new Map<number, string>(), old: new Map<number, string>() };
  for (const r of rows) {
    const a = rowAnchor(r);
    if (a) text[a.side].set(a.line, r.text);
  }
  return comments.map((c) => {
    if (c.side === "old" && c.scope !== scope) return { c, at: null, why: "not-drawn" as const };
    const side = text[c.side];
    const span = c.end - c.start;
    const last = c.lines[c.lines.length - 1];
    const fits = (end: number) => {
      if (!c.lines.length) return side.has(end);
      // the whole quote is checked when it maps line for line onto the range, else its last line
      const n = c.lines.length === span + 1 ? c.lines.length : 1;
      for (let i = 0; i < n; i++) {
        const want = c.lines[c.lines.length - 1 - i];
        const got = side.get(end - i);
        if (got !== undefined && !same(got, want)) return false;
        if (i === 0 && got === undefined) return false;
      }
      return true;
    };
    if (fits(c.end)) return { c, at: { start: c.start, end: c.end } };
    if (last !== undefined) {
      let best: number | null = null;
      for (const [line, t] of side) {
        if (!same(t, last) || !fits(line)) continue;
        if (best === null || Math.abs(line - c.end) < Math.abs(best - c.end)) best = line;
      }
      if (best !== null) return { c, at: { start: best - span, end: best } };
    }
    return { c, at: null, why: side.has(c.end) ? ("changed" as const) : ("not-drawn" as const) };
  });
}

/** The hunk a line of one side is in (-1 = none): a range stays inside one hunk. */
export function hunkOf(hunks: readonly (readonly DiffRow[])[], side: CommentSide, line: number): number {
  for (let h = 0; h < hunks.length; h++) {
    for (const r of hunks[h]!) {
      const a = rowAnchor(r);
      if (a && a.side === side && a.line === line) return h;
    }
  }
  return -1;
}
