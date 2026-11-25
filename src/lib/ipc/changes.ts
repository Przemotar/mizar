// IPC wrappers - B430: what a session changed (the Changes view). `src-tauri/src/session_changes.rs`
// reads Claude Code's `/rewind` backups for "This session" and "Last turn"; "Uncommitted" is the
// Repo view's own `git diff HEAD` (repo_overview / repo_file_diff), so one entry point serves the
// three scopes. Import from `@/lib/tauri` (the barrel tests mock).

import { invoke } from "@tauri-apps/api/core";
import { repoFileDiff, repoOverview } from "./repo";

export type ChangesScope = "session" | "turn" | "uncommitted";

export interface ChangedFile {
  /** Relative to the session's working dir, `/` separators. */
  path: string;
  /** A created, M modified, D deleted (uncommitted: git's letter). */
  status: string;
  added: number;
  removed: number;
  too_large: boolean;
  binary: boolean;
  /** "backup" (Claude Code's file history), "git" (HEAD, no backups), "none" (created). */
  before_source: string;
  /** Other open sessions whose own calls also wrote this file. */
  also_changed_by: string[];
  /** B498: a file outside the session's folder - the folder it is listed under; `path` is then
   *  absolute. Absent / null = inside. */
  root?: string | null;
}

export interface SessionChanges {
  files: ChangedFile[];
  /** ISO time: the first touch (session) or his last message (turn). */
  since: string | null;
  has_backups: boolean;
  /** Files the session wrote outside its working dir (not listed). */
  outside: number;
  reason: string | null;
  /** B479: the folder the paths are relative to, as Rust resolved it (a subagent's worktree). */
  cwd?: string | null;
  /** B608: changed files of the folder this list does not have (Bash, git, other apps). */
  unseen?: UnseenChanges | null;
}

/** B608: what git shows changed in the session's folder since a time, beside the list. */
export interface UnseenChanges {
  count: number;
  /** Of those, the ones not committed (the Uncommitted scope lists them). */
  uncommitted: number;
  /** ISO time counted from. */
  since: string;
  /** Up to 8 of the paths, sorted. */
  sample: string[];
}

/** One drawn row (the NewDiffBox's DiffRow). */
export interface ChangeDiffRow {
  t: "ctx" | "add" | "del";
  old: number | null;
  new: number | null;
  text: string;
}

/** One file's diff, from the same line diff that counted it in the list (session / turn). */
export interface ChangeFileDiff {
  path: string;
  status: string;
  /** Hunks with 3 context lines, numbered with the file's own lines. */
  hunks: ChangeDiffRow[][];
  added: number;
  removed: number;
  /** Rows past the 2000-row cap that were not sent. */
  more_rows: number;
  too_large: boolean;
  binary: boolean;
  before_source: string;
  /** Uncommitted only: git's unified diff text (the Repo view's). */
  unified?: string;
}

export interface OtherSessionRef {
  working_dir: string;
  uuid: string;
  name: string;
}

/** The changed files of one session in a scope (counts only, never the contents). B479: with
 *  `agentId`, what that subagent of the session changed (its own transcript; `scope` is ignored). */
export async function sessionChanges(workingDir: string, uuid: string, scope: ChangesScope, others: OtherSessionRef[] = [], agentId?: string): Promise<SessionChanges> {
  if (agentId) return invoke<SessionChanges>("session_changes", { workingDir, uuid, scope: "session", others, agentId });
  if (scope === "uncommitted") {
    const o = await repoOverview(workingDir);
    if (!o) return { files: [], since: null, has_backups: false, outside: 0, reason: "no repository" };
    // Paths stay relative to the repository root, as the Repo view shows them (and as repo_file_diff takes them).
    const files: ChangedFile[] = [];
    const seen = new Set<string>();
    for (const c of o.changes) {
      const path = c.path;
      if (seen.has(path)) continue;
      seen.add(path);
      files.push({
        path,
        status: c.status === "?" ? "A" : c.status,
        added: c.added ?? 0,
        removed: c.removed ?? 0,
        too_large: false,
        binary: c.binary,
        before_source: "git",
        also_changed_by: [],
      });
    }
    return { files, since: null, has_backups: false, outside: 0, reason: o.reason };
  }
  return invoke<SessionChanges>("session_changes", { workingDir, uuid, scope, others });
}

/** One file's diff in a scope (read when it is opened). B479: `agentId` as in `sessionChanges`. */
export async function sessionChangeFile(workingDir: string, uuid: string, path: string, scope: ChangesScope, agentId?: string): Promise<ChangeFileDiff> {
  if (agentId) return invoke<ChangeFileDiff>("session_change_file", { workingDir, uuid, path, scope: "session", agentId });
  if (scope === "uncommitted") {
    const d = await repoFileDiff(workingDir, path, null);
    return { path, status: "M", hunks: [], added: 0, removed: 0, more_rows: 0, too_large: false, binary: false, before_source: "git", unified: d.diff };
  }
  return invoke<ChangeFileDiff>("session_change_file", { workingDir, uuid, path, scope });
}
