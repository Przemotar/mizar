// T1746 item 3 (s832): "✻ Baked for 0s" printed under EVERY assistant message. A constant is a
// lying instrument (build.md rule 12) — an unknown duration is not reported at all.

import { describe, it, expect } from "vitest";
import { formatTurnDuration } from "../turn-duration";

describe("formatTurnDuration", () => {
  it("reports NOTHING when the turn's start is unknown", () => {
    // This is the defect: `Date.now() - (startedAt ?? now)` collapsed to 0 and printed "0s".
    expect(formatTurnDuration(null, 1_000_000)).toBeNull();
    expect(formatTurnDuration(undefined, 1_000_000)).toBeNull();
  });

  it("reports a real sub-minute duration in seconds", () => {
    expect(formatTurnDuration(1_000_000, 1_000_000 + 7_400)).toBe("7s");
  });

  it("reports minutes and seconds past a minute", () => {
    expect(formatTurnDuration(0, 124_000)).toBe("2m 4s");
    expect(formatTurnDuration(0, 60_000)).toBe("1m 0s");
  });

  it("still reports a genuine sub-second turn as 0s — that IS a measurement", () => {
    // Suppressing this would be the mirror of the bug.
    expect(formatTurnDuration(1_000, 1_400)).toBe("0s");
  });

  it("reports nothing for a negative span or a non-finite clock", () => {
    expect(formatTurnDuration(2_000, 1_000)).toBeNull();
    expect(formatTurnDuration(Number.NaN, 1_000)).toBeNull();
    expect(formatTurnDuration(1_000, Number.NaN)).toBeNull();
  });
});
