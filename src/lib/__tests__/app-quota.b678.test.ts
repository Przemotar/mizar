// B678 (his word 27.11 "usage still broken"; E19): on his account Claude Code's status line carries
// rate_limits.seven_day and never five_hour (94 of 94 files). The 5-hour figure is then not "not
// reported yet" - the account has no 5-hour window, and the gauge says so.

import { describe, it, expect } from "vitest";
import { resolveAppQuota, type CcRateLimits, type UsageQuotaState } from "@/lib/app-quota";

const NOW = Date.parse("2026-11-28T06:00:00Z");

/** B598: the usage request is off (the default). */
const off: UsageQuotaState = {
  available: false,
  reason: null,
  off: true,
  five_hour_pct: null,
  five_hour_resets_at: null,
  seven_day_pct: null,
  seven_day_resets_at: null,
  age_seconds: null,
  stale: false,
};

const live = (five: number | null): CcRateLimits => ({
  at: "2026-11-28T05:59:50Z",
  age_seconds: 10,
  stale: false,
  five_hour_pct: five,
  five_hour_resets_at: five == null ? null : "2026-11-28T09:00:00Z",
  seven_day_pct: 54,
  seven_day_resets_at: "2026-11-30T21:00:00Z",
});

describe("B678: an account whose Claude Code reports no 5-hour window", () => {
  it("says the account has no 5-hour window, not that no session has reported it", () => {
    const q = resolveAppQuota({ usage: off, rateLimits: live(null), now: NOW });
    expect(q.sevenDay.pct).toBe(54);
    expect(q.fiveHour.pct).toBeNull();
    expect(q.fiveHour.title).toMatch(/reports no 5-hour window for this account/);
    expect(q.fiveHour.title).not.toMatch(/has reported this window/);
  });

  it("a reading that carries the 5-hour window shows it", () => {
    const q = resolveAppQuota({ usage: off, rateLimits: live(12), now: NOW });
    expect(q.fiveHour.pct).toBe(12);
  });

  it("with no reading at all, the gauge still says nothing has reported yet", () => {
    const q = resolveAppQuota({ usage: off, rateLimits: null, now: NOW });
    expect(q.fiveHour.title).toMatch(/No Claude Code session has reported this window/);
  });
});
