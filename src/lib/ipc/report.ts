// IPC wrappers - the Report dialog and the conversation export. Split out of `lib/tauri.ts` (B83); import them from
// `@/lib/tauri`, the barrel that tests mock, not from this file.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// T1847 - the Report action (src-tauri/src/report.rs). One built-in folder for the whole launcher
// (owner request 2026-09-28): `reports/` in the launcher's source checkout, else in app data.
export interface ReportDir {
  dir: string;
  /** true = `reports/` in the launcher's source checkout; false = the app-data folder. */
  in_checkout: boolean;
}

/** B609: the window's view crashed and came back (crash_note.rs); taken once, null when none. */
export interface CrashNote {
  /** RFC 3339. */
  at: string;
  /** "renderer" | "browser" */
  failure: string;
  /** "reload" | "restart offered" */
  action: string;
}

export async function takeCrashNote(): Promise<CrashNote | null> {
  return invoke<CrashNote | null>("take_crash_note");
}

/** B624: the backend's main thread froze and answers again (main_thread_watch.rs); returns the unlisten. */
export function onViewStalled(cb: (s: { ms: number; doing: string }) => void): Promise<() => void> {
  return listen<{ ms: number; doing: string }>("view-stalled", (e) => cb(e.payload));
}

/** B624: one line of the view's history (view_history.rs): the page writes `ready` and `stall`. */
export async function viewHistoryNote(kind: "ready" | "stall", fields: Record<string, unknown>): Promise<void> {
  return invoke<void>("view_history_note", { kind, fields });
}

export async function reportDir(): Promise<ReportDir> {
  return invoke<ReportDir>("report_dir");
}

/** B5: the user's own image, held for the next `writeReport`. B607: as the dialog's shot `id`
 *  (absent = 0, the window capture's slot, which it then replaces). */
export async function reportUseImage(bytes: ArrayBuffer, type: string, id?: number): Promise<void> {
  const headers: Record<string, string> = { "x-image-type": type };
  if (id !== undefined) headers["x-shot-id"] = String(id);
  return invoke<void>("report_use_image", new Uint8Array(bytes), { headers });
}

/** B607: the dialog removed its shot `id`; the backend lets its bytes go. */
export async function reportDropShot(id: number): Promise<void> {
  return invoke<void>("report_drop_shot", { id });
}

export interface ReportFacts {
  version: string;
  transcript_path: string | null;
  transcript_note: string | null;
  pty_host: string;
  /** T1856 row 10: the app log file and its last lines (raw; `redactSecrets` before writing). */
  log_path: string | null;
  log_tail: string[];
  /** B642: the flight recorder's last minutes (absent / empty in a build without it). */
  flight_tail?: string[];
  /** B624: the view's start / ready / crash / freeze history, every build (raw: scrub before use). */
  view_history?: string[];
}

export async function reportFacts(workingDir: string | null, sessionId: string | null): Promise<ReportFacts> {
  return invoke<ReportFacts>("report_facts", { workingDir, sessionId });
}

/** PNG bytes of the calling window (raw binary over IPC); the backend keeps a copy for the write.
 *  B607: no `id` = the dialog opens (shot 0, nothing else held); an `id` = one more capture. */
export async function reportCapture(id?: number): Promise<ArrayBuffer> {
  return id === undefined ? invoke<ArrayBuffer>("report_capture") : invoke<ArrayBuffer>("report_capture", { id });
}

/** B81: record the next `seconds` of the window as an animated PNG, held for `writeReport`. */
export async function reportRecordClip(seconds: number): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("report_record_clip", { seconds });
}

export interface ReportWritten {
  md_path: string;
  /** B607: every screenshot written, in the dialog's order (the first is <stem>.png when alone). */
  png_paths: string[];
  /** B81: the clip next to the report, when one was recorded and kept. */
  clip_path?: string | null;
  /** B691.8: the JSON attachment next to the report (the profiler's data). */
  json_path?: string | null;
}

export async function writeReport(args: {
  stem: string;
  markdown: string;
  /** B607: the held shots to write, by id, in the dialog's order (empty = no screenshot). */
  shots: number[];
  withClip?: boolean;
  /** B691.8: JSON text written beside the report as `<stem>.json` and linked from it. */
  attachment?: string;
}): Promise<ReportWritten> {
  return invoke<ReportWritten>("write_report", args);
}

// s835: `QuotaState` and `readQuotaState` are GONE with the harness state file they described
// (`tools/forge-hub/state.json`). The 5h / 7d figures come from `readUsageQuota` below — the
// launcher's own reader of Claude Code's usage API, which needs no configuration.


// --- s839 obs 14: debug perf HUD -----------------------------------------
//
// One sample per second while the HUD is open: the roster comes from a `ps` scan at most every
// 10 s, the CPU/RSS numbers from `proc_pidinfo` per pid. There is no percentage in the payload —
// the kernel's own `pcpu` is a decayed average, so the HUD differentiates `cpu_ms` itself.
