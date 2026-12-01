// @vitest-environment jsdom
//
// B398 Stage 2 (the maintainer's pick A): the gauge's rate row - drawn in place of the 5h row only when the
// server gives no 5-hour figure; the value, the tone, the sparkline with its usual-pace line, and
// the "Last 15 minutes" card (role, Esc). A gauge re-renders only when what it draws changes. The
// hidden sidebar's corner copy reads the compact form. A plan with a 5-hour figure keeps the 5h bar.
import { Profiler } from "react";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, screen, waitFor, fireEvent, act } from "@testing-library/react";
import { ALERT_IDLE } from "@/lib/spend-rate";
import { useSpendRateStore, type SpendSnapshot } from "@/stores/spendRateStore";
import { drawRate, formatMultiple, formatRate, sparkGeometry } from "@/lib/spend-rate-view";
import { SpendRateRow } from "../top-bar/SpendRateRow";

const usageAnswer = { current: null as unknown };
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readUsageQuota: async () => usageAnswer.current,
}));

import { AppBar } from "../top-bar/AppBar";
import { __resetUsageQuotaForTests } from "@/lib/use-usage-quota";
import { CornerUsage, cornerInset } from "../shell/CornerUsage";
import { __publishSpendViewForTests, __resetSpendRateDriverForTests, __spendRateUsersForTests } from "@/lib/use-spend-rate";

const SNAP = (over: Partial<SpendSnapshot> = {}): SpendSnapshot => ({
  ratePerH: 4.2,
  spark: Array.from({ length: 30 }, (_, i) => 3 + (i % 3)),
  usual: { usdPerHour: 3.8, basis: "hour-of-day", n: 5 },
  multiple: 1.1,
  alertMultiple: 1.1,
  tone: "muted",
  top: [
    { sessionUuid: "u-alpha", usd: 0.4, share: 0.41, name: "alpha", model: "Opus 5.5", subagents: 0 },
    { sessionUuid: "u-beta", usd: 0.3, share: 0.33, name: "beta", model: "Opus 5.5", subagents: 1 },
    { sessionUuid: "0123456789ab", usd: 0.1, share: 0.09, name: null, model: null },
  ],
  ...over,
});

afterEach(cleanup);
beforeEach(() => __resetSpendRateDriverForTests());

describe("formatting and the drawn view", () => {
  it("dollars per hour to one decimal, whole from $100/h; the multiple likewise from 10x", () => {
    expect(formatRate(4.21)).toBe("$4.2/h");
    expect(formatRate(-1)).toBe("$0.0/h");
    expect(formatRate(123.4)).toBe("$123/h");
    expect(formatMultiple(1.06)).toBe("1.1×");
    expect(formatMultiple(12.6)).toBe("13×");
  });

  it("the sparkline keeps room for twice the usual pace, so a normal hour sits mid-height", () => {
    const g = sparkGeometry([4, 4], 4);
    expect(g.usualY).toBe(9);
    expect(g.pts).toBe("0,9 100,9");
    expect(sparkGeometry([0, 0], null)).toEqual({ pts: "0,17 100,17", usualY: null });
  });

  it("what is drawn ignores moves below what can be seen", () => {
    const a = drawRate({ snap: SNAP(), known: true });
    const b = drawRate({ snap: SNAP({ ratePerH: 4.23, multiple: 1.12, spark: SNAP().spark.map((v) => v + 0.001), top: SNAP().top.map((t) => ({ ...t, usd: t.usd + 0.01, share: t.share + 0.001 })) }), known: true });
    expect(b).toEqual(a);
    expect(drawRate({ snap: SNAP({ ratePerH: 4.3 }), known: true })).not.toEqual(a);
  });

  it("the card's rows (B453): name, subagents (singular for one), model, its own $/h; a nameless session by its id", () => {
    expect(drawRate({ snap: SNAP(), known: true }).card.map((r) => [r.name, r.meta, r.usd])).toEqual([
      ["alpha", "Opus 5.5", "$1.7/h"],
      ["beta", "1 subagent · Opus 5.5", "$1.4/h"],
      ["01234567", "", "$0.4/h"],
    ]);
  });
});

describe("SpendRateRow", () => {
  it("draws the rate, the multiple and the tone; a group with the card as its description", () => {
    render(<SpendRateRow />);
    act(() => __publishSpendViewForTests({ snap: SNAP({ tone: "red", multiple: 3.4, ratePerH: 13 }), known: true }));
    const row = screen.getByTestId("meter-rate");
    expect(row.getAttribute("role")).toBe("group");
    expect(row.getAttribute("tabindex")).toBe("0");
    expect(row.getAttribute("aria-label")).toMatch(/^Spend rate \$13\.0\/h over the last 15 minutes, usual pace \$3\.8\/h, 3\.4×$/);
    expect(document.getElementById(row.getAttribute("aria-describedby") ?? "")?.getAttribute("data-testid")).toBe("rate-card");
    expect(row.getAttribute("data-tone")).toBe("red");
    expect(screen.getByTestId("rate-value").textContent).toBe("$13.0/h · 3.4×");
    expect(row.querySelector("line.usual")).not.toBeNull();
    expect(row.querySelector("polyline")?.getAttribute("points")?.split(" ")).toHaveLength(30);
    expect([...screen.getByTestId("rate-card").querySelectorAll("li")].map((li) => li.textContent)).toHaveLength(3);
  });

  it("Esc closes the card; the pointer leaving or focus moving re-arms it", () => {
    render(<SpendRateRow />);
    const row = screen.getByTestId("meter-rate");
    row.focus();
    fireEvent.keyDown(row, { key: "Escape" });
    expect(row.hasAttribute("data-dismissed")).toBe(true);
    fireEvent.blur(row);
    expect(row.hasAttribute("data-dismissed")).toBe(false);
    fireEvent.keyDown(row, { key: "Escape" });
    expect(row.hasAttribute("data-dismissed")).toBe(true);
    fireEvent.mouseLeave(row);
    expect(row.hasAttribute("data-dismissed")).toBe(false);
    fireEvent.keyDown(row, { key: "a" });
    expect(row.hasAttribute("data-dismissed")).toBe(false);
  });

  it("no usual pace yet: the rate alone, no dashed line; nothing read: no data, no line", () => {
    render(<SpendRateRow />);
    act(() => __publishSpendViewForTests({ snap: SNAP({ usual: { usdPerHour: null, basis: "none", n: 0 }, multiple: null }), known: true }));
    expect(screen.getByTestId("rate-value").textContent).toBe("$4.2/h");
    expect(screen.getByTestId("meter-rate").querySelector("line.usual")).toBeNull();
    act(() => __publishSpendViewForTests({ snap: SNAP({ ratePerH: 0, top: [] }), known: false }));
    expect(screen.getByTestId("rate-value").textContent).toBe("no data");
    expect(screen.getByTestId("meter-rate").querySelector("svg")).toBeNull();
    expect(screen.getByTestId("rate-card").textContent).toContain("No spend in the last 15 minutes");
  });

  it("re-renders only when what it draws changes (the driver evaluates up to once a second)", () => {
    let commits = 0;
    render(
      <Profiler id="row" onRender={() => void (commits += 1)}>
        <SpendRateRow />
      </Profiler>,
    );
    act(() => __publishSpendViewForTests({ snap: SNAP(), known: true }));
    const after = commits;
    for (let i = 1; i <= 10; i++) {
      act(() => __publishSpendViewForTests({ snap: SNAP({ ratePerH: 4.2 + i * 0.002, multiple: 1.1 + i * 0.001, spark: SNAP().spark.map((v) => v + i * 0.0005) }), known: true }));
    }
    expect(commits).toBe(after);
    act(() => __publishSpendViewForTests({ snap: SNAP({ ratePerH: 5.1 }), known: true }));
    expect(commits).toBe(after + 1);
  });
});

describe("AppBar and the corner: which form the gauge draws", () => {
  const API = {
    available: true,
    reason: null,
    five_hour_pct: 54,
    five_hour_resets_at: new Date(Date.now() + 3 * 3600000).toISOString(),
    seven_day_pct: 17,
    seven_day_resets_at: new Date(Date.now() + 100 * 3600000).toISOString(),
    age_seconds: 12,
  };
  const ULTRA = { ...API, five_hour_pct: null, five_hour_resets_at: null };
  beforeEach(() => {
  // B598: these cases are the usage request turned on (Settings); off is use-usage-quota.b598.test
  window.localStorage.setItem("cl-usage-api-v1", "true");
    __resetUsageQuotaForTests();
    useSpendRateStore.setState({ marks: {}, usageSeen: {}, minutes: {}, longSteps: {}, hours: [], info: {}, alert: ALERT_IDLE, lastAlert: null, saved: { atMs: 0, hourMs: 0 } });
  });

  it("a plan with a 5-hour figure keeps the 5h bar", async () => {
    usageAnswer.current = API;
    render(<AppBar onOpenSettings={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("meter-5h").textContent).toContain("54%"));
    expect(screen.queryByTestId("meter-rate")).toBeNull();
  });

  it("no 5-hour figure: the rate row instead of \"5h no data\"", async () => {
    usageAnswer.current = ULTRA;
    render(<AppBar onOpenSettings={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("meter-rate")).toBeTruthy());
    expect(screen.queryByTestId("meter-5h")).toBeNull();
    expect(screen.getByTestId("meter-7d").textContent).toContain("17%");
    expect(screen.getByTestId("rate-value").textContent).toBe("no data");
  });

  it("the hidden sidebar's corner: the rate's compact form in place of 5h, a group, Esc closes its card", async () => {
    usageAnswer.current = ULTRA;
    render(<CornerUsage fallback={<span>search</span>} />);
    await waitFor(() => expect(screen.getByTestId("corner-usage-rate")).toBeTruthy());
    expect(screen.queryByTestId("corner-usage-5h")).toBeNull();
    const rate = screen.getByTestId("corner-usage-rate");
    expect(rate.querySelector(".v")?.textContent).toBe("no data");
    expect(rate.getAttribute("role")).toBe("group");
    expect(rate.getAttribute("tabindex")).toBe("0");
    expect(rate.querySelector("[data-testid='rate-card']")?.id).toBe(rate.getAttribute("aria-describedby"));
    fireEvent.keyDown(rate, { key: "Escape" });
    expect(rate.hasAttribute("data-dismissed")).toBe(true);
    expect(screen.getByTestId("corner-usage-7d").textContent?.replace(/\s+/g, " ")).toBe("7d 17%");
  });

  it("the corner with a 5-hour figure: unchanged", async () => {
    usageAnswer.current = API;
    render(<CornerUsage fallback={<span>search</span>} />);
    await waitFor(() => expect(screen.getByTestId("corner-usage-5h")).toBeTruthy());
    expect(screen.queryByTestId("corner-usage-rate")).toBeNull();
  });

  it("the corner's inset: the cluster's right edge, pane-relative, plus the gap", () => {
    expect(cornerInset(213.4, 0)).toBe(214 - 6 + 20);
  });

  it("the sidebar and the corner share ONE driver", async () => {
    usageAnswer.current = ULTRA;
    const base = __spendRateUsersForTests();
    const a = render(<AppBar onOpenSettings={() => {}} />);
    const b = render(<CornerUsage fallback={null} />);
    await waitFor(() => expect(screen.getByTestId("corner-usage-rate")).toBeTruthy());
    // each gauge container and each drawn rate hold the one driver; none starts a second (B714: waited
    // for, not read once - under load the sidebar's rate mounts a moment after the corner's shows)
    await waitFor(() => expect(__spendRateUsersForTests()).toBe(base + 4));
    expect(screen.getByTestId("meter-rate")).toBeTruthy();
    a.unmount();
    b.unmount();
    expect(__spendRateUsersForTests()).toBe(base);
  });
});
