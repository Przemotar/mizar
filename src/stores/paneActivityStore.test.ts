import { describe, it, expect } from "vitest";
import { derivePaneState } from "./paneActivityStore";

const T = 1_000_000; // base "now"

describe("derivePaneState", () => {
  it("spawning/error/ended map straight from tab.status", () => {
    expect(derivePaneState("spawning", undefined, T)).toBe("spawning");
    expect(derivePaneState("error", undefined, T)).toBe("error");
    expect(derivePaneState("ended", undefined, T)).toBe("ended");
  });

  it("fresh session (no activity) = ready", () => {
    expect(
      derivePaneState("ready", { lastActivityTs: 0, lastEndTurnTs: 0, lastUserInputTs: 0 }, T),
    ).toBe("ready");
  });

  it("recent chunk (<500ms) = busy", () => {
    expect(
      derivePaneState("ready", { lastActivityTs: T - 100, lastEndTurnTs: T - 5000, lastUserInputTs: 0 }, T),
    ).toBe("busy");
  });

  it("turn IN PROGRESS holds busy through a tool-execution gap (>500ms idle) — s256 #13", () => {
    // last activity 2s ago, but AFTER the last end-turn → a turn is running (e.g. Bash executing).
    expect(
      derivePaneState("ready", { lastActivityTs: T - 2000, lastEndTurnTs: T - 60000, lastUserInputTs: 0 }, T),
    ).toBe("busy");
  });

  it("turn ENDED + quiet = ready (markEndTurn sets activityTs === endTurnTs)", () => {
    expect(
      derivePaneState("ready", { lastActivityTs: T - 2000, lastEndTurnTs: T - 2000, lastUserInputTs: 0 }, T),
    ).toBe("ready");
  });

  it("a hung turn past the 10min cap is NOT trapped busy", () => {
    expect(
      derivePaneState(
        "ready",
        { lastActivityTs: T - 11 * 60 * 1000, lastEndTurnTs: T - 12 * 60 * 1000, lastUserInputTs: T - 11 * 60 * 1000 },
        T,
      ),
    ).not.toBe("busy");
  });

  // --- idle branch (was uncovered): turn ended >5min ago AND the user hasn't typed in >5min ---
  const M = 60 * 1000;
  it("goes idle when the turn ended >5min ago and the user has been quiet >5min", () => {
    expect(
      derivePaneState("ready", { lastActivityTs: T - 6 * M, lastEndTurnTs: T - 6 * M, lastUserInputTs: T - 6 * M }, T),
    ).toBe("idle");
  });

  it("stays ready (not idle) when the turn ended only recently", () => {
    // ended 2min ago → inside the 5min idle grace
    expect(
      derivePaneState("ready", { lastActivityTs: T - 2 * M, lastEndTurnTs: T - 2 * M, lastUserInputTs: T - 2 * M }, T),
    ).toBe("ready");
  });

  it("stays ready (not idle) when the user is still typing, even if end-turn is old", () => {
    // ended 6min ago BUT user typed 1min ago → the idle gate is user-input-aware → ready
    expect(
      derivePaneState("ready", { lastActivityTs: T - 6 * M, lastEndTurnTs: T - 6 * M, lastUserInputTs: T - 1 * M }, T),
    ).toBe("ready");
  });
});
