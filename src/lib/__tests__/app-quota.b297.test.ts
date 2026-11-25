// B297 § 7: the 5-hour gauge carries the pace projection - yellow when the pace reaches the limit
// before the reset, red within thirty minutes, and the sentence in the tooltip; only for a figure
// from Claude Code's own readings.
import { describe, it, expect } from "vitest";
import { resolveAppQuota, type CcRateLimits, type UsageQuotaState } from "../app-quota";
import type { FiveHourPace } from "../limits-pace";

const NOW = Date.parse("2026-10-23T10:00:00Z");
const cc = (five: number): CcRateLimits => ({
  at: new Date(NOW - 5000).toISOString(),
  age_seconds: 5,
  stale: false,
  five_hour_pct: five,
  five_hour_resets_at: new Date(NOW + 3 * 3600_000).toISOString(),
  seven_day_pct: 30,
  seven_day_resets_at: new Date(NOW + 100 * 3600_000).toISOString(),
});
const endpoint = (five: number): UsageQuotaState => ({
  available: true,
  reason: null,
  five_hour_pct: five,
  five_hour_resets_at: new Date(NOW + 3 * 3600_000).toISOString(),
  seven_day_pct: 30,
  seven_day_resets_at: new Date(NOW + 100 * 3600_000).toISOString(),
  age_seconds: 20,
});
const pace = (minutesToHit: number): FiveHourPace => ({
  pctPerHour: 48,
  hitsAtMs: NOW + minutesToHit * 60_000,
  resetsAtMs: NOW + 3 * 3600_000,
  beforeReset: true,
  minutesToHit,
  samples: 3,
});

describe("resolveAppQuota with a pace", () => {
  it("forbids green and names the instant when the pace reaches the limit before the reset", () => {
    const q = resolveAppQuota({ rateLimits: cc(40), pace: pace(45), now: NOW });
    expect(q.fiveHour.tone).toBe("yellow");
    expect(q.fiveHour.projection).toMatch(/^100% at \d\d:\d\d$/);
    expect(q.fiveHour.title).toMatch(/At this pace \(48 %\/h over 3 readings\)/);
  });

  it("turns red within thirty minutes", () => {
    const q = resolveAppQuota({ rateLimits: cc(40), pace: pace(12), now: NOW });
    expect(q.fiveHour.tone).toBe("red");
  });

  it("leaves a figure that is already red or yellow by level alone", () => {
    const q = resolveAppQuota({ rateLimits: cc(95), pace: pace(45), now: NOW });
    expect(q.fiveHour.tone).toBe("red");
  });

  it("says nothing without a projection, and never on the endpoint's figure", () => {
    const quiet = resolveAppQuota({ rateLimits: cc(40), pace: null, now: NOW });
    expect(quiet.fiveHour.tone).toBe("green");
    expect(quiet.fiveHour.projection).toBeNull();
    expect(quiet.fiveHour.title).not.toMatch(/At this pace/);
    const fromEndpoint = resolveAppQuota({ usage: endpoint(40), rateLimits: null, pace: pace(12), now: NOW });
    expect(fromEndpoint.fiveHour.source).toBe("usage-api");
    expect(fromEndpoint.fiveHour.tone).toBe("green");
    expect(fromEndpoint.fiveHour.projection).toBeNull();
  });
});
