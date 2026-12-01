// @vitest-environment jsdom
//
// B225 (owner report 2026-10-18, the maintainer's pick C "with %"): with the left panel hidden, the corner shows
// the usage where the search icon was (B236 F30: one line, "5h N% · 7d N%"); before any reading it
// keeps the search button.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, screen, waitFor } from "@testing-library/react";

const usageAnswer = { current: null as unknown };
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readUsageQuota: async () => usageAnswer.current,
}));

import { CornerUsage } from "../shell/CornerUsage";
import { __resetUsageQuotaForTests } from "@/lib/use-usage-quota";

afterEach(cleanup);
beforeEach(() => {
  // B598: these cases are the usage request turned on (Settings); off is use-usage-quota.b598.test
  window.localStorage.setItem("cl-usage-api-v1", "true");
  usageAnswer.current = null;
  __resetUsageQuotaForTests();
});

describe("B225: the hidden panel's corner shows the usage", () => {
  it("keeps the search button until a reading exists", async () => {
    render(<CornerUsage fallback={<button type="button">Search</button>} />);
    expect(screen.getByText("Search")).toBeTruthy();
    expect(screen.queryByTestId("corner-usage")).toBeNull();
  });

  it("shows both windows with a % sign", async () => {
    usageAnswer.current = { available: true, reason: null, five_hour_pct: 30, five_hour_resets_at: new Date(Date.now() + 3600e3).toISOString(), seven_day_pct: 12, seven_day_resets_at: new Date(Date.now() + 5 * 86400e3).toISOString(), age_seconds: 10 };
    render(<CornerUsage fallback={<button type="button">Search</button>} />);
    await waitFor(() => expect(screen.getByTestId("corner-usage")).toBeTruthy());
    expect(screen.getByTestId("corner-usage-5h").textContent?.replace(/\s+/g, " ")).toBe("5h 30%");
    expect(screen.getByTestId("corner-usage-7d").textContent?.replace(/\s+/g, " ")).toBe("7d 12%");
    // B236 (F30): one line, the two readings joined by a middle dot
    expect(screen.getByTestId("corner-usage").textContent?.replace(/\s+/g, " ")).toBe("5h 30% · 7d 12%");
    expect(screen.queryByText("Search")).toBeNull();
  });
});
