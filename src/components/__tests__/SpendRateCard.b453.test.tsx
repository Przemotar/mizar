// @vitest-environment jsdom
//
// B453 + B434 (the maintainer's pick A): the card draws one row per agent, the reference line only when Settings
// has a weekly figure (and follows a change without a reload), the forecast sentence; on a plan with
// a 5-hour limit the 5h row opens the same card while hovered or focused.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, screen, fireEvent, act } from "@testing-library/react";
import type { SpendSnapshot } from "@/stores/spendRateStore";
import { drawRate } from "@/lib/spend-rate-view";
import { SPEND_REFERENCE_KEY, writeReference } from "@/lib/spend-reference";
import { __publishSpendViewForTests, __resetSpendRateDriverForTests } from "@/lib/use-spend-rate";
import type { AppQuota } from "@/lib/app-quota";
import { clockOf } from "@/lib/session-changes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));

import { FiveHourRow, SpendRateCard, type CardQuota } from "../top-bar/SpendRateRow";
import { SpendReferenceRowForTests } from "../settings/sections";

const SNAP: SpendSnapshot = {
  ratePerH: 85,
  spark: new Array(30).fill(85),
  usual: { usdPerHour: 29, basis: "hour-of-day", n: 5 },
  multiple: 2.9,
  alertMultiple: 2.9,
  tone: "amber",
  top: [
    { sessionUuid: "s1", usd: 6, share: 0.7, name: "t", model: "Opus 5.5", subagents: 6, agentId: "beta", agentName: "beta" },
    { sessionUuid: "s2", usd: 2, share: 0.3, name: "delta", project: "delta", model: "Opus 5.5", outside: true },
  ],
};
const WEEK: CardQuota = { mode: "week", seven: { pct: 38, resetsAt: new Date(Date.now() + 4.1 * 86400000).toISOString(), projectedPct: 71 }, pace: null };

afterEach(cleanup);
beforeEach(() => {
  window.localStorage.removeItem(SPEND_REFERENCE_KEY);
  __resetSpendRateDriverForTests();
});

describe("SpendRateCard", () => {
  it("no reference: the rows and the gauge's own week projection, no reference line", () => {
    render(<SpendRateCard d={drawRate({ snap: SNAP, known: true })} quota={WEEK} id="c" className="lc-sb-rate-card" />);
    expect(screen.getByTestId("rate-card-total").textContent).toBe("$85.0/h");
    expect(screen.getAllByTestId("rate-card-row").map((r) => r.textContent)).toEqual(["beta · 6 subagents · \"t\" · Opus 5.5$59.5/h", "delta · outside · Opus 5.5$25.5/h"]);
    expect(screen.queryByTestId("rate-card-reference")).toBeNull();
    expect(screen.getByTestId("rate-card-forecast").textContent).toBe("At this pace the week ends at ~71%.");
  });

  it("with his reference: the line on its scale and the week in hours of work; follows Settings live", () => {
    render(<SpendRateCard d={drawRate({ snap: SNAP, known: true })} quota={WEEK} id="c" className="lc-sb-rate-card" />);
    act(() => writeReference({ weeklyUsd: 2000, days: 7, hoursPerDay: 8 }));
    const line = screen.getByTestId("rate-card-reference");
    expect(line.textContent).toBe("vs your $36/h2.4× · $49/h above");
    expect(line.querySelector(".r")?.getAttribute("data-tone")).toBe("amber");
    const fc = screen.getByTestId("rate-card-forecast");
    expect(fc.textContent).toBe("At this pace the 7d limit comes after ~15 h of work (~2 working days).");
    expect(fc.getAttribute("data-tone")).toBe("amber");
    act(() => writeReference(null));
    expect(screen.queryByTestId("rate-card-reference")).toBeNull();
  });

  it("the reference line's tone is its own multiple's: 3x the usual pace but half his $36/h stays quiet", () => {
    window.localStorage.setItem(SPEND_REFERENCE_KEY, JSON.stringify({ weeklyUsd: 2000, days: 7, hoursPerDay: 8 }));
    const snap = { ...SNAP, ratePerH: 18, multiple: 3.1, tone: "red" as const };
    render(<SpendRateCard d={drawRate({ snap, known: true })} quota={WEEK} id="c" className="lc-sb-rate-card" />);
    const line = screen.getByTestId("rate-card-reference");
    expect(line.textContent).toBe("vs your $36/h0.5× · $18/h below");
    expect(line.querySelector(".r")?.hasAttribute("data-tone")).toBe(false);
    expect(document.querySelector(".scale")?.hasAttribute("data-tone")).toBe(false);
  });
});

describe("FiveHourRow (a plan with a 5-hour limit)", () => {
  const five: AppQuota["fiveHour"] = { pct: 61, label: "61%", tone: "yellow", fill: 61, source: "cc-rate-limits", title: "t", resetIn: "2:35", projection: "100% at 14:40" };
  const hits = Date.now() + 75 * 60000;
  const reset = Date.now() + 155 * 60000;
  const quota: CardQuota = { mode: "five", seven: WEEK.seven, pace: { pctPerHour: 20, hitsAtMs: hits, resetsAtMs: reset, beforeReset: true, minutesToHit: 75, samples: 8 } };

  it("opens the card on hover / focus only (its figures are drawn only then), Esc closes it", () => {
    render(<FiveHourRow five={five} label="61% of the 5-hour window used" quota={quota} />);
    const row = screen.getByTestId("meter-5h");
    expect(row.textContent).toContain("61%");
    expect(screen.queryByTestId("rate-card")).toBeNull();
    fireEvent.mouseEnter(row);
    act(() => __publishSpendViewForTests({ snap: SNAP, known: true }));
    expect(screen.getByTestId("rate-card").id).toBe(row.getAttribute("aria-describedby"));
    expect(screen.getAllByTestId("rate-card-row")[0]!.textContent).toMatch(/^beta · /);
    expect(screen.getByTestId("rate-card-forecast").textContent).toBe(`At this pace the 5-hour limit hits at ${clockOf(hits)} (resets ${clockOf(reset)}).`);
    fireEvent.keyDown(row, { key: "Escape" });
    expect(row.hasAttribute("data-dismissed")).toBe(true);
    fireEvent.mouseLeave(row);
    expect(screen.queryByTestId("rate-card")).toBeNull();
    // a click's focus does not hold the card open after the pointer leaves; keyboard focus does
    fireEvent.focus(row);
    expect(screen.queryByTestId("rate-card")).toBeNull();
    fireEvent.blur(row);
    const visible = vi.spyOn(row, "matches").mockImplementation((sel: string) => sel === ":focus-visible");
    fireEvent.focus(row);
    expect(screen.getByTestId("rate-card")).toBeTruthy();
    fireEvent.blur(row);
    expect(screen.queryByTestId("rate-card")).toBeNull();
    visible.mockRestore();
  });
});

describe("the Settings field", () => {
  it("starts at 7 days x 8 h; a comma decimal is stored; an invalid figure is marked and not stored", () => {
    render(<SpendReferenceRowForTests />);
    expect((screen.getByTestId("spend-reference-days") as HTMLInputElement).value).toBe("7");
    expect(screen.queryByTestId("spend-reference-per-hour")).toBeNull();
    fireEvent.change(screen.getByTestId("spend-reference-usd"), { target: { value: "2000,5" } });
    expect(JSON.parse(window.localStorage.getItem(SPEND_REFERENCE_KEY) ?? "null")).toEqual({ weeklyUsd: 2000.5, days: 7, hoursPerDay: 8 });
    expect(screen.getByTestId("spend-reference-per-hour").textContent).toBe(" = $36/h");
    fireEvent.change(screen.getByTestId("spend-reference-days"), { target: { value: "0" } });
    expect(screen.getByTestId("spend-reference-days").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByTestId("spend-reference-invalid")).toBeTruthy();
    expect(screen.queryByTestId("spend-reference-per-hour")).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(SPEND_REFERENCE_KEY) ?? "null")).toMatchObject({ days: 7 });
  });
});
