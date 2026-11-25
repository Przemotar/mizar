// IPC wrappers - projects (agents-config), the projects root. Split out of `lib/tauri.ts` (B83); import them from
// `@/lib/tauri`, the barrel that tests mock, not from this file.

import { invoke } from "@tauri-apps/api/core";

export interface AgentConfig {
  id: string;
  label: string;
  working_dir: string;
  locked: boolean;
  locked_reason?: string | null;
  /** T1862: every project is the user's own; the backend sets this true for all of them. */
  user_added?: boolean;
  /** T1862: identity colour ("red" | ... | "#hex" | "black" = none); the picker's override wins. */
  color?: string | null;
  /** T1862: slash commands offered in the pane menu. */
  quick_actions?: string[];
  // Owner principle 2026-09-28: no per-project model / effort / permission / fallback / extra
  // flags. A session runs with the project's Claude Code settings (`ccDefaultModel`,
  // `ccDefaultEffort`, `ccDefaultPermissionMode`); a flag is passed only for one launch's choice.
}

export async function listAgents(): Promise<AgentConfig[]> {
  return invoke<AgentConfig[]>("list_agents");
}

// T223 Add-Project: inspect a picked folder + persist user-added projects to the APPCONFIG overlay.
export interface ProjectMarkers {
  exists: boolean;
  is_dir: boolean;
  has_git: boolean;
  has_claude_md: boolean;
  has_claude_dir: boolean;
  is_claude_project: boolean;
  folder_name: string;
}

export async function detectProjectMarkers(path: string): Promise<ProjectMarkers> {
  return invoke<ProjectMarkers>("detect_project_markers", { path });
}

export async function addProject(args: {
  path: string;
  label?: string;
}): Promise<AgentConfig> {
  return invoke<AgentConfig>("add_project", args);
}

/** T1812: the folder "New empty project" creates projects in. */
export async function emptyProjectRoot(rootOverride?: string | null): Promise<string> {
  return invoke<string>("empty_project_root", { rootOverride: rootOverride ?? null });
}

/** T1812: create `<root>/<name>/` (empty) and register it as a project. Rejects with a readable
 *  message when the name is already a folder or a project. */
export async function createEmptyProject(name: string, rootOverride?: string | null): Promise<AgentConfig> {
  return invoke<AgentConfig>("create_empty_project", { name, rootOverride: rootOverride ?? null });
}

export async function removeProject(id: string): Promise<void> {
  return invoke("remove_project", { id });
}

export async function updateProject(id: string, patch: Partial<{
  label: string;
  working_dir: string;
}>): Promise<AgentConfig> {
  return invoke<AgentConfig>("update_project", { id, patch });
}

/** T1843 - this identity's projects root (relative project paths resolve against it). */
export interface ProjectsRootInfo {
  path: string | null;
  setting_file: string | null;
}

export async function projectsRootGet(): Promise<ProjectsRootInfo> {
  return invoke<ProjectsRootInfo>("projects_root_get");
}

export async function projectsRootSet(path: string | null): Promise<ProjectsRootInfo> {
  return invoke<ProjectsRootInfo>("projects_root_set", { path });
}

// Session 106 -- open agents-config.yaml in the OS default editor
// (palette action "Open agent config", KNOWN_ISSUES fix).
export async function openAgentConfig(): Promise<string> {
  return invoke<string>("open_agent_config");
}

// ============================ Worktree Manager (T302c, design 2026-05-03 session 122) ============================
