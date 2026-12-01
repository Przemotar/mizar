// @vitest-environment jsdom
//
// B598 / MZ-4 (stranger test 2026-11-27): the usage request sends Claude Code's stored sign-in token
// to api.anthropic.com, so it runs only after the user turned it on in Settings. Off (the default),
// the token is never read and the gauge says why it has no figure; Claude Code's own status-line
// figures still arrive. I0037: the switch goes to Rust as optIn, and Rust's answer says off.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, cleanup, waitFor, act } from "@testing-library/react";

const calls = { api: 0, readings: 0 };

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  // as Rust's read_usage_quota: without the opt-in it answers off and reads no token
  readUsageQuota: async (optIn: boolean) => {
    if (!optIn) return { available: false, off: true, reason: "the usage request is off", five_hour_pct: null, five_hour_resets_at: null, seven_day_pct: null, seven_day_resets_at: null, age_seconds: null };
    calls.api += 1;
    return {
      available: true,
      reason: null,
      five_hour_pct: 40,
      five_hour_resets_at: null,
      seven_day_pct: 20,
      seven_day_resets_at: null,
      age_seconds: 0,
    };
  },
  readCcStatuslineReadings: async () => {
    calls.readings += 1;
    return [];
  },
  onStatuslineReading: () => new Promise<() => void>(() => {}),
}));

import { useUsageQuota, __resetUsageQuotaForTests } from "@/lib/use-usage-quota";
import { USAGE_API_FLAG, resolveAppQuota } from "@/lib/app-quota";

beforeEach(() => {
  calls.api = 0;
  calls.readings = 0;
  window.localStorage.clear();
  __resetUsageQuotaForTests();
});
afterEach(() => {
  cleanup();
  __resetUsageQuotaForTests();
});

describe("B598: the usage request is the user's opt-in", () => {
  it("off by default: the token-reading request is never made, the gauge says why", async () => {
    const { result } = renderHook(() => useUsageQuota());
    await waitFor(() => expect(result.current?.off).toBe(true));
    expect(calls.api).toBe(0);
    expect(calls.readings).toBeGreaterThan(0); // Claude Code's own figures are still read
    const gauge = resolveAppQuota({ usage: result.current, rateLimits: null });
    expect(gauge.fiveHour.label).toBe("?");
    expect(gauge.fiveHour.title).toMatch(/usage request to Anthropic is off/);
  });

  it("turned on in Settings: the next poll asks, at once", async () => {
    const { result } = renderHook(() => useUsageQuota());
    await waitFor(() => expect(result.current?.off).toBe(true));
    act(() => {
      window.localStorage.setItem(USAGE_API_FLAG, "true");
      window.dispatchEvent(new CustomEvent("lc-pref-changed", { detail: { key: "usage-api", value: true } }));
    });
    await waitFor(() => expect(result.current?.five_hour_pct).toBe(40));
    expect(calls.api).toBe(1);
  });
});
