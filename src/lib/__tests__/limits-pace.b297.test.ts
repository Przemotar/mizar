// B297 § 7: the 5-hour pace projection - a slope over Claude Code's own readings inside the current
// window, judged against the window's reset.
import { describe, it, expect } from "vitest";
import { fiveHourPace, paceSentence, paceTone, MIN_SPAN_MS, RED_WITHIN_MIN } from "../limits-pace";
import type { LimitsSample } from "@/stores/statuslineFeedStore";

const NOW = Date.parse("2026-10-23T10:00:00Z");
const MIN = 60_000;
const sample = (minAgo: number, five: number | null): LimitsSample => ({ atMs: NOW - minAgo * MIN, five, seven: null });
const reset = (inMin: number) => new Date(NOW + inMin * MIN).toISOString();

describe("fiveHourPace", () => {
  it("claims nothing from one reading or from readings closer than five minutes apart", () => {
    expect(fiveHourPace([sample(0, 40)], reset(120), NOW)).toBeNull();
    expect(fiveHourPace([sample(4, 40), sample(0, 44)], reset(120), NOW)).toBeNull();
    expect(MIN_SPAN_MS).toBe(5 * MIN);
  });

  it("projects 100 % before the reset from a rising line", () => {
    // 50 -> 58 -> 66 over twenty minutes: 48 %/h; 34 points left = 42.5 min
    const pace = fiveHourPace([sample(20, 50), sample(10, 58), sample(0, 66)], reset(180), NOW)!;
    expect(pace).not.toBeNull();
    expect(pace.pctPerHour).toBeCloseTo(48, 0);
    expect(pace.beforeReset).toBe(true);
    expect(pace.minutesToHit).toBeGreaterThanOrEqual(41);
    expect(pace.minutesToHit).toBeLessThanOrEqual(44);
    expect(pace.samples).toBe(3);
    expect(paceTone(pace)).toBe("yellow");
    expect(paceSentence(pace)).toMatch(/At this pace \(48 %\/h over 3 readings\) the 5-hour limit is reached at \d\d:\d\d, the window resets at \d\d:\d\d\./);
  });

  it("turns red within thirty minutes of the projected limit", () => {
    const pace = fiveHourPace([sample(20, 80), sample(10, 88), sample(0, 96)], reset(180), NOW)!;
    expect(pace.beforeReset).toBe(true);
    expect(pace.minutesToHit!).toBeLessThanOrEqual(RED_WITHIN_MIN);
    expect(paceTone(pace)).toBe("red");
  });

  it("says nothing when the line reaches 100 % only after the reset", () => {
    // 10 -> 12 over twenty minutes: 6 %/h; 88 points left = ~14.7 h, the window resets in 3 h
    const pace = fiveHourPace([sample(20, 10), sample(10, 11), sample(0, 12)], reset(180), NOW)!;
    expect(pace.beforeReset).toBe(false);
    expect(pace.minutesToHit).toBeNull();
    expect(paceTone(pace)).toBeNull();
    expect(paceSentence(pace)).toBe("");
  });

  it("a flat or falling line projects nothing", () => {
    const flat = fiveHourPace([sample(20, 40), sample(10, 40), sample(0, 40)], reset(120), NOW)!;
    expect(flat.hitsAtMs).toBeNull();
    expect(paceTone(flat)).toBeNull();
    // a reset inside the samples (a drop) restarts the fit: 90 -> 2 -> 4 fits only 2 -> 4
    const dropped = fiveHourPace([sample(30, 90), sample(20, 2), sample(0, 4)], reset(280), NOW)!;
    expect(dropped.samples).toBe(2);
    expect(dropped.pctPerHour).toBeCloseTo(6, 0);
  });

  it("ignores readings from before the current window began", () => {
    // the window began 5 h before its reset (in 60 min): readings older than 4 h are out
    const pace = fiveHourPace([sample(300, 5), sample(20, 50), sample(0, 60)], reset(60), NOW)!;
    expect(pace.samples).toBe(2);
    expect(pace.pctPerHour).toBeCloseTo(30, 0);
  });

  it("without a reset instant the last five hours stand in and the horizon is their end", () => {
    const pace = fiveHourPace([sample(20, 50), sample(0, 66)], null, NOW)!;
    expect(pace.resetsAtMs).toBeNull();
    expect(pace.beforeReset).toBe(true);
    expect(paceSentence(pace)).not.toMatch(/resets at/);
  });
});
