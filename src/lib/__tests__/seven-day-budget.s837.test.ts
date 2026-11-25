// s837 point 31 (owner, 11:25) — the 7-day figure must read EXACTLY as his statusline reads it:
// `<used>%/<daily target>%` with `✓`/`✗` and the cycle day, not the week-end prediction batch 3 put
// there ("~195% est"). Two instruments on one row disagreeing is the defect; the statusline is the
// one he reads on every message, so the launcher matches it.
//
// The cases below are the statusline's own (tools/statusline/statusline.py, the 7d daily-budget
// block): day 1 -> 14 %, day 3 -> 43 %, day 7 -> 100 %, and no usable reset instant -> `?`.

import { describe, it, expect } from "vitest";
import { sevenDayBudget } from "../app-quota";
import { dailyTarget, cycleDayNumber } from "../quota-target";

const NOW = Date.parse("2026-09-15T09:00:00Z");
/** `days` and `hours` REMAINING until the 7-day window resets. */
const resetIn = (days: number, hours = 0) =>
  new Date(NOW + ((days * 24 + hours) * 3600 + 60) * 1000).toISOString();

describe("the 7-day daily budget, in the statusline's own form", () => {
  it("targets the statusline's cumulative percentages", () => {
    expect(dailyTarget(1)).toBe(14);
    expect(dailyTarget(3)).toBe(43);
    expect(dailyTarget(7)).toBe(100);
  });

  it("day 3 of 7, 59 % used: `59%/43%` and ✗ — his screen, verbatim", () => {
    // 4 d 10 h remaining = 106 h; 168 - 106 = 62 h since the reset, so day 3 of the cycle.
    const resetsAt = resetIn(4, 10);
    expect(cycleDayNumber(resetsAt, NOW)).toBe(3);
    const b = sevenDayBudget(59, resetsAt, NOW);
    expect(b.label).toBe("59%/43%");
    expect(b.glyph).toBe("✗");
    expect(b.verdict).toBe("over");
    expect(b.dayLabel).toBe("day 3/7");
  });

  it("the same day under the target reads ✓", () => {
    const b = sevenDayBudget(30, resetIn(4, 10), NOW);
    expect(b.label).toBe("30%/43%");
    expect(b.glyph).toBe("✓");
    expect(b.verdict).toBe("ok");
  });

  it("exactly on the target is still within budget (`used <= target`)", () => {
    const b = sevenDayBudget(43, resetIn(4, 10), NOW);
    expect(b.glyph).toBe("✓");
  });

  it("no reset instant: `?`, never an invented percent", () => {
    const b = sevenDayBudget(59, null, NOW);
    expect(b.label).toBe("59%");
    expect(b.glyph).toBe("");
    expect(b.dayLabel).toBeNull();
    expect(sevenDayBudget(null, null, NOW).label).toBe("?");
  });

  it("day 1 and day 7 of the cycle", () => {
    expect(sevenDayBudget(10, resetIn(6, 12), NOW).label).toBe("10%/14%");
    expect(sevenDayBudget(90, resetIn(0, 2), NOW).label).toBe("90%/100%");
  });
});
