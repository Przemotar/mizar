// T1760 step 2 — the in-app round arithmetic. Every fixture is hand-built so the RIGHT ANSWER IS
// KNOWN INDEPENDENTLY of the code under test: the prompt totals are chosen, the output is chosen,
// so the expected delta is arithmetic done on paper.
//
// The rules under test are the ones `scripts/usage-audit.mjs` measured and pinned (its § 1). B264:
// only the calibration is left (the per-result costs, ledger and "what loaded" rows went with the
// Debug usage view).

import { describe, it, expect } from "vitest";
import { CALIB_MIN_N, EXACT_OTHER_BYTES_MAX, apiCallsOf, calibrationOf, roundsOf } from "../usage-rounds";
import type { ObservabilityEvent } from "../tauri";

function growth(
  turn: number,
  apiCallId: string,
  timestamp: number,
  promptParts: { input: number; cacheRead: number; cacheWrite: number },
  output: number,
): ObservabilityEvent {
  return {
    kind: "context_growth",
    session_id: "s1",
    fresh_tokens: promptParts.cacheWrite,
    cache_creation_tokens: promptParts.cacheWrite,
    cache_creation_5m: 0,
    cache_creation_1h: promptParts.cacheWrite,
    cache_read_tokens: promptParts.cacheRead,
    input_tokens: promptParts.input,
    output_tokens: output,
    api_call_id: apiCallId,
    turn,
    timestamp,
  } as ObservabilityEvent;
}

/** An API call whose PROMPT TOTAL is exactly `total` (the split between the three fields is noise). */
function call(turn: number, id: string, ts: number, total: number, output: number): ObservabilityEvent {
  return growth(turn, id, ts, { input: 2, cacheRead: total - 2, cacheWrite: 0 }, output);
}

function result(toolUseId: string, turn: number, ts: number, bytes: number): ObservabilityEvent {
  return { kind: "tool_result", session_id: "s1", tool_use_id: toolUseId, bytes, is_error: false, turn, timestamp: ts } as ObservabilityEvent;
}

function load(label: string, detail: string, turn: number, ts: number, bytes: number, uuid = "u1"): ObservabilityEvent {
  return { kind: "context_load", session_id: "s1", record_uuid: uuid, label, detail, bytes, turn, timestamp: ts } as ObservabilityEvent;
}

describe("API calls", () => {
  it("collapses the records of ONE call by api_call_id (the T1745 scar: usage counted per block)", () => {
    const events = [
      growth(1, "req_a", 100, { input: 2, cacheRead: 40_000, cacheWrite: 0 }, 50),
      growth(1, "req_a", 101, { input: 2, cacheRead: 40_000, cacheWrite: 0 }, 50),
      growth(1, "req_b", 200, { input: 2, cacheRead: 41_000, cacheWrite: 0 }, 10),
    ];
    const calls = apiCallsOf(events);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.promptTotal).toBe(40_002);
    expect(calls[1]!.promptTotal).toBe(41_002);
  });

  it("an event without an api_call_id is keyed by its timestamp instead of vanishing", () => {
    const a = growth(1, "", 100, { input: 1, cacheRead: 10, cacheWrite: 0 }, 5);
    const b = growth(1, "", 200, { input: 1, cacheRead: 20, cacheWrite: 0 }, 5);
    expect(apiCallsOf([a, b])).toHaveLength(2);
  });
});

describe("the round delta subtracts the model's own output", () => {
  it("delta = promptAfter - promptBefore - outputBefore", () => {
    // On paper: 10 000 -> 12 000 with 500 tokens of output in between = 1 500 of tool result.
    const events = [call(1, "a", 100, 10_000, 500), result("t1", 1, 150, 3_000), call(1, "b", 200, 12_000, 10)];
    const rounds = roundsOf(events, apiCallsOf(events));
    expect(rounds).toHaveLength(1);
    expect(rounds[0]!.rawDelta).toBe(2_000);
    expect(rounds[0]!.delta).toBe(1_500);
  });
});

function calibratedSession(): ObservabilityEvent[] {
  const events: ObservabilityEvent[] = [];
  let prompt = 10_000;
  for (let i = 0; i < CALIB_MIN_N + 1; i++) {
    const ts = 100 + i * 10;
    events.push(call(1, `c${i}`, ts, prompt, 0));
    events.push(result(`r${i}`, 1, ts + 2, 200)); // 200 bytes
    prompt += 100; // 100 tokens -> exactly 2.0 bytes per token
  }
  events.push(call(1, "cN", 100 + (CALIB_MIN_N + 1) * 10, prompt, 0));
  return events;
}

describe("calibration", () => {
  it("measures chars per token from this session's own exact rounds", () => {
    const cal = calibrationOf(calibratedSession());
    expect(cal.charsPerToken).toBeCloseTo(2.0, 5);
    expect(cal.n).toBe(CALIB_MIN_N + 1);
    expect(cal.droppedOutsideBand).toBe(0);
  });

  it("refuses to calibrate on too few rounds - unknown, never the folk 4", () => {
    const events = [call(1, "a", 100, 10_000, 0), result("t1", 1, 110, 200), call(1, "b", 200, 10_100, 0)];
    const cal = calibrationOf(events);
    expect(cal.n).toBe(1);
    expect(cal.charsPerToken).toBeNull();
  });

  it("drops a ratio outside the stated band and COUNTS what it dropped", () => {
    // A truncated result: 358 700 bytes that cost 2 600 tokens = 138 bytes/token (measured s845).
    const events = [call(1, "a", 100, 10_000, 0), result("big", 1, 110, 358_700), call(1, "b", 200, 12_600, 0)];
    const cal = calibrationOf(events);
    expect(cal.consideredN).toBe(1);
    expect(cal.droppedOutsideBand).toBe(1);
    expect(cal.n).toBe(0);
  });

  it("a load above the tolerance keeps the round out of the calibration", () => {
    const events: ObservabilityEvent[] = [];
    let prompt = 10_000;
    for (let i = 0; i < CALIB_MIN_N + 1; i++) {
      const ts = 100 + i * 10;
      events.push(call(1, `c${i}`, ts, prompt, 0));
      events.push(load("instructions", "CLAUDE.md", 1, ts + 1, EXACT_OTHER_BYTES_MAX + 1));
      events.push(result(`r${i}`, 1, ts + 2, 200));
      prompt += 100;
    }
    events.push(call(1, "cN", 100 + (CALIB_MIN_N + 1) * 10, prompt, 0));
    expect(calibrationOf(events).consideredN).toBe(0);
  });

  it("a round that crosses a turn boundary is not a measurement", () => {
    const events = [call(1, "a", 100, 10_000, 0), result("t1", 1, 110, 200), call(2, "b", 200, 10_100, 0)];
    expect(roundsOf(events, apiCallsOf(events))[0]!.crossesTurn).toBe(true);
    expect(calibrationOf(events).consideredN).toBe(0);
  });
});
