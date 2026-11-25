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

/** B642: the flight recorder's web view notes, one batch (a build without the recorder ignores it). */
export async function flightNotes(notes: Array<Record<string, unknown>>): Promise<void> {
  return invoke<void>("flight_notes", { notes });
}
