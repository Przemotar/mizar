// T1760 - the usage data layer. B264: only the chars-per-token calibration is left (the subagent
// Context panel reads it); the Debug usage view's per-result costs, ledger and "what loaded" rows
// went with that view. Method of `scripts/usage-audit.mjs` (see its header), ported to
// `ObservabilityEvent`s because the UI never holds transcript rows (T1745). `usage` is recorded per
// API call, so
//
//   round delta = promptTotal(k+1) - promptTotal(k) - output(k)
//
// and when exactly one tool result arrived in that gap, the delta IS that result's cost; a round
// crossing a turn boundary also carries the user's message and per-turn reminders, so it is skipped.

import type { ObservabilityEvent } from "./tauri";

export interface ApiCall {
  id: string;
  turn: number;
  atMs: number;
  /** input + cache_read + cache_creation: everything the API was given for this call. */
  promptTotal: number;
  output: number;
}

/**
 * The session's API calls, collapsed by `api_call_id`: CC repeats one call's usage on every content
 * block record (counting records multiplied cost, T1745). No `api_call_id` -> keyed by timestamp.
 */
export function apiCallsOf(events: readonly ObservabilityEvent[] | undefined): ApiCall[] {
  if (!events || events.length === 0) return [];
  const byCall = new Map<string, ApiCall>();
  for (const e of events) {
    if (e.kind !== "context_growth") continue;
    const id = e.api_call_id || `ts:${e.timestamp}`;
    byCall.set(id, {
      id,
      turn: e.turn,
      atMs: e.timestamp,
      promptTotal: (e.input_tokens ?? 0) + (e.cache_read_tokens ?? 0) + (e.cache_creation_tokens ?? 0),
      output: e.output_tokens ?? 0,
    });
  }
  return [...byCall.values()].sort((a, b) => a.atMs - b.atMs);
}

export interface Round {
  index: number;
  before: ApiCall;
  after: ApiCall;
  /** promptAfter - promptBefore - outputBefore: what ENTERED the context in this gap. */
  delta: number;
  /** The difference before the model's own output is subtracted - kept so the UI can show it. */
  rawDelta: number;
  /** Tool results that arrived in this gap. */
  toolUseIds: string[];
  /** Everything else that arrived: reminders, hook output, instruction loads, skill bodies. */
  othersBytes: number;
  othersCount: number;
  /** The two calls belong to different turns, so the user's message rode in this gap too. */
  crossesTurn: boolean;
}

/**
 * How much OTHER payload a round may carry and still be `exact`. MEASURED (s845 transcript): a
 * per-turn reminder (~49 chars) rides in nearly every gap, so excluding them leaves zero exact
 * rounds; the tolerance is stated and each round records what it carried.
 */
export const EXACT_OTHER_BYTES_MAX = 400;

/** The gaps between consecutive API calls, with what arrived in each. */
export function roundsOf(
  events: readonly ObservabilityEvent[] | undefined,
  calls: readonly ApiCall[],
): Round[] {
  if (!events || calls.length < 2) return [];
  const out: Round[] = [];
  for (let i = 0; i < calls.length - 1; i++) {
    const before = calls[i]!;
    const after = calls[i + 1]!;
    const toolUseIds: string[] = [];
    let othersBytes = 0;
    let othersCount = 0;
    for (const e of events) {
      if (e.timestamp <= before.atMs || e.timestamp > after.atMs) continue;
      if (e.kind === "tool_result") {
        toolUseIds.push(e.tool_use_id);
      } else if (e.kind === "context_load" || e.kind === "injected") {
        othersCount += 1;
        othersBytes += e.bytes ?? 0;
      } else if (e.kind === "skill" || e.kind === "file_read") {
        // Enters the context through its tool result; counting it here would charge it twice.
        continue;
      }
    }
    out.push({
      index: i,
      before,
      after,
      delta: after.promptTotal - before.promptTotal - before.output,
      rawDelta: after.promptTotal - before.promptTotal,
      toolUseIds,
      othersBytes,
      othersCount,
      crossesTurn: before.turn !== after.turn,
    });
  }
  return out;
}

/** Bytes that came back for each tool result, from the store's own `tool_result` events. */
export function resultBytes(events: readonly ObservabilityEvent[] | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!events) return out;
  for (const e of events) {
    if (e.kind === "tool_result") out.set(e.tool_use_id, e.bytes ?? 0);
  }
  return out;
}

/** A ratio outside this band is not a measurement of this corpus's density (usage-audit § 1). */
export const CALIB_BAND = { min: 0.5, max: 6 };
/** Below this many exact rounds the session has not calibrated itself; the answer stays `unknown`. */
export const CALIB_MIN_N = 5;

export interface Calibration {
  /** Median chars (bytes) per token from this session's exact rounds. `null` = not calibrated. */
  charsPerToken: number | null;
  n: number;
  consideredN: number;
  droppedOutsideBand: number;
}

/**
 * Chars per token, measured from THIS session's single-result exact rounds. The folk 4 under-counts
 * about 2x on this corpus (measured ~1.6-1.9), hence per-session calibration with a label.
 */
export function calibrationOf(events: readonly ObservabilityEvent[] | undefined): Calibration {
  const empty: Calibration = { charsPerToken: null, n: 0, consideredN: 0, droppedOutsideBand: 0 };
  if (!events) return empty;
  const calls = apiCallsOf(events);
  const rounds = roundsOf(events, calls);
  const bytes = resultBytes(events);
  const ratios: number[] = [];
  let considered = 0;
  let dropped = 0;
  for (const rd of rounds) {
    if (rd.crossesTurn) continue;
    if (rd.toolUseIds.length !== 1) continue;
    if (rd.othersBytes > EXACT_OTHER_BYTES_MAX) continue;
    if (rd.delta < 20) continue;
    const b = bytes.get(rd.toolUseIds[0]!);
    if (b === undefined || b <= 0) continue;
    considered += 1;
    const ratio = b / rd.delta;
    if (!Number.isFinite(ratio) || ratio < CALIB_BAND.min || ratio > CALIB_BAND.max) {
      dropped += 1;
      continue;
    }
    ratios.push(ratio);
  }
  if (ratios.length < CALIB_MIN_N) {
    return { charsPerToken: null, n: ratios.length, consideredN: considered, droppedOutsideBand: dropped };
  }
  const sorted = [...ratios].sort((a, b) => a - b);
  return {
    charsPerToken: sorted[Math.floor(sorted.length / 2)]!,
    n: ratios.length,
    consideredN: considered,
    droppedOutsideBand: dropped,
  };
}
