// B430 (docs/redesign/b430/SPEC.md): the Changes view's pure parts.
//
// - `touchedSummary`: the files this session's own file tools wrote, from the messages the pane
//   already parsed (no file walk): the header chip's count while a turn runs. The exact numbers
//   come from `session_changes` (Rust), read when the view opens and when a turn ends.
// - `fileDiffFromChange`: Rust's hunks (the same line diff that counted the list) as the NewDiffBox's
//   FileDiff; `fileDiffFromGit` the Uncommitted scope's git text. Both capped at MAX_DRAWN_ROWS.

import type { RenderedMessage } from "./claude-session";
import type { ChangeFileDiff, ChangesScope, SessionChanges } from "./ipc/changes";
import { fileDiffOf, fileDiffFromUnified, type FileDiff } from "./new-diff";
import { normPath } from "./background-sessions";

/** B608: the line under the head row when the folder changed in ways the list cannot see (files Bash,
 *  git, a subagent or another app wrote). Null = nothing to say. */
export function unseenNote(scope: ChangesScope, a: SessionChanges | null): { text: string; title: string; uncommitted: number } | null {
  const u = a?.unseen;
  if (scope === "uncommitted" || !u || u.count <= 0) return null;
  const at = clockOf(u.since);
  const files = `${u.count} ${u.count === 1 ? "file" : "files"}`;
  const when = at ? ` since ${scope === "turn" ? "your message at " : ""}${at}` : "";
  const text = `Not listed: ${files} changed in this folder${when} outside Claude Code's edit tools (Bash, git, a subagent or another app).`;
  const rest = u.count - u.sample.length;
  const title = [...u.sample, ...(rest > 0 ? [`and ${rest} more`] : [])].join("\n");
  return { text, title, uncommitted: u.uncommitted };
}

const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export interface ChangesSummary {
  files: number;
  added: number;
  removed: number;
}

export const EMPTY_SUMMARY: ChangesSummary = { files: 0, added: 0, removed: 0 };

/** Inside the working dir (an agent writing elsewhere is not this view's business). */
function inside(path: string, cwd: string | undefined): boolean {
  if (!cwd) return true;
  const c = normPath(cwd);
  const p = normPath(path);
  if (!/^([a-z]:)?\//.test(p)) return !p.split("/").includes("..");
  return p.startsWith(c + "/");
}

/** Each call's own +/- once: the summary re-runs on every streamed record, the line diff does not. */
const callCounts = new WeakMap<object, { added: number; removed: number }>();
function countsOf(b: Extract<RenderedMessage["contentBlocks"][number], { type: "tool_use" }>): { added: number; removed: number } {
  const hit = callCounts.get(b);
  if (hit) return hit;
  const d = fileDiffOf(b.toolName, b.input, b.result?.meta);
  const c = { added: d?.added ?? 0, removed: d?.removed ?? 0 };
  callCounts.set(b, c);
  return c;
}

/** A file a turn wrote or edited, with the lines of all its calls. */
export interface TurnFile {
  path: string;
  created: boolean;
  added: number;
  removed: number;
}

export interface TurnFiles {
  files: TurnFile[];
  added: number;
  removed: number;
}

/** One finished call that changed a file of the working dir, or null. */
function changeOf(b: RenderedMessage["contentBlocks"][number], cwd: string | undefined): (TurnFile & { key: string }) | null {
  // B573 (c): a call that waits for the user's approval has written nothing yet, only one with a result counts
  if (b.type !== "tool_use" || !FILE_TOOLS.has(b.toolName) || !b.result || b.result.isError) return null;
  const path = typeof b.input.file_path === "string" ? b.input.file_path : typeof b.input.notebook_path === "string" ? b.input.notebook_path : "";
  if (!path || !inside(path, cwd)) return null;
  return { key: normPath(path), path, created: b.toolName === "Write" && !b.result.meta?.originalFile, ...countsOf(b) };
}

/** The chip's numbers from the parsed messages (the sum of each call's own +/-). */
export function touchedSummary(messages: readonly RenderedMessage[], cwd: string | undefined): ChangesSummary {
  const all = new Set<string>();
  let added = 0;
  let removed = 0;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const b of m.contentBlocks) {
      const c = changeOf(b, cwd);
      if (!c) continue;
      all.add(c.key);
      added += c.added;
      removed += c.removed;
    }
  }
  return { files: all.size, added, removed };
}

/** The last line of a turn ("✻ Baked for 3s · done 3:34 PM"), which every finished turn has. */
const isTurnEnd = (m: RenderedMessage): boolean => m.role === "system" && m.contentBlocks.some((b) => b.type === "system" && b.text.startsWith("✻ "));

/** What each finished turn changed, by the id of its last line; a turn that changed nothing has no entry. The files with
 *  the most changed lines come first. */
export function changesByTurn(messages: readonly RenderedMessage[], cwd: string | undefined): Map<string, TurnFiles> {
  const out = new Map<string, TurnFiles>();
  let now = new Map<string, TurnFile>();
  for (const m of messages) {
    if (m.role === "assistant") {
      for (const b of m.contentBlocks) {
        const c = changeOf(b, cwd);
        if (!c) continue;
        const was = now.get(c.key);
        now.set(c.key, { path: c.path, created: was?.created ?? c.created, added: (was?.added ?? 0) + c.added, removed: (was?.removed ?? 0) + c.removed });
      }
    } else if (isTurnEnd(m)) {
      const files = [...now.values()].sort((a, b) => b.added + b.removed - a.added - a.removed);
      if (files.length) out.set(m.id, { files, added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) });
      now = new Map();
    }
  }
  return out;
}

export function sameSummary(a: ChangesSummary | undefined, b: ChangesSummary): boolean {
  return !!a && a.files === b.files && a.added === b.added && a.removed === b.removed;
}

/** Rows a drawn diff stops at (Rust caps its hunks the same; git's text is cut here). */
export const MAX_DRAWN_ROWS = 2000;

/** Rust's hunks as the box's FileDiff; `more` = rows not drawn. */
export function fileDiffFromChange(d: ChangeFileDiff): { diff: FileDiff; more: number } {
  return { diff: { path: d.path, hunks: d.hunks.map((h) => h.map((r) => ({ ...r }))), added: d.added, removed: d.removed }, more: d.more_rows };
}

/** The Uncommitted scope's file: git's own diff text, capped at MAX_DRAWN_ROWS rows. */
export function fileDiffFromGit(path: string, unified: string): { diff: FileDiff; more: number } {
  const full = fileDiffFromUnified(path, unified);
  let left = MAX_DRAWN_ROWS;
  let more = 0;
  const hunks = [];
  for (const h of full.hunks) {
    if (left <= 0) {
      more += h.length;
      continue;
    }
    hunks.push(h.slice(0, left));
    more += Math.max(0, h.length - left);
    left -= Math.min(left, h.length);
  }
  return { diff: { ...full, hunks }, more };
}

/** "src/routes/" + "users.ts": the list draws the folder muted and the name whole. */
export function splitPath(path: string): { dir: string; name: string } {
  const i = path.lastIndexOf("/");
  return i < 0 ? { dir: "", name: path } : { dir: path.slice(0, i + 1), name: path.slice(i + 1) };
}

/** "14:20" (local wall clock) from an ISO time or epoch ms; "" when unknown. */
export function clockOf(at: string | number | null | undefined): string {
  if (at === null || at === undefined || at === "") return "";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
