// B657 (his question 2026-11-26: "7d ~98% +27pp - did my banked reset do this?"): the
// usage endpoint answered Mizar 429 for hours, so the 7-day gauge kept the endpoint's last reading
// (98 %) although Claude Code's own statusline had since said 8 %. While the endpoint's refresh fails,
// the NEWER of the two old readings is shown, and the gauge says which source it is and why.

import { describe, it, expect } from "vitest";
import { resolveAppQuota, type CcRateLimits, type UsageQuotaState } from "@/lib/app-quota";

const NOW = Date.parse("2026-11-26T04:20:00Z");
const REASON = "the last refresh failed (the usage endpoint answered 429)";

/** The endpoint's cache: its last good reading 3 h ago, every refresh since refused. */
const failingApi: UsageQuotaState = {
  available: true,
  reason: REASON,
  five_hour_pct: null,
  five_hour_resets_at: null,
  seven_day_pct: 98,
  seven_day_resets_at: "2026-11-28T21:00:00Z",
  age_seconds: 3 * 3600,
  stale: true,
};

/** Claude Code's last statusline reading: half an hour old (no pane has drawn it since), after the reset. */
const oldCc: CcRateLimits = {
  at: "2026-11-26T03:50:00Z",
  age_seconds: 1800,
  stale: true,
  five_hour_pct: null,
  five_hour_resets_at: null,
  seven_day_pct: 8,
  seven_day_resets_at: "2026-11-28T21:00:00Z",
};

describe("B657: the 7-day gauge while the usage endpoint answers 429", () => {
  it("shows Claude Code's newer reading, marked, naming its source and the endpoint's failure", () => {
    const q = resolveAppQuota({ usage: failingApi, rateLimits: oldCc, now: NOW });
    expect(q.sevenDay.pct).toBe(8);
    expect(q.sevenDay.label).toBe("~8%");
    expect(q.sevenDay.source).toBe("cc-rate-limits-stale");
    expect(q.sevenDay.title).toContain("statusline reading Claude Code wrote");
    expect(q.sevenDay.title).toContain("its refresh fails: rate-limited");
    // the endpoint's own older figure is still named
    expect(q.sevenDay.title).toContain("98%");
    expect(q.reading.stale).toBe(true);
  });

  // mizar-7d-stale: past an hour Claude Code's reading is not shown; the endpoint's even older failing
  // one is not either - `?`, and the tooltip names the last figure, its age and the switch.
  it("neither old reading is shown once Claude Code's is past an hour", () => {
    const hourOld: CcRateLimits = { ...oldCc, at: "2026-11-26T03:15:16Z", age_seconds: 3884 };
    const q = resolveAppQuota({ usage: failingApi, rateLimits: hourOld, now: NOW });
    expect(q.sevenDay.pct).toBeNull();
    expect(q.sevenDay.label).toBe("?");
    expect(q.sevenDay.title).toContain("8%");
  });

  it("keeps the endpoint's reading when Claude Code's is the older one", () => {
    const q = resolveAppQuota({ usage: { ...failingApi, age_seconds: 600 }, rateLimits: oldCc, now: NOW });
    expect(q.sevenDay.pct).toBe(98);
    expect(q.sevenDay.source).toBe("usage-api");
  });

  it("keeps the endpoint's reading while its refresh works, however old Claude Code's is", () => {
    const q = resolveAppQuota({ usage: { ...failingApi, stale: false, reason: null, age_seconds: 4000 }, rateLimits: oldCc, now: NOW });
    expect(q.sevenDay.pct).toBe(98);
    expect(q.sevenDay.source).toBe("usage-api");
  });

  it("a window Claude Code's reading lacks stays the endpoint's", () => {
    const q = resolveAppQuota({ usage: { ...failingApi, five_hour_pct: 40, five_hour_resets_at: "2026-11-26T06:00:00Z" }, rateLimits: oldCc, now: NOW });
    expect(q.fiveHour.pct).toBe(40);
    expect(q.fiveHour.source).toBe("usage-api");
    expect(q.sevenDay.pct).toBe(8);
  });
});
