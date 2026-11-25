// T1876 item 2d (owner s851 09:57, "and the diffs more readable") - the rows of the New style's diff box.
//
// The mock v8 draws a change as ONE framed box: a path header with +N -M, then rows with two
// line-number columns (old, new), a -/+ marker and a full-width red / green tint, unchanged context
// collapsed, and "... N more hunks · show all" under the first hunk. This module turns every source
// of a change the launcher has into those rows; the component only lays them out.
//
// Sources, best first: `structuredPatch` on the result (the patch that was APPLIED, with the file's
// own line numbers), then the tool input (old_string / new_string, a Write's content, MultiEdit's
// edits) diffed line by line - those carry no file line numbers, so the number columns stay empty
// rather than counting from 1 and lying about where the change is.

export type DiffRowKind = "ctx" | "add" | "del";

export interface DiffRow {
  t: DiffRowKind;
  /** Line number on the old side; null for an added row or when the file position is unknown. */
  old: number | null;
  /** Line number on the new side; null for a removed row or when unknown. */
  new: number | null;
  text: string;
}

/** A run of unchanged lines the box does not draw. */
export interface DiffGap {
  t: "gap";
  count: number;
}

export type DiffItem = DiffRow | DiffGap;

export interface FileDiff {
  path: string;
  hunks: DiffRow[][];
  added: number;
  removed: number;
}

/** Context lines kept on each side of a change; longer unchanged runs collapse to a gap row. */
export const DIFF_CONTEXT = 3;
/** Rows the first hunk draws before "show all" - one box height (the Classic cap, DIFF_LINE_CAP). */
export const DIFF_ROW_CAP = 24;

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Claude Code's `structuredPatch`: [{oldStart, newStart, lines: [" ctx", "-old", "+new"]}]. */
export function hunksFromPatch(patch: unknown): DiffRow[][] {
  if (!Array.isArray(patch)) return [];
  const out: DiffRow[][] = [];
  for (const h of patch) {
    if (!h || typeof h !== "object") continue;
    const rec = h as Record<string, unknown>;
    const lines = Array.isArray(rec.lines) ? rec.lines : [];
    let o = num(rec.oldStart);
    let n = num(rec.newStart);
    const rows: DiffRow[] = [];
    for (const line of lines) {
      if (typeof line !== "string") continue;
      if (line.startsWith("\\")) continue; // "\ No newline at end of file"
      const marker = line[0];
      const text = line.slice(1);
      if (marker === "+") {
        rows.push({ t: "add", old: null, new: n, text });
        if (n !== null) n++;
      } else if (marker === "-") {
        rows.push({ t: "del", old: o, new: null, text });
        if (o !== null) o++;
      } else {
        rows.push({ t: "ctx", old: o, new: n, text });
        if (o !== null) o++;
        if (n !== null) n++;
      }
    }
    if (rows.length) out.push(rows);
  }
  return out;
}

/**
 * B61: `git diff` / `git show` text as rows, with the file's own line numbers from each `@@`
 * header - the repo panel draws a change with the same box the conversation uses. Lines before the
 * first `@@` (diff --git, index, ---/+++) are git's talk about the diff, not part of it.
 */
export function hunksFromUnified(text: string): DiffRow[][] {
  const out: DiffRow[][] = [];
  let rows: DiffRow[] | null = null;
  let o = 0;
  let n = 0;
  for (const line of text.split("\n")) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) {
      if (rows?.length) out.push(rows);
      rows = [];
      o = Number(h[1]);
      n = Number(h[2]);
      continue;
    }
    if (!rows) continue;
    if (line.startsWith("diff --git ")) {
      if (rows.length) out.push(rows);
      rows = null;
      continue;
    }
    if (line.startsWith("\\")) continue; // "\ No newline at end of file"
    const marker = line[0];
    const body = line.slice(1);
    if (marker === "+") rows.push({ t: "add", old: null, new: n++, text: body });
    else if (marker === "-") rows.push({ t: "del", old: o++, new: null, text: body });
    else if (marker === " ") rows.push({ t: "ctx", old: o++, new: n++, text: body });
  }
  if (rows?.length) out.push(rows);
  return out;
}

/** B61: a parsed diff text as the box's `FileDiff`. */
export function fileDiffFromUnified(path: string, text: string): FileDiff {
  const hunks = hunksFromUnified(text);
  let added = 0;
  let removed = 0;
  for (const h of hunks) {
    for (const r of h) {
      if (r.t === "add") added++;
      else if (r.t === "del") removed++;
    }
  }
  return { path, hunks, added, removed };
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const t = text.endsWith("\n") ? text.slice(0, -1) : text;
  return t.split("\n");
}

/** Beyond this many lines per side the LCS table is skipped: the whole old side, then the new. */
const LCS_LIMIT = 1500;

/**
 * A line diff of two texts (LCS). The rows carry no file line numbers: the texts are fragments.
 * The common head and tail are trimmed first, so an edit of a few lines in a long fragment costs
 * only the changed middle.
 */
export function rowsFromTexts(oldText: string, newText: string): DiffRow[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const am = a.slice(head, a.length - tail);
  const bm = b.slice(head, b.length - tail);
  const rows: DiffRow[] = a.slice(0, head).map((text) => ({ t: "ctx" as const, old: null, new: null, text }));
  if (am.length > LCS_LIMIT || bm.length > LCS_LIMIT) {
    for (const text of am) rows.push({ t: "del", old: null, new: null, text });
    for (const text of bm) rows.push({ t: "add", old: null, new: null, text });
  } else {
    const w = bm.length + 1;
    const len = new Uint32Array((am.length + 1) * w);
    for (let i = am.length - 1; i >= 0; i--) {
      for (let j = bm.length - 1; j >= 0; j--) {
        len[i * w + j] = am[i] === bm[j] ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < am.length || j < bm.length) {
      if (i < am.length && j < bm.length && am[i] === bm[j]) {
        rows.push({ t: "ctx", old: null, new: null, text: am[i]! });
        i++;
        j++;
      } else if (i < am.length && (j === bm.length || len[(i + 1) * w + j]! >= len[i * w + j + 1]!)) {
        // A tie takes the removed line first: a changed line reads "- old" then "+ new", as in git.
        rows.push({ t: "del", old: null, new: null, text: am[i]! });
        i++;
      } else {
        rows.push({ t: "add", old: null, new: null, text: bm[j]! });
        j++;
      }
    }
  }
  for (const text of a.slice(a.length - tail)) rows.push({ t: "ctx", old: null, new: null, text });
  return rows;
}

function count(hunks: DiffRow[][]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const h of hunks) {
    for (const r of h) {
      if (r.t === "add") added++;
      else if (r.t === "del") removed++;
    }
  }
  return { added, removed };
}

/**
 * The change an Edit / MultiEdit / Write / NotebookEdit made, as hunks of rows. Null when the call
 * carries no change the box can draw.
 */
export function fileDiffOf(toolName: string, input: Record<string, unknown>, meta?: Record<string, unknown>): FileDiff | null {
  const path = typeof input.file_path === "string" ? input.file_path : typeof input.notebook_path === "string" ? input.notebook_path : "";
  let hunks = hunksFromPatch(meta?.structuredPatch);
  if (hunks.length === 0) {
    if (toolName === "Write") {
      const content = typeof input.content === "string" ? input.content : "";
      const lines = splitLines(content);
      hunks = lines.length ? [lines.map((text, i) => ({ t: "add" as const, old: null, new: i + 1, text }))] : [];
    } else if (toolName === "MultiEdit" && Array.isArray(input.edits)) {
      hunks = (input.edits as unknown[])
        .map((e) => {
          const r = (e ?? {}) as Record<string, unknown>;
          return rowsFromTexts(String(r.old_string ?? ""), String(r.new_string ?? ""));
        })
        .filter((h) => h.length > 0);
    } else if (typeof input.old_string === "string" || typeof input.new_string === "string") {
      const rows = rowsFromTexts(String(input.old_string ?? ""), String(input.new_string ?? ""));
      hunks = rows.length ? [rows] : [];
    } else if (typeof input.new_source === "string") {
      const rows = rowsFromTexts("", input.new_source);
      hunks = rows.length ? [rows] : [];
    }
  }
  const c = count(hunks);
  if (c.added === 0 && c.removed === 0) return null;
  return { path, hunks, ...c };
}

/**
 * Collapse unchanged runs: DIFF_CONTEXT lines stay on each side of a change, a longer run in the
 * middle becomes one gap row, and a run at the edge of the hunk is cut to the lines next to the
 * change (the gap row says how many were cut).
 */
export function collapseContext(rows: readonly DiffRow[], keep = DIFF_CONTEXT): DiffItem[] {
  const out: DiffItem[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i]!.t !== "ctx") {
      out.push(rows[i]!);
      i++;
      continue;
    }
    let j = i;
    while (j < rows.length && rows[j]!.t === "ctx") j++;
    const run = rows.slice(i, j);
    const atStart = i === 0;
    const atEnd = j === rows.length;
    const headKeep = atStart ? 0 : keep;
    const tailKeep = atEnd ? 0 : keep;
    if (run.length > headKeep + tailKeep + 1) {
      out.push(...run.slice(0, headKeep));
      out.push({ t: "gap", count: run.length - headKeep - tailKeep });
      out.push(...run.slice(run.length - tailKeep));
    } else {
      out.push(...run);
    }
    i = j;
  }
  // A hunk that is ONLY context (no change) draws nothing.
  return out.some((r) => r.t === "add" || r.t === "del") ? out : [];
}

/** What the box draws before "show all": the first hunk, capped at DIFF_ROW_CAP rows. */
export function visibleDiff(diff: FileDiff, showAll: boolean): { items: DiffItem[][]; hiddenHunks: number; hiddenRows: number } {
  const all = diff.hunks.map((h) => collapseContext(h)).filter((h) => h.length > 0);
  if (showAll || all.length === 0) return { items: all, hiddenHunks: 0, hiddenRows: 0 };
  const first = all[0]!;
  const hiddenRows = Math.max(0, first.length - DIFF_ROW_CAP);
  return { items: [first.slice(0, DIFF_ROW_CAP)], hiddenHunks: all.length - 1, hiddenRows };
}
