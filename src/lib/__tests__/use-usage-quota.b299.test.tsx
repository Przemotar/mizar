// @vitest-environment jsdom
//
// B299 (/code-review of v0.1.71..main): the shared quota poll's readings path.
// (2) the readings' first load sat inside the poll's fetch, which never runs while the gauge switch
// is off, so the pane bars had no reading until the first push; (4) a start -> stop -> start inside
// the push listener's promise kept the first listener (every reading ingested twice); (5) the
// gauges' figures came from a second walk of the same folder per tick.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, cleanup, waitFor } from "@testing-library/react";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";

const calls = { readings: 0 };
const listens: { resolve: (un: () => void) => void }[] = [];
let readingsAnswer: StatuslineReading[] = [];

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readUsageQuota: async () => null,
  readCcStatuslineReadings: async () => {
    calls.readings += 1;
    return readingsAnswer;
  },
  onStatuslineReading: () => new Promise<() => void>((resolve) => listens.push({ resolve })),
}));

import { useCcRateLimits, __resetUsageQuotaForTests } from "@/lib/use-usage-quota";
import { useStatuslineFeedStore } from "@/stores/statuslineFeedStore";
import { QUOTA_GAUGE_FLAG } from "@/lib/app-quota";

const reading = (session_uuid: string, at: string): StatuslineReading => ({
  at,
  session_uuid,
  age_seconds: 1,
  stale: false,
  model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
  context_window: { used_pct: 41, size: 1_000_000, total_input: 410_000, total_output: 1200, measured: true },
  cost_usd: 3.42,
  effort: "high",
  fast_mode: false,
  thinking: true,
  prompt_cache: { warm: true, caching_observed: true, expires_at: null, hit_ratio: 0.9 },
  session_name: null,
  exceeds_200k: true,
  // B370: a window whose reset has passed holds no current figure, so the reset is ahead of the clock
  rate_limits: { five_hour: { pct: 62, resets_at: new Date(Date.now() + 3 * 3_600_000).toISOString() }, seven_day: { pct: 30, resets_at: null } },
  cc_version: "2.1.309",
});

beforeEach(() => {
  calls.readings = 0;
  listens.length = 0;
  readingsAnswer = [reading("a", "2026-10-23T09:00:00+00:00")];
  window.localStorage.clear();
  useStatuslineFeedStore.setState({ bySession: {}, limitsHistory: [] });
  __resetUsageQuotaForTests();
});
afterEach(() => {
  cleanup();
  __resetUsageQuotaForTests();
});

describe("B299 - the quota poll's readings", () => {
  it("(2) with the gauge switch off the readings still load once at start", async () => {
    window.localStorage.setItem(QUOTA_GAUGE_FLAG, "false");
    renderHook(() => useCcRateLimits());
    await waitFor(() => expect(useStatuslineFeedStore.getState().bySession.a).toBeDefined());
    expect(calls.readings).toBe(1);
  });

  it("(5) one folder walk per tick feeds both the store and the gauges", async () => {
    const { result } = renderHook(() => useCcRateLimits());
    await waitFor(() => expect(result.current?.five_hour_pct).toBe(62));
    expect(calls.readings).toBe(1);
    expect(result.current?.session_uuid).toBe("a");
    expect(useStatuslineFeedStore.getState().bySession.a).toBeDefined();
  });

  it("(4) a restart while the first listen() is pending unlistens the first listener", async () => {
    window.localStorage.setItem(QUOTA_GAUGE_FLAG, "false");
    const first = renderHook(() => useCcRateLimits());
    first.unmount();
    renderHook(() => useCcRateLimits());
    expect(listens.length).toBe(2);
    const un1 = vi.fn();
    const un2 = vi.fn();
    listens[0].resolve(un1);
    listens[1].resolve(un2);
    await waitFor(() => expect(un1).toHaveBeenCalledTimes(1));
    expect(un2).not.toHaveBeenCalled();
  });
});
