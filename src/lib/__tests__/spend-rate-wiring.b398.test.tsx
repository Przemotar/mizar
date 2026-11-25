// @vitest-environment jsdom
//
// B398 Stage 1: the spend store is fed where the statusline readings land (use-usage-quota.ts): the
// `lc-statusline` push and the poll's list. The poll re-reads every file, so a reading the push
// already delivered comes again with the same `at`; it must add nothing.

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

import { useCcRateLimits, ingestPushedReading, refreshUsageNow, __resetUsageQuotaForTests } from "@/lib/use-usage-quota";
import { useStatuslineFeedStore } from "@/stores/statuslineFeedStore";
import { useSpendRateStore } from "@/stores/spendRateStore";
import { ALERT_IDLE, MINUTE_MS } from "@/lib/spend-rate";

const NOW = Date.now();
const reading = (session_uuid: string, atMs: number, cost: number): StatuslineReading =>
  ({
    at: new Date(atMs).toISOString(),
    session_uuid,
    age_seconds: 1,
    stale: false,
    model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
    cost_usd: cost,
    session_name: session_uuid,
    rate_limits: { five_hour: { pct: null, resets_at: null }, seven_day: { pct: null, resets_at: null } },
  }) as unknown as StatuslineReading;

const total = () =>
  Object.values(useSpendRateStore.getState().minutes).reduce(
    (a, row) => a + Object.values(row).reduce((x, y) => x + y, 0),
    0,
  );

beforeEach(() => {
  readingsAnswer = [];
  window.localStorage.clear();
  useStatuslineFeedStore.setState({ bySession: {}, limitsHistory: [] });
  useSpendRateStore.setState({ marks: {}, usageSeen: {}, minutes: {}, longSteps: {}, hours: [], info: {}, alert: ALERT_IDLE, lastAlert: null });
  __resetUsageQuotaForTests();
});
afterEach(() => {
  cleanup();
  __resetUsageQuotaForTests();
});

describe("B398: the spend store behind the statusline feed", () => {
  it("a pushed reading, then the poll's list carrying the same `at`, counts the step once", async () => {
    renderHook(() => useCcRateLimits());
    // let the start-up poll answer first (a poll in flight makes pollNow a no-op)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    act(() => ingestPushedReading(reading("alpha", NOW - 2 * MINUTE_MS, 1)));
    act(() => ingestPushedReading(reading("alpha", NOW - MINUTE_MS, 3)));
    expect(total()).toBeCloseTo(2);
    // the poll returns the same alpha file, plus a new session to show the list was ingested
    readingsAnswer = [reading("alpha", NOW - MINUTE_MS, 3), reading("beta", NOW - MINUTE_MS, 5)];
    act(() => refreshUsageNow());
    await waitFor(() => expect(useSpendRateStore.getState().marks.beta).toBeDefined());
    expect(total()).toBeCloseTo(2);
  });
});
