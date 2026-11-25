// s835 — the 5h / 7d gauges have ONE source: the launcher's own usage-API reader.
//
// WHAT THIS FILE USED TO TEST, and why it does not any more. The resolver had three sources in
// precedence order: the live pane parse (the OPERATOR'S OWN `statusLine` script's output, read out
// of the hidden terminal), then a HARNESS state file (`tools/forge-hub/state.json`), then `?`.
// Neither of the first two exists on a clean Claude Code install, so those gauges could only ever
// show a number on one machine (owner rule, s835: the launcher is a generic wrapper and may assume
// no harness). Both sources are deleted; so are their tests, rather than left as skipped ghosts.
//
// The staleness discipline they were written for is NOT lost — it moved to where the number now
// comes from: the API answer carries `available` / `reason` / `age_seconds`, the tooltip names the
// age, and an absent figure is `?` with the reason, never 0 %.

import { describe, it, expect } from "vitest";
import { resolveAppQuota, formatAge, type UsageQuotaState } from "@/lib/app-quota";

/** A real payload, measured live against the endpoint on 2026-09-13 with the Keychain token. */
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

describe("resolveAppQuota — what each state renders", () => {
  it("the API's figures render, labelled with their source and their age", () => {
    const q = resolveAppQuota({ usage: API, now: NOW });
    expect(q.fiveHour.pct).toBe(54);
    // T1775 (s847): a figure the OAuth ENDPOINT supplied wears a `~` - Claude Code has not
    // reported this window in a launcher-hosted session, and the endpoint was measured to disagree.
    expect(q.fiveHour.label).toBe("~54%");
    expect(q.fiveHour.source).toBe("usage-api");
    expect(q.fiveHour.title).toContain("OAuth usage endpoint");
    expect(q.fiveHour.title).toContain("12s ago");
    expect(q.sevenDay.pct).toBe(17);
    expect(q.sevenDay.source).toBe("usage-api");
  });

  it("NOT ANSWERED YET: `?` with the reason, never a number and never a blank", () => {
    const q = resolveAppQuota({ usage: null, now: NOW });
    expect(q.fiveHour.label).toBe("?");
    expect(q.fiveHour.pct).toBeNull();
    expect(q.fiveHour.fill).toBe(0); // nothing draws a meter behind a `?`
    expect(q.fiveHour.source).toBe("unknown");
    expect(q.fiveHour.title).toContain("has not answered yet");
  });

  it("UNAVAILABLE: the API's own reason is carried into the tooltip", () => {
    const q = resolveAppQuota({
      usage: { ...API, available: false, reason: "no credentials on this machine", five_hour_pct: null, seven_day_pct: null },
      now: NOW,
    });
    expect(q.fiveHour.label).toBe("?");
    expect(q.fiveHour.title).toContain("no credentials on this machine");
    expect(q.sevenDay.label).toBe("?");
  });

  it("a missing field renders `?` for THAT window only — the other still shows", () => {
    const q = resolveAppQuota({ usage: { ...API, seven_day_pct: null, seven_day_resets_at: null }, now: NOW });
    // T1775 (s847): a figure the OAuth ENDPOINT supplied wears a `~` - Claude Code has not
    // reported this window in a launcher-hosted session, and the endpoint was measured to disagree.
    expect(q.fiveHour.label).toBe("~54%");
    expect(q.sevenDay.label).toBe("?");
    expect(q.sevenDay.title).toContain("carried no figure");
  });

  it("0 % is a real reading and still renders as 0 %, not as unknown", () => {
    // The mirror of the rule above: unknown is never 0, and 0 is never unknown.
    const q = resolveAppQuota({ usage: { ...API, five_hour_pct: 0 }, now: NOW });
    expect(q.fiveHour.pct).toBe(0);
    // T1775 (s847): a figure the OAuth ENDPOINT supplied wears a `~` - Claude Code has not
    // reported this window in a launcher-hosted session, and the endpoint was measured to disagree.
    expect(q.fiveHour.label).toBe("~0%");
  });
});

describe("formatAge", () => {
  it("reads in the app's one compact relative-time format (B236 F26)", () => {
    expect(formatAge(30)).toBe("30s");
    expect(formatAge(600)).toBe("10m");
    expect(formatAge(3 * 3600)).toBe("3h");
    expect(formatAge(5 * 86_400)).toBe("5d");
    expect(formatAge(150 * 86_400)).toBe("150d");
  });

  it("has no opinion when it has no number", () => {
    expect(formatAge(null)).toBeNull();
    expect(formatAge(undefined)).toBeNull();
    expect(formatAge(Number.NaN)).toBeNull();
  });
});

// s837 point 11 (owner) — the top bar must carry the SAME three facts as the side panel, from this
// one resolver: the 5h reset countdown, the 7d figure with a prediction for the end of the week,
// and how much of the week may still be spent today. Unknown stays `?`; no invented percent.
describe("the three facts the bar and the panel share (s837 point 11)", () => {
  it("the 5h gauge carries its countdown to the reset", () => {
    const q = resolveAppQuota({ usage: API, now: NOW });
    expect(q.fiveHour.resetIn).toBe("1:30");
  });

  it("the 7d gauge keeps the end-of-week prediction for its TOOLTIP only (s837 point 31)", () => {
    const q = resolveAppQuota({ usage: API, now: NOW });
    // 21.5 h of the 168 h cycle elapsed, 17% used -> ~133% by the reset. Point 31 took this off
    // both surfaces — it is a prediction, and the statusline's `used%/target%` is what they draw.
    expect(q.sevenDay.projectedPct).toBe(133);
    expect(q.sevenDay.title).toContain("~133%");
    expect(q.sevenDay.budget.label).toBe("17%/14%");
    expect(q.sevenDay.budget.glyph).toBe("✗");
    expect(q.sevenDay.title).toContain("prediction");
  });

  it("today's allowance is the day's target minus what is used, with the formula in the tooltip", () => {
    const early = resolveAppQuota({ usage: { ...API, seven_day_pct: 5 }, now: NOW });
    // Day 1 of 7 -> cumulative target 14%, 5% used -> 9% left for today.
    expect(early.today.pct).toBe(9);
    expect(early.today.label).toBe("9%");
    expect(early.today.title).toContain("14%");
    expect(early.today.title).toContain("day 1 of 7");
  });

  it("already past the day's target is 0% left, not a negative number", () => {
    const q = resolveAppQuota({ usage: API, now: NOW }); // 17% used against a 14% target
    expect(q.today.pct).toBe(0);
    expect(q.today.label).toBe("0%");
  });

  it("too early in the cycle to divide: the prediction is `?`, never a percent", () => {
    const fresh = resolveAppQuota({
      usage: { ...API, seven_day_resets_at: "2026-09-20T16:00:00Z" },
      now: Date.parse("2026-09-13T18:30:00Z"),
    });
    expect(fresh.sevenDay.projectedPct).toBeNull();
    expect(fresh.sevenDay.title).toContain("Too early in the cycle");
  });

  it("no answer at all: every one of the three reads `?`", () => {
    const q = resolveAppQuota({ usage: null, now: NOW });
    expect(q.fiveHour.label).toBe("?");
    expect(q.sevenDay.budget.label).toBe("?");
    expect(q.today.label).toBe("?");
    expect(q.today.pct).toBeNull();
    expect(q.today.title).toContain("has not answered yet");
  });
});
