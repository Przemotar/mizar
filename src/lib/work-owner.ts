// B651 (the maintainer 25.11: the usage view could not say what "work" was, nor which agents and
// subagents ran where): a session is named by the agent that owns the work, not by its
// folder's last segment. A project's worktree belongs to that project; a test copy (a folder in the
// system's temp, or one a Claude Code session started in a folder no project holds) is
// "test · <the agent that runs it>". One rule for the spend card and the Inbox rows. Pure.

import type { AgentConfig } from "@/lib/tauri";
import { agentForSessionCwd, folderName, normPath } from "@/lib/background-sessions";

/** What the session is: his conversation, a run nobody types into, or a test another session started. */
export type WorkKind = "conversation" | "run" | "test";

export interface WorkOwner {
  /** The owning project, or null (a test whose runner no project holds). */
  agentId: string | null;
  /** What the row is called: the project's name, or "test · <runner>". */
  name: string;
  kind: WorkKind;
}

export interface WorkFacts {
  cwd: string | null | undefined;
  /** The folder of the Claude Code session that started it (Rust spawned_by). */
  spawnedByCwd?: string | null;
  /** Claude Code's background, or a program through the SDK / `claude -p`: nobody types into it. */
  run?: boolean;
}

/** A copy in the system's temp folder (Windows %TEMP%, macOS /var/folders, /tmp). */
export function isTempCopy(cwd: string | null | undefined): boolean {
  if (!cwd) return false;
  const p = `${normPath(cwd)}/`;
  return /\/appdata\/local\/temp\//.test(p) || /^(\/private)?\/tmp\//.test(p) || /^(\/private)?\/var\/folders\//.test(p);
}

type Agent = Pick<AgentConfig, "id" | "label" | "working_dir">;

/** The owner of a session no pane of this window shows; null = nothing better than its folder. A temp
 *  copy is checked first: its last segment is often a project's name, which would claim it. */
export function workOwner(agents: readonly Agent[], f: WorkFacts): WorkOwner | null {
  const temp = isTempCopy(f.cwd);
  const own = temp ? null : agentForSessionCwd(agents, f.cwd ?? null);
  if (own) return { agentId: own.id, name: own.label || own.id, kind: f.run ? "run" : "conversation" };
  if (!temp && !f.spawnedByCwd) return null;
  const runner = f.spawnedByCwd ? agentForSessionCwd(agents, f.spawnedByCwd) : null;
  const runnerName = runner ? runner.label || runner.id : f.spawnedByCwd ? folderName(f.spawnedByCwd) : folderName(f.cwd ?? null);
  return { agentId: runner?.id ?? null, name: `test · ${runnerName}`, kind: "test" };
}
