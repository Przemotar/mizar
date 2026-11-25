// T1749 (s832) — the 5h / 7d gauge reads the source his statusline reads.
//
// The defect: the app bar said `5h: ? 7d: ?` all day on his Mac. s829 made the gauge honest (live
// pane > fresh forge-hub file > `?`), and on a machine with no forge-hub running a session in a
// TERMINAL that leaves `?` forever — while Claude Code's own statusline printed the real numbers on
// every message. These tests pin the new source's precedence and the pace formula it ports.

import { describe, it, expect } from "vitest";
import { resolveAppQuota, type UsageQuotaState } from "@/lib/app-quota";
import {
  cycleDayNumber,
  dailyTarget,
  formatResetIn,
  formatResetDay,
  paceVerdict,
  paceGlyph,
} from "@/lib/quota-target";

// A real payload, measured live against the endpoint on 2026-09-13 with the Keychain token.
const API: UsageQuotaState = {
  available: true,
  reason: null,
  five_hour_pct: 54,
  five_hour_resets_at: "2026-09-13T20:00:00.857549+00:00",
  seven_day_pct: 17,
  seven_day_resets_at: "2026-09-19T21:00:00.857574+00:00",
  age_seconds: 12,
};

const NOW = Date.parse("2026-09-13T18:30:00Z");


// s835 — the PRECEDENCE block is gone with the sources it ranked: the pane parse read the
// operator's own statusline script, and the file was a harness state file. Neither exists on a
// clean install, so the API is now the only source and `app-quota.test.ts` covers its states.
// What stays here is the pace arithmetic the gauge ports from the statusline, and the live
// reading it was checked against.

describe("the pace formula, ported from statusline.py (lines ~368-400)", () => {
  // 7-day window resetting 2026-09-19T21:00Z. Each `now` below is a fixed instant.
  const reset = "2026-09-19T21:00:00Z";

  it("day 1: just after the cycle started", () => {
    const now = Date.parse("2026-09-13T09:00:00Z"); // ~156 h to reset -> 12 h since
    expect(cycleDayNumber(reset, now)).toBe(1);
    expect(dailyTarget(1)).toBe(14);
  });

  it("day 4: mid-cycle", () => {
    const now = Date.parse("2026-09-16T09:00:00Z"); // ~84 h to reset -> 84 h since
    expect(cycleDayNumber(reset, now)).toBe(4);
    expect(dailyTarget(4)).toBe(57);
  });

  it("day 7 clamps, even in the last minutes of the cycle", () => {
    const now = Date.parse("2026-09-19T20:59:00Z");
    expect(cycleDayNumber(reset, now)).toBe(7);
    expect(dailyTarget(7)).toBe(100);
  });

  it("a reset in the past or beyond a whole cycle yields no day number, so no invented target", () => {
    expect(cycleDayNumber(reset, Date.parse("2026-09-20T00:00:00Z"))).toBeNull();
    expect(cycleDayNumber(reset, Date.parse("2026-09-10T00:00:00Z"))).toBeNull();
    expect(cycleDayNumber(null, NOW)).toBeNull();
    expect(cycleDayNumber("not a date", NOW)).toBeNull();
    expect(dailyTarget(null)).toBeNull();
  });

  it("the verdict and its glyph match the statusline's", () => {
    expect(paceVerdict(48, 57)).toBe("ok");
    expect(paceGlyph(paceVerdict(48, 57))).toBe("✓");
    expect(paceVerdict(58, 57)).toBe("over");
    expect(paceGlyph(paceVerdict(58, 57))).toBe("✗");
    // The boundary is inclusive, exactly as `pct_7d <= daily_target` is.
    expect(paceVerdict(57, 57)).toBe("ok");
  });

  it("the 5h countdown is H:MM, and nothing once the instant has passed", () => {
    expect(formatResetIn("2026-09-13T20:00:00Z", Date.parse("2026-09-13T19:08:00Z"))).toBe("0:52");
    expect(formatResetIn("2026-09-13T20:00:00Z", Date.parse("2026-09-13T17:45:00Z"))).toBe("2:15");
    expect(formatResetIn("2026-09-13T20:00:00Z", Date.parse("2026-09-13T20:00:01Z"))).toBeNull();
    expect(formatResetIn(null, NOW)).toBeNull();
  });

  it("the 7d reset day is named for the tooltip", () => {
    expect(formatResetDay("2026-09-19T21:00:00Z")).toMatch(/^[A-Z][a-z]{2} \d{2}:\d{2}$/);
    expect(formatResetDay(null)).toBeNull();
  });

  /**
   * THE PAIRED READING. Both instruments were run at the same minute on 2026-09-13, and this case
   * is that measurement frozen:
   *
   *   statusline.py : `5h: 71% ->2:57 | 7d: 19%/14%x`  + "7d over budget: 19%/14% (+5%) day 1/7"
   *   usage API     : five_hour 71.0 resets 2026-09-13T20:00:00Z
   *                   seven_day 19.0 resets 2026-09-19T21:00:00Z
   *
   * If the port ever drifts from the script, this case is what says so — the whole point of the
   * card was that the two surfaces must not disagree in front of him.
   */
  it("reproduces the statusline's live reading of 2026-09-13 exactly", () => {
    const measuredNow = Date.parse("2026-09-13T17:03:00Z"); // 2:57 before the 5h reset
    const q = resolveAppQuota({
      usage: {
        available: true,
        reason: null,
        five_hour_pct: 71,
        five_hour_resets_at: "2026-09-13T20:00:00.625797+00:00",
        seven_day_pct: 19,
        seven_day_resets_at: "2026-09-19T21:00:00.625817+00:00",
        age_seconds: 0,
      },
      now: measuredNow,
    });
    // T1775 (s847): a figure the OAuth ENDPOINT supplied wears a `~` - Claude Code has not
    // reported this window in a launcher-hosted session, and the endpoint was measured to disagree.
    expect(q.fiveHour.label).toBe("~71%");
    expect(q.fiveHour.resetIn).toBe("2:57");
    expect(q.sevenDay.label).toBe("~19%");
    expect(cycleDayNumber("2026-09-19T21:00:00.625817+00:00", measuredNow)).toBe(1);
    expect(q.sevenDay.expectedPct).toBe(14);
    expect(paceVerdict(19, 14)).toBe("over");
    expect(paceGlyph(paceVerdict(19, 14))).toBe("\u2717");
  });

  it("the resolved 7-day tooltip carries the target the statusline would print", () => {
    const q = resolveAppQuota({
      usage: API,
      now: Date.parse("2026-09-16T09:00:00Z"),
    });
    expect(q.sevenDay.expectedPct).toBe(57);
    expect(q.sevenDay.title).toContain("57%");
    expect(q.sevenDay.title).toContain("within budget"); // 17% used against a 57% target
  });
});
