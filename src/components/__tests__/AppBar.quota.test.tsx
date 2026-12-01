// @vitest-environment jsdom
//
// s829 (worker G) — what the app bar ACTUALLY RENDERS in each quota state.
//
// `app-quota.test.ts` pins the resolver; this pins the pixels, because the defect lived in the gap
// between them: the resolver did not exist, and the component rendered `{Math.round(pct)}%` for any
// number it was handed, from any era.
//
// s835 — the states are now the USAGE API's states, not a harness file's. The bar used to take a
// `quota` prop read from `tools/forge-hub/state.json` and to prefer a pane's parse of the
// OPERATOR'S OWN statusline script; neither exists on a clean install, so both are gone and the
// cases below are the ones a stranger's launcher can actually be in.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, screen, waitFor } from "@testing-library/react";

const usageAnswer = { current: null as unknown };

vi.mock("@tauri-apps/api/core", () => ({
  // Per-command, never a blanket answer (the s804 scar): the bar asks three different questions.
  invoke: vi.fn((cmd: string) => {
    if (cmd === "claude_account") return Promise.resolve(null);
    if (cmd === "build_freshness") return Promise.resolve(null);
    return Promise.resolve(null);
  }),
}));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readUsageQuota: async () => usageAnswer.current,
}));

import { AppBar } from "../top-bar/AppBar";
import { __resetUsageQuotaForTests } from "@/lib/use-usage-quota";

const NOOP = () => {};

/** A real payload, measured live against the endpoint on 2026-09-13. */
const API = {
  available: true,
  reason: null,
  five_hour_pct: 54,
  five_hour_resets_at: "2026-09-13T20:00:00.857549+00:00",
  seven_day_pct: 17,
  seven_day_resets_at: "2026-09-19T21:00:00.857574+00:00",
  age_seconds: 12,
};

function bar() {
  return render(<AppBar onOpenSettings={NOOP} />);
}

/** B155: the meters block (5h / 7d) — read the whole strip as one string, as the eye does. */
function quotaStrip(): string {
  return screen.getByTestId("sidebar-limits").textContent ?? "";
}

afterEach(cleanup);
beforeEach(() => {
  // B598: these cases are the usage request turned on (Settings); off is use-usage-quota.b598.test
  window.localStorage.setItem("cl-usage-api-v1", "true");
  usageAnswer.current = null;
  __resetUsageQuotaForTests();
});

describe("AppBar quota gauges — one case per state", () => {
  // B131 P3 (owner 2026-10-12): before any figure exists the two gauges stay out (a fresh install's
  // "no data" twice was noise); "no data" returns once either window has a figure (the partial case).
  it("NOT ANSWERED YET: no gauges at all - never a blank bar and never a 0 %", () => {
    bar();
    expect(screen.queryByTestId("sidebar-limits")).toBeNull();
    expect(screen.queryByText("0%")).toBeNull();
  });

  it("ANSWERED: the API's figures render", async () => {
    usageAnswer.current = API;
    bar();
    await waitFor(() => expect(quotaStrip()).toContain("54%"));
    expect(quotaStrip()).toContain("17%");
  });

  it("UNAVAILABLE (no credentials on this machine): no figure from somewhere else, no gauges", async () => {
    usageAnswer.current = {
      ...API,
      available: false,
      reason: "no credentials on this machine",
      five_hour_pct: null,
      seven_day_pct: null,
    };
    bar();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("sidebar-limits")).toBeNull();
    expect(screen.queryByText(/54%/)).toBeNull();
  });

  it("B155: a stale reading dims the meters and the tooltip says when it was read - no rate-limited badge", async () => {
    usageAnswer.current = { ...API, stale: true, age_seconds: 23 * 60, reason: "the last refresh failed (the usage endpoint answered 429)" };
    bar();
    await waitFor(() => expect(quotaStrip()).toContain("54%"));
    const box = screen.getByTestId("sidebar-limits");
    expect(box.hasAttribute("data-stale")).toBe(true);
    // B434: the 5h row opens the rate card; its old tooltip is the row's label
    expect(screen.getByTestId("meter-5h").getAttribute("aria-label")).toMatch(/Read 23m ago/);
    expect(document.body.textContent).not.toMatch(/rate-limited/);
  });

  it("a PARTIAL answer shows the window it covers and \"no data\" for the other", async () => {
    usageAnswer.current = { ...API, seven_day_pct: null, seven_day_resets_at: null };
    bar();
    await waitFor(() => expect(quotaStrip()).toContain("54%"));
    expect(quotaStrip()).toContain("no data");
  });
});
