// IPC wrappers - runtime diagnostics and the performance HUD. Split out of `lib/tauri.ts` (B83); import them from
// `@/lib/tauri`, the barrel that tests mock, not from this file.

import { invoke } from "@tauri-apps/api/core";

// Runtime diagnostics (Hermes addendum Slice 5) — match Rust serde field names.
export interface ConfigPathStatus {
  path: string;
  exists: boolean;
}

export interface RuntimeDiagnostics {
  launcher_version: string;
  platform: string;
  claude_binary_found: boolean;
  claude_binary: string;
  cwd: string | null;
  agent_config_paths: ConfigPathStatus[];
  agent_count: number;
}

export async function getRuntimeDiagnostics(): Promise<RuntimeDiagnostics> {
  return invoke<RuntimeDiagnostics>("get_runtime_diagnostics");
}

export interface PerfProcSample {
  pid: number;
  ppid: number;
  /** "launcher" | "webkit" | "claude" */
  role: string;
  label: string;
  rss_kb: number;
  /** Accumulated CPU time in ms — differentiate between samples for a live percentage. */
  cpu_ms: number;
  elapsed_s: number;
  session_id?: string | null;
}

export interface PerfSample {
  /** false on a platform where per-process sampling is not implemented — `note` says which. */
  supported: boolean;
  note?: string | null;
  sampled_at_ms: number;
  sample_cost_ms: number;
  launcher_pid: number;
  processes: PerfProcSample[];
}

export async function perfSample(): Promise<PerfSample> {
  return invoke("perf_sample");
}

/** B691.2: one process of the profiler's tree (src-tauri/src/profiler.rs `ProfProc`). */
export interface ProfilerProc {
  pid: number;
  ppid: number;
  /** "launcher" | "webview" | "webkit" | "session-host" | "attach" | "claude" | "background" | "pty-host" | "daemon" */
  role: string;
  label: string;
  /** Claude Code's short job id (attach client, background session, its pty host). */
  job: string | null;
  session_id: string | null;
  /** The session's name in Claude Code's registry. */
  name: string | null;
  /** Part of one of the panes. */
  pane: boolean;
  /** Accumulated CPU time: differentiate between snapshots for a live percentage. */
  cpu_ms: number;
  rss_kb: number;
  /** Private bytes (Windows); null where the platform does not say. */
  private_kb: number | null;
  elapsed_s: number;
}

/** B691.2: a flight recorder line: `t` its ISO time, `k` its kind, then the kind's fields. */
export type FlightLine = { t: string; k: string } & Record<string, unknown>;

export interface ProfilerSnapshot {
  supported: boolean;
  note: string | null;
  sampled_at_ms: number;
  cost_ms: number;
  launcher_pid: number;
  /** The flight recorder is compiled in (dev, his own copy); false: `ring` is empty for that. */
  recorder: boolean;
  ring_minutes: number;
  processes: ProfilerProc[];
  /** The recorder's last `ring_minutes` minutes (stalls, IPC, frames, the 30 s samples), oldest first. */
  ring: FlightLine[];
  /** The main window's visible native child windows (Windows); null elsewhere. */
  native_windows: number | null;
  /** B691.9: the page's memory low points, one per period (15 min with the profiler open, an hour
   *  otherwise), oldest first; Windows only. */
  page_samples?: PageSample[];
}

/** B691.9: one period's low point of the page's JS heap (src-tauri/src/profiler.rs `PageSample`). */
export interface PageSample {
  at_ms: number;
  js_min_kb: number;
  nodes: number | null;
  reads: number;
  period_ms: number;
}

/** B691.2: the profiler's snapshot; `paneSessions` are the session ids the panes hold. */
export async function profilerSnapshot(paneSessions: string[] = []): Promise<ProfilerSnapshot> {
  return invoke<ProfilerSnapshot>("profiler_snapshot", { paneSessions });
}

/** B691.7: the main window's page memory by part (src-tauri/src/profiler.rs `PageMemory`). */
export interface PageMemory {
  supported: boolean;
  note: string | null;
  collected: boolean;
  took_ms: number;
  nodes: number | null;
  documents: number | null;
  listeners: number | null;
  js_used_kb: number | null;
  js_total_kb: number | null;
  embedder_kb: number | null;
  backing_kb: number | null;
}

/** B691.7: read the main window's page memory; `collect` runs a garbage collection first (his click). */
export async function profilerPageMemory(collect = false): Promise<PageMemory> {
  return invoke<PageMemory>("profiler_page_memory", { collect });
}

/** Writes the HUD snapshot to ~/.claude-launcher/perf/<timestamp>.json; returns the path. */
export async function perfSaveSnapshot(content: string): Promise<string> {
  return invoke("perf_save_snapshot", { content });
}

/** B477: is the window's DevTools port open in this run? */
export async function liveProfilingActive(): Promise<boolean> {
  return invoke<boolean>("live_profiling_active");
}

/** B403: is "Allow live profiling" on for the next start (Windows: the window's DevTools port)? */
export async function liveProfilingGet(): Promise<boolean> {
  return invoke<boolean>("live_profiling_get");
}

/** B403: turn live profiling on or off for the next start. Rejects with a readable reason. */
export async function liveProfilingSet(on: boolean): Promise<void> {
  return invoke("live_profiling_set", { on });
}

/** O0067: is "Add the mizar command to PATH" on (the command there, its folder on the user's PATH)? */
export async function pathCommandGet(): Promise<boolean> {
  return invoke<boolean>("path_command_get");
}

/** O0067: put the mizar command on the user's PATH, or take it off. Rejects with a readable reason. */
export async function pathCommandSet(on: boolean): Promise<void> {
  return invoke("path_command_set", { on });
}

/** B767: is "Usage from every session" on (Mizar in front of the user's statusLine)? */
export async function statuslineGlobalGet(): Promise<boolean> {
  return invoke<boolean>("statusline_global_get");
}

/** B767: put Mizar in front of the user's statusLine, or take it out. Rejects with a readable reason. */
export async function statuslineGlobalSet(on: boolean): Promise<void> {
  return invoke("statusline_global_set", { on });
}

/** B642: the flight recorder's web view notes, one batch (a build without the recorder ignores it). */
export async function flightNotes(notes: Array<Record<string, unknown>>): Promise<void> {
  return invoke<void>("flight_notes", { notes });
}

/** B690: Mizar started from cargo's deps folder (no session host beside it): the warning, else null. */
export const launchWarning = (): Promise<string | null> => invoke<string | null>("launch_warning");

/** B697: the performance recorder - built in (dev, his copy) and the user's opt-in for a public build. */
export const recordingGet = (): Promise<{ built_in: boolean; on: boolean }> => invoke("recording_get");
export const recordingSet = (on: boolean): Promise<void> => invoke<void>("recording_set", { on });
