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

/** The chip's numbers from the parsed messages (the sum of each call's own +/-). */
export function touchedSummary(messages: readonly RenderedMessage[], cwd: string | undefined): ChangesSummary {
  const all = new Set<string>();
  let added = 0;
  let removed = 0;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const b of m.contentBlocks) {
      if (b.type !== "tool_use" || !FILE_TOOLS.has(b.toolName)) continue;
      // B573 (c), audit QA C03/C04: a call still waiting for his approval has written nothing yet -
      // the transcript holds the tool_use before the prompt (B571) - so only a call with a result counts.
      if (!b.result || b.result.isError) continue;
      const path = typeof b.input.file_path === "string" ? b.input.file_path : typeof b.input.notebook_path === "string" ? b.input.notebook_path : "";
      if (!path || !inside(path, cwd)) continue;
      all.add(normPath(path));
      const c = countsOf(b);
      added += c.added;
      removed += c.removed;
    }
  }
  return { files: all.size, added, removed };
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
