// T1889 (s852, owner 15:01): a session's scheduled wakeup - when it fires, why, what it will do.
//
// The facts come from the session transcript (Rust `wakeup.rs`: the newest `ScheduleWakeup`, its
// fire time from the tool result, and whether a later turn, replacement or `stop: true` ended it).
// What is left is clock work, done here: the countdown, "missed" (the time passed and no turn
// started, i.e. the session was not alive to fire it) and the prompt-cache rule.

import { invoke } from "@tauri-apps/api/core";

export interface WakeupFacts {
  tool_use_id: string;
  state: "pending" | "fired" | "stopped";
  scheduled_at_ms: number | null;
  fire_at_ms: number | null;
  reason: string | null;
  prompt: string | null;
  last_model_call_ms: number | null;
}

export async function sessionWakeup(workingDir: string, sessionId: string): Promise<WakeupFacts | null> {
  return invoke<WakeupFacts | null>("session_wakeup", { workingDir, sessionId });
}

/** Claude Code's prompt cache lives one hour after the session's last model call. */
export const CACHE_TTL_MS = 60 * 60 * 1000;
/** A wakeup is "missed" once its time is this far behind with no turn started. */
export const MISSED_GRACE_MS = 60 * 1000;
export const WAKEUP_POLL_MS = 30 * 1000;

/** B374: the session's turn as the pane knows it. Claude Code fires a wakeup only once the session
 *  is idle: one due while a turn runs waits for that turn to end. */
export interface WakeupTurn {
  open: boolean;
  /** when the last turn ended, epoch ms (0 = none seen) */
  lastEndMs: number;
}

export interface WakeupView {
  /** "due": its time passed while a turn runs; it fires when that turn ends. */
  status: "pending" | "due" | "missed";
  /** "15:45" */
  time: string;
  /** "38 min", "1 h 12 min", "<1 min", "due", "missed" */
  countdown: string;
  /** the fire time is more than the cache TTL after the last model call */
  coldCache: boolean;
  fireAtMs: number;
  reason: string | null;
  prompt: string | null;
}

function hhmm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatCountdown(ms: number): string {
  if (ms < 60_000) return "<1 min";
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** What the chip shows now, or null for no chip (none scheduled, fired, stopped, time unknown). */
export function wakeupView(f: WakeupFacts | null | undefined, nowMs: number, turn?: WakeupTurn): WakeupView | null {
  if (!f || f.state !== "pending" || f.fire_at_ms === null) return null;
  const left = f.fire_at_ms - nowMs;
  // B374 (owner 2026-10-26: "18:39 missed" at 18:59 while he kept talking to it): his messages went
  // into one long turn, so no turn started after the fire time. The grace runs from the later of
  // the fire time and the turn's end; while a turn runs, the wakeup is due, not missed.
  const due = left < 0 && turn?.open === true;
  const since = Math.max(f.fire_at_ms, turn?.lastEndMs ?? 0);
  const missed = !due && left < 0 && nowMs - since > MISSED_GRACE_MS;
  return {
    status: due ? "due" : missed ? "missed" : "pending",
    time: hhmm(f.fire_at_ms),
    countdown: due ? "due" : missed ? "missed" : formatCountdown(Math.max(0, left)),
    coldCache: f.last_model_call_ms !== null && f.fire_at_ms - f.last_model_call_ms > CACHE_TTL_MS,
    fireAtMs: f.fire_at_ms,
    reason: f.reason,
    prompt: f.prompt,
  };
}
