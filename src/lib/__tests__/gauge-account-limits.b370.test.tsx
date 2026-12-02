// @vitest-environment jsdom
//
// B370 (owner report 2026-10-25): the 5h / 7d gauge flipped between two values and back. Every
// open session rewrites its statusline file on its own redraws with the figures from ITS last API
// response, and the gauge followed whichever file was written last. Measured 2026-10-26: six
// sessions wrote within 21 s carrying 7d 45, 45, 45, 44, 33 and 31 % (5h 9, 9, 9, 7 and none).
// Within one window usage only grows, so the gauge now shows the highest figure of the latest
// window, whatever order the files land in.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, cleanup, act, waitFor } from "@testing-library/react";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";

let readingsAnswer: StatuslineReading[] = [];

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readUsageQuota: async () => null,
  readCcStatuslineReadings: async () => readingsAnswer,
  onStatuslineReading: () => new Promise<() => void>(() => {}),
}));

import {
  useCcRateLimits,
  ingestPushedReading,
  refreshUsageNow,
  __resetUsageQuotaForTests,
} from "@/lib/use-usage-quota";
import { accountLimits, useStatuslineFeedStore } from "@/stores/statuslineFeedStore";
import { resolveAppQuota } from "@/lib/app-quota";

const H = 3_600_000;
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
// The current windows' resets, as Claude Code sends them (whole seconds, the same in every session).
const FIVE_RESET = iso(Math.floor((NOW + 3 * H) / 1000) * 1000);
const SEVEN_RESET = iso(Math.floor((NOW + 100 * H) / 1000) * 1000);

const reading = (
  session_uuid: string,
  atMs: number,
  five: number | null,
  seven: number | null,
  over: Partial<StatuslineReading> = {},
): StatuslineReading => ({
  at: iso(atMs),
  session_uuid,
  age_seconds: 1,
  stale: false,
  model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
  context_window: { used_pct: 41, size: 1_000_000, total_input: 410_000, total_output: 1200, measured: true },
  cost_usd: 1,
  effort: "high",
  fast_mode: false,
  thinking: true,
  prompt_cache: { warm: true, caching_observed: true, expires_at: null, hit_ratio: 0.9 },
  session_name: null,
  exceeds_200k: false,
  rate_limits: {
    five_hour: { pct: five, resets_at: five == null ? null : FIVE_RESET },
    seven_day: { pct: seven, resets_at: seven == null ? null : SEVEN_RESET },
  },
  cc_version: "2.1.310",
  ...over,
});

beforeEach(() => {
  readingsAnswer = [];
  window.localStorage.clear();
  useStatuslineFeedStore.setState({ bySession: {}, limitsHistory: [] });
  __resetUsageQuotaForTests();
});
afterEach(() => {
  cleanup();
  __resetUsageQuotaForTests();
});

describe("B370 - the gauge does not follow whichever session wrote last", () => {
  it("files landing in turn from sessions with older figures do not flip the gauge", () => {
    const { result } = renderHook(() => useCcRateLimits());
    // The measured order: the live session, then idle ones redrawing with their own older figures.
    const pushes = [
      reading("alpha", NOW - 21_000, null, 33),
      reading("beta", NOW - 8_000, 9, 45),
      reading("gamma", NOW - 5_000, null, 31),
      reading("alpha", NOW - 4_000, null, 33),
      reading("delta", NOW - 1_000, 7, 44),
    ];
    const shown: string[] = [];
    for (const r of pushes) {
      act(() => ingestPushedReading(r));
      const q = resolveAppQuota({ rateLimits: result.current, now: NOW });
      shown.push(`${q.fiveHour.label} ${q.sevenDay.label}`);
    }
    // Before B370 this read "9% 45%", "? 31%", "? 33%", "7% 44%".
    expect(shown.slice(1)).toEqual(["9% 45%", "9% 45%", "9% 45%", "9% 45%"]);
    expect(result.current?.five_hour_pct).toBe(9);
    expect(result.current?.seven_day_pct).toBe(45);
  });

  it("a window whose reset has passed gives way to the current one, whatever its figure", () => {
    const by = {
      alpha: reading("alpha", NOW - 60_000, 80, 45, {
        rate_limits: {
          five_hour: { pct: 80, resets_at: iso(NOW - 60_000) }, // ended a minute ago: skipped
          seven_day: { pct: 45, resets_at: SEVEN_RESET },
        },
      }),
      beta: reading("beta", NOW - 120_000, 4, 40),
    };
    const rl = accountLimits(by, NOW)!;
    expect(rl.five_hour_pct).toBe(4);
    expect(rl.five_hour_resets_at).toBe(FIVE_RESET);
    expect(rl.seven_day_pct).toBe(45);
    // the freshness is the older contributor's
    expect(rl.session_uuid).toBe("beta");
    const ended = {
      alpha: reading("alpha", NOW - 1000, 90, null, {
        rate_limits: { five_hour: { pct: 90, resets_at: iso(NOW - 1000) }, seven_day: { pct: null, resets_at: null } },
      }),
    };
    expect(accountLimits(ended, NOW)).toBeNull();
  });

  it("B768: of two open windows (two accounts) the newest figure wins, not the later reset", () => {
    const by = {
      alpha: reading("alpha", NOW - 1000, 90, null, {
        rate_limits: { five_hour: { pct: 90, resets_at: iso(NOW + 1 * H) }, seven_day: { pct: null, resets_at: null } },
      }),
      beta: reading("beta", NOW - 5000, 3, null),
    };
    const rl = accountLimits(by, NOW)!;
    expect(rl.five_hour_pct).toBe(90);
    expect(rl.five_hour_resets_at).toBe(iso(NOW + 1 * H));
  });

  it("the same figure in the same window keeps the newest write's freshness", () => {
    const by = {
      alpha: reading("alpha", NOW - 400_000, 9, 45, { stale: true, age_seconds: 400 }),
      beta: reading("beta", NOW - 2000, 9, 45, { age_seconds: 2 }),
    };
    const rl = accountLimits(by, NOW)!;
    expect(rl.session_uuid).toBe("beta");
    expect(rl.stale).toBe(false);
    expect(accountLimits({}, NOW)).toBeNull();
  });

  it("a closed session's figure beside a live one is never shown as live (s847: below the endpoint)", () => {
    const by = {
      alpha: reading("alpha", NOW - 400_000, 19, 40, { stale: true, age_seconds: 400 }),
      beta: reading("beta", NOW - 2000, 12, 45, { age_seconds: 2 }),
    };
    // mizar-7d-stale: the live session's figures win over the closed one's, even a higher one
    const both = accountLimits(by, NOW)!;
    expect(both.five_hour_pct).toBe(12);
    expect(both.seven_day_pct).toBe(45);
    expect(both.stale).toBe(false);
    // the closed session alone: its figures, stale
    const rl = accountLimits({ alpha: by.alpha }, NOW)!;
    expect(rl.five_hour_pct).toBe(19);
    expect(rl.stale).toBe(true);
    expect(rl.age_seconds).toBe(400);
    const api = {
      available: true,
      reason: null,
      five_hour_pct: 20,
      five_hour_resets_at: FIVE_RESET,
      seven_day_pct: 45,
      seven_day_resets_at: SEVEN_RESET,
      age_seconds: 30,
    };
    const q = resolveAppQuota({ usage: api, rateLimits: rl, now: NOW });
    expect(q.fiveHour.source).toBe("usage-api");
    expect(q.fiveHour.label).toBe("~20%");
    // without the endpoint the closed session's figure is still shown, marked
    const alone = resolveAppQuota({ usage: null, rateLimits: rl, now: NOW });
    expect(alone.fiveHour.source).toBe("cc-rate-limits-stale");
    expect(alone.fiveHour.label).toBe("~19%");
  });

  // mizar-7d-stale (his report 27.11): a closed session's day-old 98 % beat a live Claude Code's 37 %
  // in the same 7-day window ("usage only grows" does not survive a reset granted inside it).
  it("a live reading beats a closed session's higher one in the same window", () => {
    const by = {
      old: reading("old", NOW - 24 * H, 60, 98, { stale: true, age_seconds: 86_400 }),
      live: reading("live", NOW - 2000, 10, 37, { age_seconds: 2 }),
    };
    const rl = accountLimits(by, NOW)!;
    expect(rl.seven_day_pct).toBe(37);
    expect(rl.five_hour_pct).toBe(10);
    expect(rl.stale).toBe(false);
    const q = resolveAppQuota({ usage: null, rateLimits: rl, now: NOW });
    expect(q.sevenDay.label).toBe("37%");
    // the closed session alone, a day old: not the figure
    const alone = resolveAppQuota({ usage: null, rateLimits: accountLimits({ old: by.old }, NOW), now: NOW });
    expect(alone.sevenDay.label).toBe("?");
    expect(alone.sevenDay.title).toContain("98%");
  });

  it("a figure without a reset counts only while its reading is live", () => {
    const noReset = (session: string, atMs: number, five: number, over: Partial<StatuslineReading>) =>
      reading(session, atMs, five, null, {
        rate_limits: { five_hour: { pct: five, resets_at: null }, seven_day: { pct: null, resets_at: null } },
        ...over,
      });
    const old = noReset("alpha", NOW - 3 * 24 * H, 80, { stale: true, age_seconds: 3 * 24 * 3600 });
    expect(accountLimits({ alpha: old }, NOW)).toBeNull();
    const live = noReset("beta", NOW - 2000, 10, {});
    expect(accountLimits({ alpha: old, beta: live }, NOW)!.five_hour_pct).toBe(10);
  });

  it("the poll publishes null once every window has ended (no guard keeps the old figure)", async () => {
    readingsAnswer = [reading("alpha", NOW - 1000, 9, 45)];
    const { result } = renderHook(() => useCcRateLimits());
    await waitFor(() => expect(result.current?.five_hour_pct).toBe(9));
    await act(async () => {});
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.parse(SEVEN_RESET) + 1000);
      act(() => refreshUsageNow());
      await waitFor(() => expect(result.current).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });
});
