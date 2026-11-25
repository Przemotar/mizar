// s702 (#30): this file used to sit at src/lib/statusline-bridge.test.ts, shadowing its namesake in
// __tests__/. Merging 28 assertions by hand into a 63-assertion file is how a "merge" quietly
// changes what is asserted — and these are the MONEY ones (credit-cost math, context limits,
// threshold buckets), pinned 1:1 against the Python statusline. The pair is resolved by naming this
// file for what it covers, keeping every assertion exactly as written.
//
// Test-net for the statusline bridge — the pane/app-bar ctx/credits/age/quota fields that
// MUST stay 1:1 with tools/statusline/statusline.py (cross-tool consistency was the whole point
// of T302a). These pin the shared colour thresholds, the credit-cost math (CREDIT_RATES verified
// equal to the Python SoT: opus 10/15·cacheRead 0·output 50/15, etc.), and the resolveContextLimit
// "ctx 114%" fix (T569 #4) — a drift in any of these silently mis-reports budget/context to a
// credit-sensitive operator. All pure, no DOM/Tauri.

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
} from "@/lib/statusline-bridge";

describe("colorForPct (shared ctx/quota bucket, statusline.py parity)", () => {
  it("buckets at the exact 70/90 boundaries", () => {
    expect(colorForPct(69.9)).toBe("green");
    expect(colorForPct(70)).toBe("yellow");
    expect(colorForPct(89.9)).toBe("yellow");
    expect(colorForPct(90)).toBe("red");
  });
});

describe("formatCredits (compact K/M suffix)", () => {
  it("prints raw under 1000, K under 1M, M above", () => {
    expect(formatCredits(0)).toBe("0");
    expect(formatCredits(999)).toBe("999");
    expect(formatCredits(1000)).toBe("1.0K");
    expect(formatCredits(12_500)).toBe("12.5K");
    expect(formatCredits(999_999)).toBe("1000.0K"); // just under 1M
    expect(formatCredits(1_000_000)).toBe("1.0M");
    expect(formatCredits(2_400_000)).toBe("2.4M");
  });
});

describe("colorForCredits (500K / 1.5M session-length thresholds)", () => {
  it("matches statusline.py sess_segment buckets", () => {
    expect(colorForCredits(499_999)).toBe("green");
    expect(colorForCredits(500_000)).toBe("yellow");
    expect(colorForCredits(1_499_999)).toBe("yellow");
    expect(colorForCredits(1_500_000)).toBe("red");
  });
});

describe("formatAge (compact s/m/h/d)", () => {
  it("floors into the right bucket at each boundary", () => {
    expect(formatAge(0)).toBe("0s");
    expect(formatAge(59)).toBe("59s");
    expect(formatAge(60)).toBe("1m");
    expect(formatAge(3599)).toBe("59m");
    expect(formatAge(3600)).toBe("1h");
    expect(formatAge(86_399)).toBe("23h");
    expect(formatAge(86_400)).toBe("1d");
  });
});

describe("colorForMsg (1h prompt-cache TTL awareness)", () => {
  it("greens under 45m, ramps to red, then confirms cache-miss at 1h", () => {
    expect(colorForMsg(0)).toBe("green");
    expect(colorForMsg(2699)).toBe("green"); // <45m
    expect(colorForMsg(2700)).toBe("yellow"); // 45m
    expect(colorForMsg(3299)).toBe("yellow");
    expect(colorForMsg(3300)).toBe("red"); // 55m
    expect(colorForMsg(3599)).toBe("red");
    expect(colorForMsg(3600)).toBe("cache-miss"); // 1h+
    expect(colorForMsg(99_999)).toBe("cache-miss");
  });
});

describe("buildStatusline (assembly + guards)", () => {
  it("computes ctx% and guards a zero limit (no div-by-zero → 0%)", () => {
    expect(buildStatusline(base({ ctxTokens: 100_000, ctxLimit: 200_000 })).ctxPct).toBe(50);
    expect(buildStatusline(base({ ctxTokens: 5, ctxLimit: 0 })).ctxPct).toBe(0);
  });

  // s790 — these three previously asserted "green" for every unmeasurable value, which pinned the
  // defect instead of catching it. "No data is not danger" is true; "therefore no data is healthy"
  // is the error. An unmeasurable value gets its OWN bucket, because the operator scans the colour
  // channel and a green 0% is indistinguishable from a genuinely empty context window.
  it("marks an UNRESOLVED context limit as unknown, not as a healthy 0%", () => {
    const s = buildStatusline(base({ ctxTokens: 5, ctxLimit: 0 }));
    expect(s.ctxPct).toBe(0);
    expect(s.ctxColor).toBe("unknown");
    expect(s.ctxColor).not.toBe("green");
  });
  // s836 point 14 / F10: ONE spelling of "not known" across the bar - the em-dash, the tilde and
  // the bare zero used to sit side by side in a 200 px strip.
  it("renders a null message age as the unknown GLYPH, coloured unknown, never green", () => {
    const s = buildStatusline(base({ msgAgeSecs: null }));
    expect(s.msgAge).toBe("?");
    expect(s.msgColor).toBe("unknown");
  });

  it("an unmeasurable context prints the same glyph, and a real zero prints as 0%", () => {
    expect(buildStatusline(base({ ctxLimit: 0 })).ctxLabel).toBe("?");
    expect(buildStatusline(base({ ctxTokens: 0, ctxLimit: 200_000 })).ctxLabel).toBe("0%");
  });
  // s835: the 5h / 7d fields left this bar — they came from the operator's own statusline text
  // and now live in the app bar, from the usage API. The "unknown is never green" rule they were
  // written for still holds for what remains, which is what these two cases assert.
  it("leaves an unmeasurable context unknown, never green", () => {
    const s = buildStatusline(base({ ctxTokens: 0, ctxLimit: 0 }));
    expect(s.ctxColor).toBe("unknown");
  });
  it("a MEASURED value still gets a real severity colour", () => {
    const s = buildStatusline(base({ ctxTokens: 10_000, ctxLimit: 200_000 }));
    expect(s.ctxColor).toBe("green");
    expect(buildStatusline(base({ ctxTokens: 190_000, ctxLimit: 200_000 })).ctxColor).toBe("red");
  });
});

describe("getContextLimit / resolveContextLimit (the 'ctx 114%' fix, T569 #4)", () => {
  it("maps the 1M-context models and their bare aliases to 1M", () => {
    expect(getContextLimit("claude-opus-4-8[1m]")).toBe(1_000_000);
    expect(getContextLimit("opus-4-8")).toBe(1_000_000); // 4.8 ships 1M default-on
    expect(getContextLimit("fable-5")).toBe(1_000_000);
  });
  // T1769 point 1: a model the table has never heard of used to be ANSWERED with 200 000, which
  // is how `ctx 18 %` was printed over a session whose own /context read 4 %. Unknown is now
  // unknown, and the bar prints the tokens instead of a percentage of a guess.
  it("keeps older/smaller models at 200K and reports the unknown as unknown", () => {
    // T1810: windows are Claude Code's catalog values; it lists Opus 4.7 as natively 1M, so the
    // 200K example is Opus 4.6.
    expect(getContextLimit("opus-4-6")).toBe(200_000); // no [1m]
    expect(getContextLimit("opus-4-7")).toBe(1_000_000);
    expect(getContextLimit("sonnet-4-6")).toBe(200_000);
    expect(getContextLimit("")).toBeNull();
    expect(getContextLimit("some-future-model")).toBeNull();
  });
  it("longest-key match wins ([1m] variant beats the bare alias)", () => {
    expect(getContextLimit("opus-4-7[1m]")).toBe(1_000_000);
  });
  it("takes the MAX limit across candidate model strings (init drops [1m])", () => {
    // init event says bare "opus-4-6" (200K) but the tab override carries [1m] -> 1M wins
    expect(resolveContextLimit(["opus-4-6", "opus-4-6[1m]"])).toBe(1_000_000);
    expect(resolveContextLimit([null, undefined, "sonnet-4-6"])).toBe(200_000);
    expect(resolveContextLimit([null, undefined, "some-future-model"])).toBeNull();
  });
  it("auto-bumps to 1M when observed tokens already exceed the detected limit", () => {
    // the actual '114%' repro: 228K observed against a mis-detected 200K limit
    expect(resolveContextLimit(["opus-4-6"], 228_000)).toBe(1_000_000);
    expect(resolveContextLimit(["opus-4-6"], 150_000)).toBe(200_000);
  });
});

describe("priceFor / calcCredits (billing math, statusline.py CREDIT_RATES parity)", () => {
  it("maps a model string to its price (catalog first, then family, default opus)", () => {
    expect(priceFor("claude-haiku-4")).toMatchObject({ input: 1, output: 5 });
    expect(priceFor("claude-sonnet-4-6")).toMatchObject({ input: 3, output: 15 });
    expect(priceFor("claude-opus-4-8")).toMatchObject({ input: 5, output: 25 });
    expect(priceFor("")).toMatchObject({ input: 5, output: 25 });
  });
  it("computes credit cost with cache_read FREE and output at 5x input (opus rates)", () => {
    // opus: input 10/15, cacheWrite 10/15, cacheRead 0, output 50/15
    const c = calcCredits(
      { input_tokens: 15, cache_creation_input_tokens: 15, cache_read_input_tokens: 999, output_tokens: 15 },
      "opus-4-8",
    );
    // 15*(10/15) + 15*(10/15) + 999*0 + 15*(50/15) = 10 + 10 + 0 + 50 = 70
    expect(c).toBeCloseTo(70, 6);
  });
  it("treats missing usage fields as zero", () => {
    expect(calcCredits({}, "opus")).toBe(0);
    expect(calcCredits({ output_tokens: 15 }, "opus-4-8")).toBeCloseTo(50, 6);
  });
});

// Minimal buildStatusline input with sane defaults; override per-test.
function base(over: Partial<Parameters<typeof buildStatusline>[0]> = {}): Parameters<typeof buildStatusline>[0] {
  return {
    ctxTokens: 0, ctxLimit: 200_000, credits: 0, msgAgeSecs: 10,
    model: "opus-4-8", effort: "high", ...over,
  };
}
