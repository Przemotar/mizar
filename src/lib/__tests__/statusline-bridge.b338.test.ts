// B338: with no status-line reading at all (a `disableAllHooks: true` settings file turns Claude
// Code's statusLine off too), the pane says so in the ctx tooltip instead of going quietly stale.
import { describe, it, expect } from "vitest";
import { buildStatusline, formatUsd } from "../statusline-bridge";

const base = { ctxTokens: 50_000, ctxLimit: 200_000, credits: 12, msgAgeSecs: 30, model: "opus", effort: "high" };

describe("B338 - a session without a status-line reading", () => {
  it("is marked as having no reading", () => {
    expect(buildStatusline(base).hasReading).toBe(false);
    expect(buildStatusline({ ...base, reading: null }).hasReading).toBe(false);
  });

  it("is marked as having one as soon as any reading arrives, even one that measured nothing", () => {
    const sl = buildStatusline({
      ...base,
      reading: { ctxPct: null, ctxSize: null, measured: false, costUsd: null, cacheWarm: null, cachingObserved: null, cacheExpiresAt: null },
    });
    expect(sl.hasReading).toBe(true);
  });

  it("prints a sub-cent cost to the tenth of a cent, not rounded up to a cent", () => {
    expect(formatUsd(0.006)).toBe("$0.006");
  });
});
