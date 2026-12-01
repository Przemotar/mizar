// @vitest-environment jsdom
//
// B183 (10): the 5h / 7d fills move by scaleX (never `width`) and glide only once a reading has
// changed since the first paint - the boot / reload paint never glides from 0.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

const usageAnswer = { current: null as unknown };

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readUsageQuota: async () => usageAnswer.current,
}));

import { AppBar } from "../top-bar/AppBar";
import { __resetUsageQuotaForTests, refreshUsageNow } from "@/lib/use-usage-quota";

const reading = (five: number) => ({
  available: true,
  reason: null,
  five_hour_pct: five,
  five_hour_resets_at: "2026-09-13T20:00:00.857549+00:00",
  seven_day_pct: 17,
  seven_day_resets_at: "2026-09-19T21:00:00.857574+00:00",
  age_seconds: 12,
});

const fill5h = () => screen.getByTestId("meter-5h").querySelector(".lc-sb-bar i") as HTMLElement;

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-motion");
});
beforeEach(() => {
  // B598: these cases are the usage request turned on (Settings); off is use-usage-quota.b598.test
  window.localStorage.setItem("cl-usage-api-v1", "true");
  usageAnswer.current = null;
  __resetUsageQuotaForTests();
});

describe("B183 meters glide", () => {
  it("the first paint draws the fill by scaleX with no glide; a new reading turns the glide on", async () => {
    usageAnswer.current = reading(54);
    render(<AppBar onOpenSettings={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("sidebar-limits").textContent).toContain("54%"));
    expect(fill5h().style.transform).toBe("scaleX(0.54)");
    expect(fill5h().style.width).toBe("");
    expect(screen.getByTestId("sidebar-limits").hasAttribute("data-glide")).toBe(false);

    usageAnswer.current = reading(61);
    await act(async () => refreshUsageNow());
    await waitFor(() => expect(screen.getByTestId("sidebar-limits").textContent).toContain("61%"));
    expect(fill5h().style.transform).toBe("scaleX(0.61)");
    expect(screen.getByTestId("sidebar-limits").getAttribute("data-glide")).toBe("1");
  });
});
