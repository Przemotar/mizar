// T350 Bug D fix session 122: unit tests for the statusline-bridge helpers + Bug D
// totalCtxTokens / context limit lookup logic. Pure functions, no DOM needed.

import { describe, it, expect } from "vitest";
import {
  colorForPct,
  formatCredits,
  colorForCredits,
  formatAge,
  colorForMsg,
  buildStatusline,
  getContextLimit,
  resolveContextLimit,
  priceFor,
  calcCredits,
  creditRatesFor,
} from "../statusline-bridge";

describe("colorForPct", () => {
  it("green pod 70", () => {
    expect(colorForPct(0)).toBe("green");
    expect(colorForPct(50)).toBe("green");
    expect(colorForPct(69)).toBe("green");
  });
  it("yellow 70-89", () => {
    expect(colorForPct(70)).toBe("yellow");
    expect(colorForPct(85)).toBe("yellow");
    expect(colorForPct(89)).toBe("yellow");
  });
  it("red 90+", () => {
    expect(colorForPct(90)).toBe("red");
    expect(colorForPct(99)).toBe("red");
    expect(colorForPct(150)).toBe("red");
  });
});

describe("formatCredits", () => {
  it("plain for < 1000", () => {
    expect(formatCredits(0)).toBe("0");
    expect(formatCredits(999)).toBe("999");
  });
  it("K suffix for 1k-999k", () => {
    expect(formatCredits(1000)).toBe("1.0K");
    expect(formatCredits(15500)).toBe("15.5K");
    expect(formatCredits(999_999)).toBe("1000.0K");
  });
  it("M suffix for 1M+", () => {
    expect(formatCredits(1_000_000)).toBe("1.0M");
    expect(formatCredits(2_500_000)).toBe("2.5M");
  });
});

describe("colorForCredits", () => {
  it("thresholds", () => {
    expect(colorForCredits(0)).toBe("green");
    expect(colorForCredits(499_999)).toBe("green");
    expect(colorForCredits(500_000)).toBe("yellow");
    expect(colorForCredits(1_000_000)).toBe("yellow");
    expect(colorForCredits(1_499_999)).toBe("yellow");
    expect(colorForCredits(1_500_000)).toBe("red");
  });
});

describe("formatAge", () => {
  it("seconds < 60", () => {
    expect(formatAge(0)).toBe("0s");
    expect(formatAge(45)).toBe("45s");
  });
  it("minutes 60-3599", () => {
    expect(formatAge(60)).toBe("1m");
    expect(formatAge(2700)).toBe("45m");
  });
  it("hours 3600-86399", () => {
    expect(formatAge(3600)).toBe("1h");
    expect(formatAge(7200)).toBe("2h");
  });
  it("days 86400+", () => {
    expect(formatAge(86_400)).toBe("1d");
    expect(formatAge(172_800)).toBe("2d");
  });
});

describe("colorForMsg (cache-miss boundary)", () => {
  it("green for < 45m fresh", () => {
    expect(colorForMsg(0)).toBe("green");
    expect(colorForMsg(2699)).toBe("green");
  });
  it("yellow 45-55m", () => {
    expect(colorForMsg(2700)).toBe("yellow");
    expect(colorForMsg(3299)).toBe("yellow");
  });
  it("red 55-60m urgent", () => {
    expect(colorForMsg(3300)).toBe("red");
    expect(colorForMsg(3599)).toBe("red");
  });
  it("cache-miss 1h+", () => {
    expect(colorForMsg(3600)).toBe("cache-miss");
    expect(colorForMsg(7200)).toBe("cache-miss");
  });
});

describe("getContextLimit (Bug D fix session 122 — model-aware)", () => {
  // T1769 point 1: an unknown model is UNKNOWN. The old default (200 000) is what printed
  // `ctx 18 %` over a 1 M session - a guess wearing the clothes of a measurement.
  it("an unknown model has an unknown window", () => {
    expect(getContextLimit("")).toBeNull();
    expect(getContextLimit("unknown-model")).toBeNull();
  });
  // T1810: every window below is Claude Code's own catalog value, not a hand-typed table. The
  // catalog says Opus 4.7 is natively 1M (`native_1m`), which the old table had at 200k.
  it("a 200k model reads 200k, a native-1M model reads 1M, from the catalog", () => {
    expect(getContextLimit("claude-opus-4-6")).toBe(200_000);
    expect(getContextLimit("sonnet-4-6")).toBe(200_000);
    expect(getContextLimit("opus-4-7")).toBe(1_000_000);
  });
  it("a bare alias reads the window of the model it resolves to (T1803 open item)", () => {
    expect(getContextLimit("opus")).toBe(getContextLimit("claude-opus-5-5"));
    expect(getContextLimit("opus")).toBe(1_000_000);
  });
  it("opus-4-8 = 1M (default-on)", () => {
    expect(getContextLimit("opus-4-8")).toBe(1_000_000);
    expect(getContextLimit("opus-4-8[1m]")).toBe(1_000_000);
    expect(getContextLimit("claude-opus-4-8")).toBe(1_000_000);
  });
  it("opus[1m] = 1M", () => {
    expect(getContextLimit("opus-4-7[1m]")).toBe(1_000_000);
    expect(getContextLimit("opus-4-6[1m]")).toBe(1_000_000);
  });
  it("sonnet[1m] = 1M", () => {
    expect(getContextLimit("sonnet-4-6[1m]")).toBe(1_000_000);
  });
  it("haiku follows its alias: Haiku 5.5, 1M since CC 2.1.293; Haiku 4.5 stays 200k", () => {
    expect(getContextLimit("haiku")).toBe(1_000_000);
    expect(getContextLimit("claude-haiku-4-5")).toBe(200_000);
  });
  it("the [1m] marker wins anywhere; an id the catalog does not describe stays unknown", () => {
    expect(getContextLimit("CLAUDE-OPUS-4-7[1m]-test")).toBe(1_000_000);
    // T1810: no substring guessing. A substring rule is what read `opus-5-5` as `opus-5` (T1803).
    expect(getContextLimit("Opus-4-6-prod")).toBeNull();
    expect(getContextLimit("claude-opus-4-6-20260101")).toBe(200_000);
  });
});

describe("buildStatusline (Bug D fix integration)", () => {
  it("ctx % calculation", () => {
    const sl = buildStatusline({
      ctxTokens: 50_000,
      ctxLimit: 200_000,
      credits: 0,
      msgAgeSecs: null,
      model: "opus-4-7",
      effort: "auto",
    });
    expect(sl.ctxPct).toBe(25);
    expect(sl.ctxLabel).toBe("25%");
    expect(sl.ctxColor).toBe("green");
    expect(sl.creditsLabel).toBe("0");
    // s836 point 14 / F10: one glyph for "not known" (it was an em-dash here and a `?` two
    // fields away).
    expect(sl.msgAge).toBe("?");
    expect(sl.model).toBe("opus-4-7");
  });

  it("msg age + cache-miss boundary", () => {
    const sl = buildStatusline({
      ctxTokens: 0,
      ctxLimit: 200_000,
      credits: 0,
      msgAgeSecs: 4000, // > 3600 = cache-miss
      model: "opus-4-7",
      effort: "auto",
    });
    expect(sl.msgColor).toBe("cache-miss");
    expect(sl.msgAge).toBe("1h");
  });

  it("ctxLimit zero → ctxPct zero (defensive)", () => {
    const sl = buildStatusline({
      ctxTokens: 50_000,
      ctxLimit: 0,
      credits: 0,
      msgAgeSecs: null,
      model: "opus-4-7",
      effort: "auto",
    });
    expect(sl.ctxPct).toBe(0);
  });

  it("1m model context % calculation", () => {
    const sl = buildStatusline({
      ctxTokens: 500_000,
      ctxLimit: getContextLimit("opus-4-7[1m]"),
      credits: 0,
      msgAgeSecs: null,
      model: "opus-4-7[1m]",
      effort: "xhigh",
    });
    expect(sl.ctxPct).toBe(50);
    expect(sl.ctxColor).toBe("green");
  });
});

describe("resolveContextLimit (T569 #4 — ctx 114% root cause)", () => {
  // T1810: Opus 4.6 is the 200k model here (the catalog made Opus 4.7 natively 1M).
  it("plain opus session under 200K → 200K limit", () => {
    expect(resolveContextLimit(["claude-opus-4-6"], 50_000)).toBe(200_000);
  });
  it("THE 114% BUG: 1M session, init model lacks [1m], 228K observed → auto-bump 1M", () => {
    // 228K / 200K = 114% (bug). After fix: 228K observed > 200K detected → limit 1M → 23%.
    expect(resolveContextLimit(["claude-opus-4-6"], 228_000)).toBe(1_000_000);
  });
  it("overrides model carries [1m] even when streamModel drops it → 1M upfront", () => {
    expect(resolveContextLimit(["claude-opus-4-6", "opus-4-6[1m]"], 50_000)).toBe(1_000_000);
  });
  it("no usable model strings → no window (T1769 point 1)", () => {
    expect(resolveContextLimit([null, undefined], 0)).toBeNull();
    expect(resolveContextLimit([], 0)).toBeNull();
  });
  it("Haiku 4.5 under limit stays 200K", () => {
    expect(resolveContextLimit(["claude-haiku-4-5"], 10_000)).toBe(200_000);
  });
});

describe("priceFor (T1810 - Claude Code's catalog prices, the data file for the rest)", () => {
  it("prices a described model from its catalog tier", () => {
    expect(priceFor("claude-opus-4-8")).toMatchObject({ input: 5, output: 25, source: "catalog" });
    expect(priceFor("claude-opus-4-7")).toMatchObject({ input: 5, output: 25, source: "catalog" });
    expect(priceFor("claude-sonnet-4-6")).toMatchObject({ input: 3, output: 15, source: "catalog" });
    expect(priceFor("claude-haiku-4-5")).toMatchObject({ input: 1, output: 5, source: "catalog" });
  });
  it("Opus 4.8 bills at opus rates (4.8 kept 4.7 pricing — cost-accuracy guard)", () => {
    const usage = { input_tokens: 2000, output_tokens: 1000 };
    expect(calcCredits(usage, "claude-opus-4-8")).toBe(calcCredits(usage, "claude-opus-4-7"));
  });
  it("an alias is priced as the model it resolves to", () => {
    const usage = { input_tokens: 2000, output_tokens: 1000 };
    expect(calcCredits(usage, "opus")).toBe(calcCredits(usage, "claude-opus-5-5"));
  });
  it("defaults to the opus family price on empty/unknown", () => {
    expect(priceFor("")).toMatchObject({ input: 5, output: 25, source: "family" });
    expect(priceFor("mystery")).toMatchObject({ input: 5, output: 25, source: "family" });
    expect(priceFor("claude-haiku-9")).toMatchObject({ input: 1, output: 5, source: "family" });
  });
});

describe("calcCredits (T569 #5 — cr 0 was hardcoded placeholder)", () => {
  it("opus: input=base, cache_write=base, cache_read=FREE, output=5×base", () => {
    // 1500*10/15=1000 + 1500*10/15=1000 + 10000*0=0 + 1500*50/15=5000 = 7000
    const credits = calcCredits(
      {
        input_tokens: 1500,
        cache_creation_input_tokens: 1500,
        cache_read_input_tokens: 10_000,
        output_tokens: 1500,
      },
      "claude-opus-4-7",
    );
    expect(credits).toBe(7000);
  });
  it("cache_read is FREE (0 credits)", () => {
    expect(calcCredits({ cache_read_input_tokens: 1_000_000 }, "opus")).toBe(0);
  });
  it("output ≈ 5× input cost", () => {
    const inOnly = calcCredits({ input_tokens: 1500 }, "opus");
    const outOnly = calcCredits({ output_tokens: 1500 }, "opus");
    expect(outOnly).toBeCloseTo(inOnly * 5, 6);
  });
  it("sonnet cheaper than opus for same usage", () => {
    const usage = { input_tokens: 15_000, output_tokens: 3000 };
    expect(calcCredits(usage, "sonnet")).toBeLessThan(calcCredits(usage, "opus"));
  });
  it("missing usage fields default to 0", () => {
    expect(calcCredits({}, "opus")).toBe(0);
  });
  it("cache reads are free for every model", () => {
    for (const m of ["claude-opus-5-5", "claude-sonnet-5", "claude-haiku-4-5", "mystery", ""]) {
      expect(creditRatesFor(m).cacheRead).toBe(0);
    }
  });
});
