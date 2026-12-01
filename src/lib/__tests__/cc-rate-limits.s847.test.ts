// T1775 (owner s847 08:35) — the top bar's 5h / 7d must be CLAUDE CODE'S numbers.
//
// THE CASE, from his screenshot pair taken in the same minute: the launcher said `5h 69%` and the
// terminal statusline said `5h: 46%`. Two sources — the OAuth usage endpoint (the launcher's) and
// Claude Code's own `rate_limits` (the statusline's) — and on this Team account they disagree.
//
// FAILS BEFORE: `resolveAppQuota` had one input, the endpoint, so there was nothing to prefer and
// nothing to mark. These cases pin the rule that replaced it: Claude Code's figure wins per
// WINDOW, an endpoint figure is marked `~`, and a window nobody reported stays `?`.

import { describe, it, expect } from "vitest";
import { mergeCcRateLimits, resolveAppQuota, type UsageQuotaState, type CcRateLimits } from "@/lib/app-quota";

const NOW = Date.parse("2026-09-20T09:00:00Z");

const ENDPOINT: UsageQuotaState = {
  available: true,
  reason: null,
  five_hour_pct: 69,
  five_hour_resets_at: "2026-09-20T12:00:00Z",
  seven_day_pct: 11,
  seven_day_resets_at: "2026-09-26T00:00:00Z",
  age_seconds: 30,
};

const CC: CcRateLimits = {
  at: "2026-09-20T08:59:40Z",
  five_hour_pct: 46,
  five_hour_resets_at: "2026-09-20T12:00:00Z",
  seven_day_pct: 17,
  seven_day_resets_at: "2026-09-26T00:00:00Z",
};

describe("T1775 — one number on screen, one named source", () => {
  it("THE SCREENSHOT: Claude Code's figure wins over the endpoint's", () => {
    const q = resolveAppQuota({ usage: ENDPOINT, rateLimits: CC, now: NOW });
    expect(q.fiveHour.pct).toBe(46);
    expect(q.fiveHour.label).toBe("46%"); // no mark: this IS the session's own number
    expect(q.fiveHour.source).toBe("cc-rate-limits");
    expect(q.sevenDay.pct).toBe(17);
    expect(q.sevenDay.source).toBe("cc-rate-limits");
    expect(q.fiveHour.title).toContain("Claude Code's own statusline");
  });

  it("with no shim reading the endpoint still answers — MARKED, never silently", () => {
    const q = resolveAppQuota({ usage: ENDPOINT, rateLimits: null, now: NOW });
    expect(q.fiveHour.pct).toBe(69);
    expect(q.fiveHour.label).toBe("~69%");
    expect(q.fiveHour.source).toBe("usage-api");
    expect(q.fiveHour.title).toContain("measured to disagree");
    expect(q.sevenDay.label).toBe("~11%");
  });

  it("half a reading is the better half: per WINDOW, not per payload", () => {
    const q = resolveAppQuota({
      usage: ENDPOINT,
      rateLimits: { ...CC, seven_day_pct: null, seven_day_resets_at: null },
      now: NOW,
    });
    expect(q.fiveHour.label).toBe("46%");
    expect(q.sevenDay.label).toBe("~11%");
    expect(q.sevenDay.source).toBe("usage-api");
  });

  it("Claude Code alone (the endpoint refused) is a complete answer", () => {
    const refused: UsageQuotaState = {
      available: false,
      reason: "rate_limit_error",
      five_hour_pct: null,
      five_hour_resets_at: null,
      seven_day_pct: null,
      seven_day_resets_at: null,
      age_seconds: null,
    };
    const q = resolveAppQuota({ usage: refused, rateLimits: CC, now: NOW });
    expect(q.fiveHour.label).toBe("46%");
    expect(q.sevenDay.label).toBe("17%");
    // The 7-day pace target needs the reset instant, and Claude Code carries it.
    expect(q.sevenDay.expectedPct).not.toBeNull();
  });

  // s847 REVIEW DEFECT: a closed session's last shim file stayed "the newest reading" for ever,
  // so a figure from a dead session rendered as live with no age and no mark. A stale reading now
  // drops below the endpoint, and when it is all there is, it is marked and carries its age.
  it("a STALE Claude Code reading loses to a live endpoint answer", () => {
    const q = resolveAppQuota({
      usage: ENDPOINT,
      rateLimits: { ...CC, stale: true, age_seconds: 4_000 },
      now: NOW,
    });
    expect(q.fiveHour.pct).toBe(69);
    expect(q.fiveHour.label).toBe("~69%");
    expect(q.fiveHour.source).toBe("usage-api");
  });

  it("a stale reading under an hour old with nothing else is SHOWN, marked, with its age", () => {
    const q = resolveAppQuota({
      usage: null,
      rateLimits: { ...CC, at: new Date(NOW - 1_800_000).toISOString(), stale: true, age_seconds: 1_800 },
      now: NOW,
    });
    expect(q.fiveHour.pct).toBe(46);
    expect(q.fiveHour.label).toBe("~46%");
    expect(q.fiveHour.source).toBe("cc-rate-limits-stale");
    expect(q.fiveHour.title).toContain("30m ago"); // the file's own age, not "just now"
    // ...and NOT the endpoint's "the last refresh FAILED" sentence: nothing failed here, the
    // session that wrote the file simply ended.
    expect(q.fiveHour.title).not.toContain("last refresh FAILED");
    const merged = mergeCcRateLimits(null, { ...CC, at: new Date(NOW - 1_800_000).toISOString(), stale: true, age_seconds: 1_800 }, NOW)!;
    expect(merged.stale).toBe(true);
    expect(merged.age_seconds).toBe(1_800);
  });

  // mizar-7d-stale (his report 27.11): a day-old 98 % from a closed session read as current while a
  // live Claude Code said 37 %. Past an hour the reading is not the figure: `?`, and the tooltip says
  // the last figure, its age and how to get a live one.
  it("a stale reading over an hour old is not the figure: `?`, the last figure, its age and the switch", () => {
    const dayOld = { ...CC, at: new Date(NOW - 86_400_000).toISOString(), stale: true, age_seconds: 86_400, seven_day_pct: 98 };
    const off = { available: false, off: true, reason: "the usage request is off", five_hour_pct: null, five_hour_resets_at: null, seven_day_pct: null, seven_day_resets_at: null, age_seconds: null, stale: false };
    for (const usage of [null, off]) {
      const q = resolveAppQuota({ usage, rateLimits: dayOld, now: NOW });
      expect(q.sevenDay.pct).toBeNull();
      expect(q.sevenDay.label).toBe("?");
      expect(q.sevenDay.title).toContain("98%");
      expect(q.sevenDay.title).toContain("1d ago");
      expect(q.sevenDay.title).toContain("keep a Claude Code session open"); // D0078: no switch to point at
      expect(q.fiveHour.label).toBe("?");
    }
    // the file's own age may lag: the reading's instant decides as well
    const q = resolveAppQuota({ usage: null, rateLimits: { ...dayOld, age_seconds: 5 }, now: NOW });
    expect(q.sevenDay.label).toBe("?");
  });

  it("a FRESH reading is unmarked and ageless — the live case is untouched", () => {
    const q = resolveAppQuota({ usage: ENDPOINT, rateLimits: { ...CC, stale: false }, now: NOW });
    expect(q.fiveHour.label).toBe("46%");
    expect(q.fiveHour.source).toBe("cc-rate-limits");
    const merged = mergeCcRateLimits(ENDPOINT, { ...CC, stale: false, age_seconds: 4 })!;
    expect(merged.stale).toBe(false);
    expect(merged.age_seconds).toBeNull();
  });

  it("neither source: `?`, never a zero", () => {
    const q = resolveAppQuota({ usage: null, rateLimits: null, now: NOW });
    expect(q.fiveHour.label).toBe("?");
    expect(q.fiveHour.pct).toBeNull();
    expect(q.fiveHour.source).toBe("unknown");
  });

  it("a shim reading carries no endpoint age or staleness with it", () => {
    const stale: UsageQuotaState = { ...ENDPOINT, stale: true, age_seconds: 4_000, reason: "429" };
    const merged = mergeCcRateLimits(stale, CC)!;
    expect(merged.stale).toBe(false);
    expect(merged.age_seconds).toBeNull();
    // ...but an endpoint-supplied window keeps both.
    const endpointOnly = mergeCcRateLimits(stale, null)!;
    expect(endpointOnly.stale).toBe(true);
    expect(endpointOnly.age_seconds).toBe(4_000);
  });
});

describe("B210: when the two sources disagree, the tooltip says both", () => {
  it("THE REPORT: Claude Code's 7d stays at 5 % while the account is at 15 % - both figures are shown", () => {
    const q = resolveAppQuota({ usage: { ...ENDPOINT, seven_day_pct: 15 }, rateLimits: { ...CC, seven_day_pct: 5 }, now: NOW });
    expect(q.sevenDay.pct).toBe(5); // T1775: Claude Code's figure still wins
    expect(q.sevenDay.title).toContain("The usage API says 15% for this window");
  });

  it("a gap of 3 points or less says nothing (the two round differently)", () => {
    const q = resolveAppQuota({ usage: { ...ENDPOINT, seven_day_pct: 19 }, rateLimits: { ...CC, seven_day_pct: 17 }, now: NOW });
    expect(q.sevenDay.title).not.toContain("disagree");
  });

  it("the 5-hour window too", () => {
    const q = resolveAppQuota({ usage: ENDPOINT, rateLimits: CC, now: NOW });
    expect(q.fiveHour.title).toContain("The usage API says 69% for this window");
  });
});
