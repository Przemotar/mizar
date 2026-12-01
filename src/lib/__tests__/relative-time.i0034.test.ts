// I0034: one spelling of time. How long ago: compactAge (45s, 12m, 2h, 1d); how long: compactDuration
// (a countdown, a delay, a cache's age: 45s, 12m, 1h 05m, 2h). The old hand-written formatters
// (pane-signal formatAge, conversation-new formatDelay, the usage notice's, idleShort, ageLabel) read
// these now; their cases are kept here.
import { describe, expect, it } from "vitest";
import { compactAge } from "@/lib/relative-time";
import { compactDuration } from "@/lib/pane-signal";

const MIN = 60_000;
const H = 60 * MIN;

describe("I0034: one relative-age format", () => {
  it("how long ago: seconds, minutes, hours, then days; never negative", () => {
    expect([compactAge(45_000), compactAge(12 * MIN), compactAge(4 * MIN), compactAge(37 * H), compactAge(72 * H), compactAge(-5)]).toEqual([
      "45s",
      "12m",
      "4m",
      "1d",
      "3d",
      "0s",
    ]);
  });

  it("how long: minutes stay beside the hours, a whole hour reads alone, unknown is 0s", () => {
    expect([45, 720, 2700, 3900, 4500, 7200].map((s) => compactDuration(s * 1000))).toEqual(["45s", "12m", "45m", "1h 05m", "1h 15m", "2h"]);
    expect(compactDuration(42_000)).toBe("42s");
    expect(compactDuration(Number.NaN)).toBe("0s");
    expect(compactDuration(-1)).toBe("0s");
  });
});
