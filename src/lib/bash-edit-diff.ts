// T1746 item 13 (s832) — the files a Bash command edited.
//
// MEASURED on the s832 transcript (CC 2.1.270): a Bash call that modifies files attaches
// `toolUseResult.bashEditDiff` (46 records), shaped
//
//   { files: [ { filePath, hunks: [ { oldStart, oldLines, newStart, newLines, lines: ["-3", "+4"] } ],
//               deleted?: true } ],
//     moreFiles: 0,
//     changedFiles: ["/abs/path", ...] }
//
// The CC terminal renders one "Updated <file> (+a -b)" header plus a coloured diff per file. The
// launcher's Bash widget read stdout/stderr only, so the edit was invisible — and the user saw more
// edited files in the terminal than in the launcher ("I see more edited files in the terminal").
//
// ONE ROW PER FILE, deliberately: a single `perl -pi` / python edit script touched several files in
// one call that day, and a summary row would hide exactly the thing he was missing.

export interface BashEditFile {
  filePath: string;
  added: number;
  removed: number;
  /** true when the command DELETED the file (CC marks it on the file entry). */
  deleted: boolean;
  /** Reconstructed "before" text — what a diff component needs as its left side. */
  oldText: string;
  /** Reconstructed "after" text. */
  newText: string;
}

export interface BashEditDiff {
  files: BashEditFile[];
  /** Files CC truncated out of the payload; shown as "+N more files", never silently dropped. */
  moreFiles: number;
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/**
 * Parse `toolUseResult.bashEditDiff` into per-file diffs.
 *
 * Returns null for absent / malformed / empty payloads: an empty widget is worse than no widget,
 * and "this Bash call edited nothing" is the overwhelmingly common case (109 of 155 Bash calls in
 * the s832 transcript carried no diff at all).
 */
export function parseBashEditDiff(raw: unknown): BashEditDiff | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { files?: unknown; moreFiles?: unknown };
  const files: BashEditFile[] = [];
  for (const f of asArray(r.files)) {
    if (!f || typeof f !== "object") continue;
    const file = f as { filePath?: unknown; hunks?: unknown; deleted?: unknown };
    if (typeof file.filePath !== "string" || !file.filePath) continue;
    const oldLines: string[] = [];
    const newLines: string[] = [];
    let added = 0;
    let removed = 0;
    for (const h of asArray(file.hunks)) {
      if (!h || typeof h !== "object") continue;
      for (const line of asArray((h as { lines?: unknown }).lines)) {
        if (typeof line !== "string") continue;
        const marker = line[0];
        const body = line.slice(1);
        if (marker === "+") {
          added++;
          newLines.push(body);
        } else if (marker === "-") {
          removed++;
          oldLines.push(body);
        } else {
          // context line — it belongs to both sides, which is what makes the rendered diff
          // readable instead of a pile of disconnected changes.
          oldLines.push(body);
          newLines.push(body);
        }
      }
    }
    files.push({
      filePath: file.filePath,
      added,
      removed,
      deleted: file.deleted === true,
      oldText: oldLines.join("\n"),
      newText: newLines.join("\n"),
    });
  }
  if (files.length === 0) return null;
  const moreFiles = typeof r.moreFiles === "number" && r.moreFiles > 0 ? r.moreFiles : 0;
  return { files, moreFiles };
}

/** One file's share of a Bash command's edits, in the shape both summary levels need. */
export interface BashEditSummaryFile {
  path: string;
  /** last path segment — what a one-line row shows. */
  name: string;
  added: number;
  removed: number;
  deleted: boolean;
}

export interface BashEditSummary {
  files: BashEditSummaryFile[];
  added: number;
  removed: number;
  moreFiles: number;
}

/**
 * s835 (owner, live) — the files a Bash command edited, summarised ONCE for every level that shows
 * them.
 *
 * The scar: a Bash command that edited four files through a python script showed those files ONLY
 * inside the expanded widget (level 2). At level 1 the row read "Ran <description> — $ <cmd>" with
 * no trace of them, and the level-0 group summary ("edited N files · +a -b") counted Edit/Write
 * calls only — so four edited files were invisible at both levels, while the terminal two pixels
 * below listed them under the command.
 *
 * One helper for both levels, so the numbers cannot disagree. `null` = this call edited nothing,
 * which is the common case (109 of 155 Bash calls in the measured transcript).
 */
export function summarizeBashEditDiff(
  meta: Record<string, unknown> | undefined,
): BashEditSummary | null {
  const diff = parseBashEditDiff(meta?.bashEditDiff);
  if (!diff) return null;
  const files = diff.files.map((f) => ({
    path: f.filePath,
    name: f.filePath.split(/[\\/]/).pop() || f.filePath,
    added: f.added,
    removed: f.removed,
    deleted: f.deleted,
  }));
  return {
    files,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
    moreFiles: diff.moreFiles,
  };
}

// ---------------------------------------------------------------------------
// s839 observation 4 + 4b — a file diff belongs to the session that edited it.
//
// MEASURED (the owner's own transcripts, 2026-09-15): Claude Code builds `bashEditDiff` from a
// REPO-WIDE snapshot taken around each Bash call, not from what the command touched. Two of his
// projects live in ONE git repository, so a Bash call in session B that ran `lsof -i :8000` came
// back with
//   files: ["<other project>/docs/notes.md",
//           "<other project>/tmp/state/.sync-state-turns"]
// - files another agent edited at that moment, written into session B's OWN transcript with
// session B's own id and cwd. The launcher rendered them faithfully, so the pane claimed its agent
// had edited a file it never touched. The leak runs both ways and it is not a routing bug: the
// event was keyed correctly at every hop (session uuid on the tail, tool_use_id on the result).
//
// The launcher cannot fix Claude Code's payload; it can refuse to attribute a change it cannot
// attribute. A file outside the pane's own working directory is dropped from the diff cards and
// COUNTED, so the row still says something was dropped - never a silent zero.

/** Split a path on either separator, ignoring empty segments (trailing slash, `//`). */
function segments(p: string): string[] {
  return p.split(/[\\/]+/).filter(Boolean);
}

/**
 * Is `filePath` inside `root` (or `root` itself)?
 *
 * Both sides come from the same producers - CC writes absolute paths in `bashEditDiff`, the
 * launcher's `working_dir` is the directory it spawned the session in - so this is a segment-wise
 * prefix test, not a filesystem question. A RELATIVE path is treated as inside: it can only be
 * relative to the session's own cwd.
 */
export function isUnderRoot(filePath: string, root: string): boolean {
  if (!filePath || !root) return true;
  if (!/^([\\/]|[A-Za-z]:)/.test(filePath)) return true;
  const f = segments(filePath);
  const r = segments(root);
  if (f.length < r.length) return false;
  return r.every((seg, i) => f[i] === seg);
}

/** What [`scopeBashEditDiffToSession`] removed, for the log line and the test. */
export interface BashEditScopeResult {
  meta: Record<string, unknown> | undefined;
  /** Absolute paths dropped because they are outside the session's working directory. */
  foreign: string[];
}

/**
 * Restrict a tool result's `bashEditDiff` to the files under `sessionRoot`.
 *
 * `sessionRoot` unknown -> the meta is returned untouched: an unknown root must not delete
 * evidence. Nothing foreign -> the SAME object is returned (no churn on the hot transcript path).
 */
export function scopeBashEditDiffToSession(
  meta: Record<string, unknown> | undefined,
  sessionRoot: string | undefined,
): BashEditScopeResult {
  if (!meta || !sessionRoot) return { meta, foreign: [] };
  const raw = meta.bashEditDiff;
  if (!raw || typeof raw !== "object") return { meta, foreign: [] };
  const files = (raw as { files?: unknown }).files;
  if (!Array.isArray(files)) return { meta, foreign: [] };
  const foreign: string[] = [];
  const kept = files.filter((f) => {
    const p = f && typeof f === "object" ? (f as { filePath?: unknown }).filePath : undefined;
    if (typeof p !== "string" || !p) return true;
    if (isUnderRoot(p, sessionRoot)) return true;
    foreign.push(p);
    return false;
  });
  if (foreign.length === 0) return { meta, foreign };
  return {
    meta: {
      ...meta,
      bashEditDiff: { ...(raw as object), files: kept },
      bashEditDiffForeign: foreign,
    },
    foreign,
  };
}
