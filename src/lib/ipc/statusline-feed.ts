// B297 (docs/statusline-feed/SPEC.md): the readings Claude Code's statusline produces, as the shim
// stored them and the Rust feed parsed them (`src-tauri/src/statusline_feed.rs`). One per session;
// pushed on `lc-statusline` the moment a file lands, listed by `cc_statusline_readings` for the
// initial load and the poll fallback. Import through `@/lib/tauri`, the barrel tests mock.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** Mirrors `StatuslineReading` in Rust. Every figure optional: absent = unknown, never zero. */
export interface StatuslineReading {
  /** RFC 3339: when the shim wrote it. */
  at: string;
  session_uuid: string;
  /** How old the file was when read, in seconds; null = unknown (then `stale` is true). */
  age_seconds: number | null;
  /** Past 3 min of silence: the last thing Claude Code said, not what it says now. */
  stale: boolean;
  model: { id: string | null; display_name: string | null };
  context_window: {
    /** Claude Code's own formula: input + cache reads + cache writes, no output. */
    used_pct: number | null;
    /** 200000, or 1000000 for extended-context models. */
    size: number | null;
    total_input: number | null;
    total_output: number | null;
    /** A real API response measured this (false before the first call and right after /compact). */
    measured: boolean;
  };
  cost_usd: number | null;
  effort: string | null;
  fast_mode: boolean | null;
  thinking: boolean | null;
  prompt_cache: {
    warm: boolean | null;
    caching_observed: boolean | null;
    /** RFC 3339. */
    expires_at: string | null;
    hit_ratio: number | null;
  };
  session_name: string | null;
  exceeds_200k: boolean | null;
  rate_limits: {
    five_hour: { pct: number | null; resets_at: string | null };
    seven_day: { pct: number | null; resets_at: string | null };
  };
  cc_version: string | null;
  /** B768: set by the feed store, never by Rust - when this session's limit figures last changed
   *  (RFC 3339). A redraw that repeats the same figures keeps the earlier instant. */
  figure_at?: string;
}

/** The event the Rust watcher emits per new or changed reading. */
export const STATUSLINE_EVENT = "lc-statusline";

/** Every session's current reading (the initial load; the poll tick's fallback). */
export async function readCcStatuslineReadings(): Promise<StatuslineReading[]> {
  const r = await invoke<StatuslineReading[] | null>("cc_statusline_readings");
  return Array.isArray(r) ? r : [];
}

/** A new reading as it lands. */
export function onStatuslineReading(cb: (r: StatuslineReading) => void): Promise<UnlistenFn> {
  return listen<StatuslineReading>(STATUSLINE_EVENT, (e) => {
    if (e.payload && typeof e.payload === "object" && typeof e.payload.session_uuid === "string") cb(e.payload);
  });
}
