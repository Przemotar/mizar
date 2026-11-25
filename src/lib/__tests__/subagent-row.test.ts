import { describe, it, expect } from "vitest";
import {
  DOT_GLYPH,
  activityColumn,
  formatElapsedClock,
  formatTokensBare,
  modelFamily,
  subagentDot,
  subagentHeader,
  WRITING_WINDOW_MS,
} from "@/lib/subagent-row";

// s836 point 10 (owner chose variant A; the timer precision is his 16:07 addendum).

describe("the elapsed clock is ALWAYS to the second", () => {
  it("m:ss below an hour", () => {
    expect(formatElapsedClock(0)).toBe("0:00");
    expect(formatElapsedClock(7_000)).toBe("0:07");
    expect(formatElapsedClock(187_000)).toBe("3:07");
    expect(formatElapsedClock(754_000)).toBe("12:34");
  });

  it("h:mm:ss from an hour up", () => {
    expect(formatElapsedClock(3_727_000)).toBe("1:02:07");
    expect(formatElapsedClock(3_600_000)).toBe("1:00:00");
  });

  it("never rounds to '2m' or '1h'", () => {
    expect(formatElapsedClock(120_000)).toBe("2:00");
    expect(formatElapsedClock(3_600_000)).not.toMatch(/h$/);
  });

  it("a negative or broken duration is 0:00, never NaN on screen", () => {
    expect(formatElapsedClock(-5)).toBe("0:00");
    expect(formatElapsedClock(Number.NaN)).toBe("0:00");
  });
});

describe("the status dot replaces the three phrasings", () => {
  const now = 1_700_000_000_000;

  it("wrote within the window = working (the pulsing dot)", () => {
    expect(subagentDot({ lastActivityMs: now - 5_000, now })).toBe("working");
    expect(DOT_GLYPH.working).toBe("◌");
  });

  it("past the window = idle or stuck, steady dot", () => {
    expect(subagentDot({ lastActivityMs: now - WRITING_WINDOW_MS - 1, now })).toBe("idle");
    expect(DOT_GLYPH.idle).toBe("●");
  });

  it("a filed report outranks the write age", () => {
    expect(subagentDot({ finished: true, lastActivityMs: now, now })).toBe("finished");
    expect(subagentDot({ finished: true, failed: true, lastActivityMs: now, now })).toBe("failed");
  });

  it("nothing written yet is not a claim of work", () => {
    expect(subagentDot({ lastActivityMs: null, now })).toBe("idle");
  });
});

describe("model family, tokens, activity, header", () => {
  // s836 point G (owner, 20:51) SUPERSEDES the "family only" rule from point 10: the column now
  // carries the GENERATION too. Full table in `subagent-model-effort.s836.test.ts`.
  it("family WITH the generation, and no context marker", () => {
    expect(modelFamily("claude-opus-5[1m]")).toBe("Opus 5");
    expect(modelFamily("claude-sonnet-4-6")).toBe("Sonnet 4.6");
    expect(modelFamily("claude-haiku-4-5")).toBe("Haiku 4.5");
    expect(modelFamily(null)).toBeNull();
  });

  it("tokens are bare - no 'tok' suffix, k / M scaling", () => {
    expect(formatTokensBare(248_800)).toBe("248.8k");
    expect(formatTokensBare(41_200)).toBe("41.2k");
    expect(formatTokensBare(950)).toBe("950");
    expect(formatTokensBare(2_400_000)).toBe("2.4M");
    expect(formatTokensBare(null)).toBe("");
  });

  it("the activity column: the last tool while running, the run's size when finished", () => {
    expect(activityColumn({ finished: false, lastAction: "Bash pnpm vitest run" })).toBe(
      "Bash pnpm vitest run",
    );
    expect(activityColumn({ finished: true, toolCalls: 3 })).toBe("report · 3 tools");
    expect(activityColumn({ finished: true, toolCalls: 1 })).toBe("report · 1 tool");
    expect(activityColumn({ finished: true, toolCalls: 0 })).toBe("report");
    expect(activityColumn({ finished: false })).toBeNull();
  });

  it("the header counts instead of naming its plumbing", () => {
    expect(subagentHeader(1, 2)).toBe("SUBAGENTS · 1 running · 2 finished");
    expect(subagentHeader(3, 0)).toBe("SUBAGENTS · 3 running");
  });
});
