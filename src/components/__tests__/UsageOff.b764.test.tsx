// @vitest-environment jsdom
// B764 + D0078 (2.12): usage comes only from Claude Code's status line - no request with Claude Code's
// sign-in token. With no status-line figure yet, the sidebar's gauges stay, with '?' and a reason that
// says where the figure comes from; they used to vanish (s829's 'no gauges before a reading').
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const usageAnswer = { current: null as unknown };
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readUsageQuota: async () => usageAnswer.current,
}));

import { AppBar } from "../top-bar/AppBar";
import { __resetUsageQuotaForTests } from "@/lib/use-usage-quota";
import { REMOVED_PREF_KEYS } from "@/lib/removed-prefs";

describe("B764: the gauges with no status-line figure yet", () => {
  beforeEach(() => __resetUsageQuotaForTests());
  afterEach(cleanup);
  it("stay, with '?' and where the figure comes from", async () => {
    usageAnswer.current = { available: false, off: true, reason: "status line only", five_hour_pct: null, five_hour_resets_at: null, seven_day_pct: null, seven_day_resets_at: null, age_seconds: null };
    render(<AppBar onOpenSettings={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("sidebar-limits")).toBeTruthy());
    const title = screen.getByTestId("meter-7d").getAttribute("title") ?? "";
    expect(title).toMatch(/status line/);
    expect(title).not.toMatch(/Usage figures from Anthropic|sign-in token/);
  });
  it("the old switch's key is cleared", () => {
    expect(REMOVED_PREF_KEYS).toContain("cl-usage-api-v1");
  });
});
