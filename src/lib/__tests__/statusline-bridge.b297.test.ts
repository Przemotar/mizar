// B297 § 8: the pane statusline prefers its session's reading (Claude Code's own statusline JSON)
// over the transcript-derived figures; the transcript stays the fallback.
import { describe, it, expect } from "vitest";
import { buildStatusline, formatUsd, paneReadingOf, type PaneReading } from "../statusline-bridge";
import { clockLabel } from "../limits-pace";

const base = { ctxTokens: 50_000, ctxLimit: 200_000, credits: 12, msgAgeSecs: 30, model: "opus", effort: "high" };
const reading = (over: Partial<PaneReading> = {}): PaneReading => ({
  ctxPct: 41,
  ctxSize: 1_000_000,
  measured: true,
  costUsd: 3.42,
  cacheWarm: true,
  cachingObserved: true,
  cacheExpiresAt: null,
  ...over,
});

describe("buildStatusline with a reading", () => {
  it("takes the ctx share and window from Claude Code's own figure", () => {
    const sl = buildStatusline({ ...base, reading: reading() });
    expect(sl.ctxLabel).toBe("41%");
    expect(sl.ctxFromReading).toBe(true);
    expect(sl.ctxWindow).toBe(1_000_000);
    expect(sl.ctxColor).toBe("green");
  });

  it("falls back to the transcript without a reading, or when the reading measured nothing", () => {
    expect(buildStatusline(base).ctxLabel).toBe("25%");
    expect(buildStatusline(base).ctxFromReading).toBe(false);
    const after = buildStatusline({ ...base, reading: reading({ measured: false, ctxPct: 0 }) });
    expect(after.ctxLabel).toBe("25%");
    expect(after.ctxFromReading).toBe(false);
    expect(after.ctxWindow).toBe(200_000);
  });

  it("shows Claude Code's dollar estimate when it has one, the own credits otherwise", () => {
    const withCost = buildStatusline({ ...base, reading: reading() });
    expect(withCost.costLabel).toBe("$3.42");
    expect(withCost.costFromReading).toBe(true);
    const noCost = buildStatusline({ ...base, reading: reading({ costUsd: null }) });
    expect(noCost.costFromReading).toBe(false);
    expect(noCost.costLabel).toBe(noCost.creditsLabel);
    expect(formatUsd(0.0123)).toBe("$0.012");
    expect(formatUsd(1.234)).toBe("$1.23");
    expect(formatUsd(12.34)).toBe("$12.3");
  });

  it("a cold cache reported by Claude Code is a CACHE MISS whatever the clock says", () => {
    const sl = buildStatusline({ ...base, msgAgeSecs: 30, reading: reading({ cacheWarm: false }) });
    expect(sl.msgColor).toBe("cache-miss");
    expect(sl.cacheNote).toMatch(/cold/);
  });

  it("a warm cache reported by Claude Code never says cache-miss, even past the hour", () => {
    const now = Date.parse("2026-10-23T10:00:00Z");
    const sl = buildStatusline({
      ...base,
      msgAgeSecs: 2 * 3600,
      now,
      reading: reading({ cacheWarm: true, cacheExpiresAt: new Date(now + 42 * 60_000).toISOString() }),
    });
    expect(sl.msgColor).not.toBe("cache-miss");
    // B377: the clock time it holds until, as the sidebar row says it
    expect(sl.cacheNote).toBe(`Prompt cache: warm (Claude Code's own report) until ${clockLabel(now + 42 * 60_000)}, 42 min from now without a request.`);
  });

  it("B299 (1): a warm report past its expiry reads as a cache miss, not warm", () => {
    const now = Date.parse("2026-10-23T10:00:00Z");
    const sl = buildStatusline({
      ...base,
      msgAgeSecs: 30,
      now,
      reading: reading({ cacheWarm: true, cacheExpiresAt: new Date(now - 60_000).toISOString() }),
    });
    expect(sl.msgColor).toBe("cache-miss");
    expect(sl.cacheNote).toMatch(/^Prompt cache: expired/);
  });

  it("without a cache fact the one-hour clock decides, and the note is empty", () => {
    const sl = buildStatusline({ ...base, msgAgeSecs: 2 * 3600, reading: reading({ cacheWarm: null, cachingObserved: null }) });
    expect(sl.msgColor).toBe("cache-miss");
    expect(sl.cacheNote).toBe("");
    // caching never observed: `warm: false` says nothing yet
    const early = buildStatusline({ ...base, reading: reading({ cacheWarm: false, cachingObserved: false }) });
    expect(early.msgColor).toBe("green");
  });

  it("paneReadingOf maps the feed reading and passes null through", () => {
    expect(paneReadingOf(null)).toBeNull();
    const r = paneReadingOf({
      context_window: { used_pct: 8, size: 200_000, measured: true },
      cost_usd: 0.5,
      prompt_cache: { warm: true, caching_observed: true, expires_at: "2026-10-23T11:00:00+00:00" },
    })!;
    expect(r).toEqual({ ctxPct: 8, ctxSize: 200_000, measured: true, costUsd: 0.5, cacheWarm: true, cachingObserved: true, cacheExpiresAt: "2026-10-23T11:00:00+00:00" });
  });
});
