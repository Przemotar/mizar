// IPC wrappers - git: the repo view, file diffs, status and agent worktrees. Split out of `lib/tauri.ts` (B83); import them from
// `@/lib/tauri`, the barrel that tests mock, not from this file.

import { invoke } from "@tauri-apps/api/core";

/** A folder's branch and how many files changed (`git_status_dir`, the pane's status line). */
export interface GitStatusDir {
  branch: string;
  modified: number;
  added: number;
  is_worktree: boolean;
}

/** One `git status` of `workingDir`; Perf A: only `lib/git-status-feed` calls it. */
export function gitStatusDir(workingDir: string): Promise<GitStatusDir> {
  return invoke<GitStatusDir>("git_status_dir", { workingDir });
}

/** B61: the read-only repo view (`src-tauri/src/repo_view.rs`). */
export interface RepoChange {
  path: string;
  old_path: string | null;
  /** M modified, A added, D deleted, R renamed, C copied, T type changed, U conflict, ? new. */
  status: string;
  staged: boolean;
  added: number | null;
  removed: number | null;
  binary: boolean;
}

export interface RepoCommit {
  hash: string;
  short: string;
  subject: string;
  author: string;
  /** Unix seconds. */
  time: number;
  /** false = the upstream does not have it yet; null = no upstream to compare with. */
  pushed: boolean | null;
}

export interface RepoBranchInfo {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  upstream_gone: boolean;
  unborn: boolean;
}

export interface RepoOverview {
  root: string;
  head: RepoBranchInfo;
  head_short: string | null;
  changes: RepoChange[];
  commits: RepoCommit[];
  /** B369: how many local branches (the collapsed Branches row); absent from older builds' answers. */
  branch_count?: number | null;
  reason: string | null;
}

/** B369: one local branch in the Branches section (`repo_branches`). */
export interface RepoBranch {
  name: string;
  current: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  upstream_gone: boolean;
  /** The last commit's time, Unix seconds. */
  time: number;
  short: string;
  subject: string;
}

export interface RepoDiff {
  diff: string;
  truncated: boolean;
  reason: string | null;
}

export async function repoOverview(cwd: string): Promise<RepoOverview> {
  return invoke<RepoOverview>("repo_overview", { cwd });
}

export async function repoCommitFiles(cwd: string, hash: string): Promise<RepoChange[]> {
  return invoke<RepoChange[]>("repo_commit_files", { cwd, hash });
}

/** B369: the local branches, newest commit first. Read when the Branches section is opened. */
export async function repoBranches(cwd: string): Promise<RepoBranch[]> {
  return invoke<RepoBranch[]>("repo_branches", { cwd });
}

/** B369: the last 50 commits of one local branch (read-only; nothing is checked out). */
export async function repoLog(cwd: string, branch: string): Promise<RepoCommit[]> {
  return invoke<RepoCommit[]>("repo_log", { cwd, branch });
}

export async function repoFileDiff(cwd: string, path: string, commit: string | null): Promise<RepoDiff> {
  return invoke<RepoDiff>("repo_file_diff", { cwd, path, commit });
}

export interface GitStatusEntry {
  path: string;
  status: string;
  untracked: boolean;
  staged: boolean;
}

export interface GitStatusReport {
  branch: string | null;
  clean: boolean;
  entries: GitStatusEntry[];
}

export async function gitStatus(agentId: string): Promise<GitStatusReport> {
  return invoke<GitStatusReport>("git_status", { agentId });
}

/** Session 122 split-button design: create a worktree for an agent → returns an absolute path.
 *  The frontend wraps + invokes openTab with working_dir_override.
 *  Session 185 ROUND 2 #24: optional `branchName` -- when undefined/empty, the backend
 *  generates the default `worktree-<agent>-<timestamp>`. A user-supplied name is sanitized
 *  (a-z A-Z 0-9 - _ only, max 60 chars, anti-collision suffix). */
export async function createWorktreeForAgent(agentId: string, branchName?: string): Promise<string> {
  return invoke<string>("create_worktree_for_agent", { agentId, branchName: branchName ?? null });
}

// B634: a worktree's setup command (src-tauri worktree/setup.rs) and the cleanup after its session.
export type WorktreeSetupOutcome = { kind: "done" } | { kind: "failed"; code: number } | { kind: "not_finished" };
export interface WorktreeSetupResult { outcome: WorktreeSetupOutcome; tail: string[] }

/** Runs his setup command in the new worktree; each output line comes as `worktree-setup-line` {run_id, line}. */
export async function runWorktreeSetup(dir: string, command: string, runId: string): Promise<WorktreeSetupResult> {
  return invoke<WorktreeSetupResult>("run_worktree_setup", { dir, command, runId });
}

export interface WorktreeCleanupResult { removed: boolean; branch_deleted: boolean; kept_because: string | null }

/** Removes the worktree a session ended in, as far as git allows without force. */
export async function cleanupWorktree(dir: string): Promise<WorktreeCleanupResult> {
  return invoke<WorktreeCleanupResult>("cleanup_worktree", { dir });
}
