// R39: the post-resume height watch polled every 100 ms in every pane until the user scrolled up.
// It now pins while the content grows and stops for good after 3 s of no growth, or as soon as
// the anchor is released.
import { describe, it, expect } from "vitest";
import { heightWatchTick, HEIGHT_WATCH_STABLE_TICKS } from "@/components/claude/messages/transcript-scroll";

describe("R39 - the post-resume height watch ends", () => {
  it("pins on growth, then stops after the stable window", () => {
    const s = { lastHeight: 0, stableTicks: 0 };
    expect(heightWatchTick(s, 1200, true, false)).toBe("pin");
    expect(heightWatchTick(s, 1400, true, false)).toBe("pin");
    for (let i = 1; i < HEIGHT_WATCH_STABLE_TICKS; i++) expect(heightWatchTick(s, 1400, true, false)).toBe("wait");
    expect(heightWatchTick(s, 1400, true, false)).toBe("stop");
  });
  it("growth resets the stable count", () => {
    const s = { lastHeight: 1000, stableTicks: HEIGHT_WATCH_STABLE_TICKS - 1 };
    expect(heightWatchTick(s, 1100, true, false)).toBe("pin");
    expect(s.stableTicks).toBe(0);
  });
  it("a released anchor stops it at once; a user reading makes it wait", () => {
    expect(heightWatchTick({ lastHeight: 0, stableTicks: 0 }, 500, false, false)).toBe("stop");
    expect(heightWatchTick({ lastHeight: 0, stableTicks: 0 }, 500, true, true)).toBe("wait");
  });
});
