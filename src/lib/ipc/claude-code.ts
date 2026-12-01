// IPC wrappers - Claude Code's own settings: models, effort, permissions, hooks, MCP, skills, prompts. Split out of `lib/tauri.ts` (B83); import them from
// `@/lib/tauri`, the barrel that tests mock, not from this file.

import { invoke } from "@tauri-apps/api/core";
import { CC_EFFORT_LEVELS } from "@/generated/cc-capabilities";
import type { AgentDefinitionFile } from "@/lib/agent-definitions";

// Updated 2026-05-03 session 107 -- synced with the actual claude CLI v2.1.126 schema.
// Permission semantic refactored: --permission-mode dropdown retired, now toggle for
// --dangerously-skip-permissions flag. "on" = flag passed, "off" (the default since s841 / D-399)
// = flag dropped.
// Future T268: replace the string with a bool toggle in the UI.
// s804 — "auto" dropped here too. s792 removed it from the picker's real option list
// (`claude-cli-help.ts`) because `--effort` does not accept it; this copy kept offering it.
//
// s829 (T1645) — and this WAS the third copy of the same enum (with `EFFORT_ALLOWED` in model.rs
// and the parser's fallback in claude-cli-help.ts). It now re-exports the generated manifest, which
// is extracted from the installed binary and drift-gated; the name stays so no call site moves.
export const EFFORT_LEVELS: readonly string[] = CC_EFFORT_LEVELS;

/**
 * The effort Claude Code itself will use when the launcher passes no `--effort` — read from CC's
 * settings chain (project `.claude/settings*.json` → `~/.claude/settings*.json`, key `effortLevel`).
 * `null` = genuinely unknown; render it as unknown, never as a default level.
 */
export interface CcEffort {
  level: string;
  /** s845 L14: set when the level came from CC's per-model `modelSettings` entry, not the top-level
   *  key — the provenance the bar's hover states instead of asserting a bare level. */
  from_model: string | null;
  /** T1803: no settings source names a level for this model, so `level` is Claude Code's own
   *  default for it (`medium` on Opus 5.5, whose user-file top-level key does not apply). */
  model_default?: boolean;
}

export async function ccDefaultEffort(
  workingDir?: string | null,
  model?: string | null,
): Promise<CcEffort | null> {
  return invoke<CcEffort | null>("cc_default_effort", {
    workingDir: workingDir ?? null,
    model: model ?? null,
  });
}

/** B255: arm the guard that puts Claude Code's user-wide model / effort default back after the
 *  launcher's next `/model` or `/effort` (`cc_default_guard.rs`). */
export async function guardCcGlobalDefault(): Promise<void> {
  return invoke("guard_cc_global_default");
}

/**
 * The model Claude Code itself will run when the launcher passes no `--model` — its configured
 * `model` setting (e.g. `opus[1m]`). `null` = unknown; render it as unknown, never as a guess.
 */
export async function ccDefaultModel(workingDir?: string | null): Promise<string | null> {
  return invoke<string | null>("cc_default_model", { workingDir: workingDir ?? null });
}

/** Owner principle 2026-09-28: Claude Code's `permissions.defaultMode` for a working dir (project
 *  local, project, user local, user). `null` = not set, Claude Code asks. */
export async function ccDefaultPermissionMode(workingDir?: string | null): Promise<string | null> {
  return invoke<string | null>("cc_default_permission_mode", { workingDir: workingDir ?? null });
}

// s382 A2: "auto" = do not pass --model (the CLI/global default -- e.g. a premium window's model);
// fable-5 is selectable directly. Without these entries the launcher forced opus-4-8.
// s790 — the LAST-RESORT fallback only. The picker's real sources are the aliases `claude --help`
// names and the models this machine has actually run (~/.claude.json); this list is used only when
// BOTH come up empty (CLI missing, unreadable config).
//
// It used to be a list of concrete versioned ids, which rots by construction: it still offered
// `sonnet-4-6`, which has never once run here, and had no `opus-5`, the owner's most-used model.
// Aliases cannot rot — an alias resolves to whatever the latest model IS — so a fallback made of
// aliases is correct on the day a new model ships, with nobody editing this file.
// s804 — `fable` added: `claude --help` names it alongside opus/sonnet, and this list is what a
// machine with NO Claude Code installed falls back to. Aliases are the only model names that are
// safe to bundle: each resolves server-side to the latest of its family, so the list cannot rot.
export const MODELS = ["auto", "opus", "sonnet", "haiku", "fable"] as const;

/**
 * Model ids scraped from the installed CLI binary. OPT-IN: a manifest of everything that binary has
 * ever known, retired families included, so the picker offers it behind an explicit control instead
 * of mixing it into the default list. Empty when Claude Code is not installed.
 */
export async function cliScannedModels(): Promise<string[]> {
  return invoke<string[]>("cli_scanned_models");
}

/** Whether Claude Code is installed AND runnable — see `claude_install_status` in the backend. */
export interface ClaudeInstallStatus {
  found: boolean;
  path: string | null;
  version: string | null;
  error: string | null;
}

export async function claudeInstallStatus(): Promise<ClaudeInstallStatus> {
  return invoke<ClaudeInstallStatus>("claude_install_status");
}

/** B599: open a visible terminal running Anthropic's Claude Code installer, then `claude auth login`. */
export async function installClaudeCode(): Promise<void> {
  return invoke<void>("install_claude_code");
}

/** B627: the installed Claude Code and the newest one on its update channel (cc_update.rs). */
export interface CcUpdateInfo {
  installed: string | null;
  channel: string;
  available: string | null;
  error: string | null;
}

export async function ccUpdateCheck(): Promise<CcUpdateInfo> {
  return invoke<CcUpdateInfo>("cc_update_check");
}

/** B627: what Claude Code's own `claude update` said, and the version after it. */
export interface CcUpdateRun {
  ok: boolean;
  summary: string;
  installed: string | null;
}

export async function ccUpdateRun(): Promise<CcUpdateRun> {
  return invoke<CcUpdateRun>("cc_update_run");
}

/** B627: a folder Claude Code worked in over the last 90 days (cc_recent_folders.rs). */
export interface CcRecentFolder {
  path: string;
  sessions: number;
  last_ms: number;
}

export async function ccRecentFolders(): Promise<CcRecentFolder[]> {
  return invoke<CcRecentFolder[]>("cc_recent_folders");
}

// s804 — READ-ONLY views of Claude Code's own configuration, backing the inspector screens that
// `/permissions`, `/hooks`, `/mcp` and `/skills` open. Reading only is the design, not a shortcut:
// mutation stays with CC's own command so the launcher never becomes a second source of truth.

export interface PermissionEntry { kind: string; rule: string; source: string }

export interface PermissionsState {
  default_mode: string | null;
  default_mode_source: string | null;
  entries: PermissionEntry[];
  sources_read: string[];
}

export async function ccPermissions(workingDir?: string | null): Promise<PermissionsState> {
  return invoke<PermissionsState>("cc_permissions", { workingDir: workingDir ?? null });
}

/** T1789 — one row of Claude Code's own settings, with the file it came from. */
export interface CcConfigEntry { key: string; value: string; source: string; effective: boolean }

export interface CcConfigState { entries: CcConfigEntry[]; sources_read: string[] }

export async function ccConfig(workingDir?: string | null): Promise<CcConfigState> {
  return invoke<CcConfigState>("cc_config", { workingDir: workingDir ?? null });
}

export interface HookEntry { event: string; matcher: string | null; command: string; source: string }

export interface HooksState { entries: HookEntry[]; sources_read: string[] }

export async function ccHooks(workingDir?: string | null): Promise<HooksState> {
  return invoke<HooksState>("cc_hooks", { workingDir: workingDir ?? null });
}

export interface McpServer { name: string; url: string | null; transport?: string | null; status: string }

export interface McpState { servers: McpServer[]; error: string | null }

/** Visual audit r2 C4: run in the pane's folder, so its project-scoped servers are listed too. */
export async function ccMcpServers(workingDir?: string | null): Promise<McpState> {
  return invoke<McpState>("cc_mcp_servers", { workingDir: workingDir ?? null });
}

// B632: add and remove go through Claude Code's own `claude mcp add / get / remove` (src-tauri mcp.rs).
export type McpScope = "local" | "project" | "user";
export type McpTransport = "stdio" | "http" | "sse";

export interface McpServerScope { scope_label: string | null; removable_scope: McpScope | null; error: string | null }

export async function ccMcpGet(name: string, workingDir?: string | null): Promise<McpServerScope> {
  return invoke<McpServerScope>("cc_mcp_get", { name, workingDir: workingDir ?? null });
}

export interface McpAddSpec {
  name: string;
  transport: McpTransport;
  scope: McpScope;
  target: string;
  args: string[];
  env: string[];
  headers: string[];
}

export interface McpWriteResult { ok: boolean; message: string }

export async function ccMcpAdd(spec: McpAddSpec, workingDir?: string | null): Promise<McpWriteResult> {
  return invoke<McpWriteResult>("cc_mcp_add", { spec, workingDir: workingDir ?? null });
}

export async function ccMcpRemove(name: string, scope: McpScope, workingDir?: string | null): Promise<McpWriteResult> {
  return invoke<McpWriteResult>("cc_mcp_remove", { name, scope, workingDir: workingDir ?? null });
}

export interface SkillEntry { name: string; scope: string; description: string }

export async function ccSkills(workingDir?: string | null): Promise<SkillEntry[]> {
  return invoke<SkillEntry[]>("cc_skills", { workingDir: workingDir ?? null });
}

// T1770 F17: the two `.claude/agents` directories, read whole. The frontmatter parser is
// `@/lib/agent-definitions` - one parser, one test.
export async function ccAgentDefinitions(workingDir?: string | null): Promise<AgentDefinitionFile[]> {
  return invoke<AgentDefinitionFile[]>("cc_agent_definitions", { workingDir: workingDir ?? null });
}

// B22: Claude Code's default system prompt, kept per Claude Code version (src-tauri/src/cc_default_prompt.rs).
export interface DefaultPromptInfo {
  version: string;
  bytes: number;
  saved_at_ms: number;
}

/** Keep this `prompt_snapshot` record as its version's default prompt (once per version). */
export function captureDefaultPrompt(workingDir: string, uuid: string, recordUuid: string): Promise<string | null> {
  return invoke<string | null>("capture_default_prompt", { workingDir, uuid, recordUuid });
}

export function listDefaultPrompts(): Promise<DefaultPromptInfo[]> {
  return invoke<DefaultPromptInfo[]>("list_default_prompts");
}

export function readDefaultPrompt(version: string): Promise<string | null> {
  return invoke<string | null>("read_default_prompt", { version });
}

// Owner 2026-10-01: the system prompt chip's files - `prompts/system-prompts/**` in the launcher's
// checkout plus the prompts saved from the chip (src-tauri/src/system_prompts.rs).
export interface SystemPromptFile {
  path: string;
  name: string;
  /** the folder under the root, `/`-separated; "" at the root */
  folder: string;
  source: "checkout" | "saved";
}

export function listSystemPrompts(): Promise<SystemPromptFile[]> {
  return invoke<SystemPromptFile[]>("list_system_prompts");
}

export function readSystemPrompt(path: string): Promise<string> {
  return invoke<string>("read_system_prompt", { path });
}

/** `path` set = overwrite that file; otherwise a new file named after `name`. Returns its path. */
export function saveSystemPrompt(name: string, content: string, path?: string): Promise<string> {
  return invoke<string>("save_system_prompt", { name, content, path: path ?? null });
}
