// B768 (his report 2.12, Mac, two accounts): the gauge said 5h 0 % and 7d 0 % while neither of his
// accounts was at 0 %. Measured in ~/.claude-launcher/statusline: a session written 1 s after its
// start (cost 0, nothing measured) carried 5h 0 % / 7d 0 % with a 7d reset two days later than the
// 52 % every answering session reported; the later reset won (B370's rule). Now a reading from
// before the first API call is no figure, and of two open windows the newest figure wins.
import { describe, it, expect } from "vitest";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";
import { accountLimits, beforeFirstCall, mergeReading } from "@/stores/statuslineFeedStore";

const NOW = Date.parse("2026-12-02T11:30:00Z");
const SAT = "2026-12-05T21:00:00.000Z"; // the answering sessions' 7d reset
const MON = "2026-12-07T07:00:00.000Z"; // the start-up reading's 7d reset
const FIVE = "2026-12-02T16:20:00.000Z";

const reading = (
  session_uuid: string,
  at: string,
  five: number | null,
  seven: number | null,
  sevenReset: string,
  answered: boolean,
  cost = 1,
): StatuslineReading => ({
  at,
  session_uuid,
  age_seconds: 1,
  stale: false,
  model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
  context_window: answered
    ? { used_pct: 9, size: 1_000_000, total_input: 92_199, total_output: 800, measured: true }
    : { used_pct: null, size: 1_000_000, total_input: 0, total_output: 0, measured: false },
  cost_usd: answered ? cost : 0,
  effort: null,
  fast_mode: null,
  thinking: null,
  prompt_cache: { warm: null, caching_observed: null, expires_at: null, hit_ratio: null },
  session_name: null,
  exceeds_200k: null,
  rate_limits: {
    five_hour: { pct: five, resets_at: five == null ? null : FIVE },
    seven_day: { pct: seven, resets_at: sevenReset },
  },
  cc_version: "2.1.334",
});

describe("B768 - the account's figures come from answers, the newest first", () => {
  it("THE CASE: the start-up 0 % / 0 % no longer beats the answering sessions' 52 %", () => {
    let by: Record<string, StatuslineReading> = {};
    by = mergeReading(by, reading("bc4b3182", "2026-12-02T11:20:33Z", 0, 0, MON, false));
    by = mergeReading(by, reading("a9d35f5c", "2026-12-02T11:27:52Z", null, 52, SAT, true));
    by = mergeReading(by, reading("1a89325a", "2026-12-02T11:28:00Z", null, 52, SAT, true));
    const rl = accountLimits(by, NOW)!;
    expect(rl.seven_day_pct).toBe(52);
    expect(rl.seven_day_resets_at).toBe(SAT);
    expect(rl.five_hour_pct).toBeNull();
  });

  it("a reading before the first call is told apart from one after", () => {
    expect(beforeFirstCall(reading("x", "2026-12-02T11:20:33Z", 0, 0, MON, false))).toBe(true);
    expect(beforeFirstCall(reading("x", "2026-12-02T11:27:52Z", null, 52, SAT, true))).toBe(false);
  });

  it("a redraw that repeats an old figure does not make it the newest", () => {
    let by: Record<string, StatuslineReading> = {};
    // account A answered at 11:00; account B answered at 11:10
    by = mergeReading(by, reading("a", "2026-12-02T11:00:00Z", null, 70, SAT, true, 2));
    by = mergeReading(by, reading("b", "2026-12-02T11:10:00Z", null, 30, MON, true, 3));
    // A's idle session redraws at 11:20 with the same figure and cost
    by = mergeReading(by, reading("a", "2026-12-02T11:20:00Z", null, 70, SAT, true, 2));
    expect(by.a.figure_at).toBe("2026-12-02T11:00:00Z");
    expect(accountLimits(by, NOW)!.seven_day_pct).toBe(30);
    // A answers again at 11:25: now A's figure is the newest
    by = mergeReading(by, reading("a", "2026-12-02T11:25:00Z", null, 71, SAT, true, 2.5));
    expect(accountLimits(by, NOW)!.seven_day_pct).toBe(71);
  });
});
