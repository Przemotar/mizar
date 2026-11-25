// B233: the perf gate's verdicts - baseline + measurement -> one row per figure, a budget of both
// +30 % and +20 ms, one retake before a failure, a baseline per machine from the median of runs.
import { describe, expect, it } from "vitest";
import { budgetOf, compare, failing, machineKey, medianFigures, retake, spreadFigures, table, withEntry, FIGURES, REPORT_ONLY, SCENARIOS } from "../perf-check.mjs";

describe("perf-check (B233)", () => {
  it("a budget needs both the share and the absolute floor", () => {
    expect(budgetOf(250)).toBe(325); // 30 % is the larger: +75 ms
    expect(budgetOf(24)).toBe(44); // the +20 ms floor is the larger: 24 * 1.3 = 31.2
    expect(budgetOf(100, { pct: 0.5, absMs: 10 })).toBe(150);
  });
  it("passes a figure within budget and fails one past it", () => {
    const rows = compare({ workingTaskMsPerSec: 250, idleTaskMsPerSec: 24 }, { workingTaskMsPerSec: 586.3, idleTaskMsPerSec: 40 });
    expect(rows).toEqual([
      { figure: "workingTaskMsPerSec", base: 250, now: 586.3, budget: 325, verdict: "over" },
      { figure: "idleTaskMsPerSec", base: 24, now: 40, budget: 44, verdict: "ok" },
    ]);
    expect(failing(rows).map((r) => r.figure)).toEqual(["workingTaskMsPerSec"]);
  });
  it("does not fail a small number on +30 % alone (noise), nor a big one on +20 ms alone", () => {
    expect(compare({ a: 10 }, { a: 25 })[0].verdict).toBe("ok"); // +150 %, but only +15 ms
    expect(compare({ a: 200 }, { a: 250 })[0].verdict).toBe("ok"); // +50 ms, but only +25 %
    expect(compare({ a: 200 }, { a: 261 })[0].verdict).toBe("over");
  });
  it("a figure without a baseline is new (passes); a baseline figure the run lost fails", () => {
    const rows = compare({ old: 5 }, { fresh: 7 });
    expect(rows.find((r) => r.figure === "old").verdict).toBe("missing");
    expect(rows.find((r) => r.figure === "fresh").verdict).toBe("new");
    expect(failing(rows).map((r) => r.figure)).toEqual(["old"]);
  });
  // E13 / B395 (T3 plan row 14): the window figures are a verdict now, their budget clearing the
  // noise recorded with the baseline
  it("B395: a figure's budget clears twice its recorded spread; past it, the figure fails", () => {
    expect(budgetOf(300, undefined, 200)).toBe(700);
    expect(budgetOf(300, undefined, 10)).toBe(390);
    const rows = compare({ winMaximizeMs: 300 }, { winMaximizeMs: 650 }, undefined, undefined, { winMaximizeMs: 200 });
    expect(rows[0].verdict).toBe("ok");
    expect(compare({ winMaximizeMs: 300 }, { winMaximizeMs: 720 }, undefined, undefined, { winMaximizeMs: 200 })[0].verdict).toBe("over");
    expect(compare({ winMaximizeMs: 300 }, { winMaximizeMs: 420 })[0].verdict).toBe("over");
  });
  it("B395: the noise band is each figure's spread over the baseline's runs, kept in the entry", () => {
    expect(spreadFigures([{ a: 122, b: 1 }, { a: 244, b: 3 }, { a: 165 }])).toEqual({ a: 122, b: 2 });
    expect(withEntry({}, "k", { a: 2 }, "2026-11-25", { a: 1 })).toEqual({ k: { recorded: "2026-11-25", figures: { a: 2 }, noise: { a: 1 } } });
  });
  it("a retake keeps the lower reading of the failing figures only", () => {
    const first = { a: 400, b: 30 };
    expect(retake(first, { a: 300, b: 10 }, ["a"])).toEqual({ a: 300, b: 30 });
    expect(retake(first, { a: 500 }, ["a"])).toEqual({ a: 400, b: 30 });
    expect(retake({ a: null }, { a: 12 }, ["a"])).toEqual({ a: 12 });
  });
  it("records a baseline from the median of runs, per machine, keeping the other machines", () => {
    expect(medianFigures([{ a: 122, b: 1 }, { a: 244, b: 3 }, { a: 165, b: 2 }])).toEqual({ a: 165, b: 2 });
    expect(medianFigures([{ a: 10 }, { a: 20 }])).toEqual({ a: 15 });
    const file = withEntry({ "darwin-arm64 Apple M2": { recorded: "2026-10-01", figures: { a: 1 } } }, "win32-x64 Some CPU", { a: 2 }, "2026-10-18");
    expect(Object.keys(file)).toEqual(["darwin-arm64 Apple M2", "win32-x64 Some CPU"]);
    expect(file["win32-x64 Some CPU"]).toEqual({ recorded: "2026-10-18", figures: { a: 2 } });
  });
  it("keys a machine by os and cpu model, nothing personal", () => {
    expect(machineKey({ os: "win32", a: "x64", cpu: "AMD Ryzen 9 5950X 16-Core Processor   " })).toBe("win32-x64 AMD Ryzen 9 5950X 16-Core Processor");
  });
  it("prints the table: figure, baseline, now, budget, verdict", () => {
    const t = table(compare({ workingTaskMsPerSec: 250 }, { workingTaskMsPerSec: 586.3, idleFullMs: 120 }));
    expect(t.split("\n")[0]).toMatch(/figure\s+baseline\s+now\s+budget\s+verdict/);
    expect(t).toMatch(/workingTaskMsPerSec\s+250\s+586\.3\s+325\s+OVER/);
    expect(t).toMatch(/idleFullMs\s+-\s+120\s+-\s+NEW/);
  });
  it("names every figure the scenarios write, the window ones also at CPU x4 (E13)", () => {
    const window = ["winMaximizeMs", "winRestoreMs", "winUnhideMs", "paneFullMs", "paneBackMs", "paneToDockMs", "paneFromDockMs", "paneActivateMs", "soloTaskMsPerSec", "winHiddenTaskMsPerSec"];
    for (const f of ["idleTaskMsPerSec", "workingTaskMsPerSec", "idleFullMs", "idleBackMs", "workingFullMs", "workingBackMs", ...window]) expect(FIGURES[f]).toBeDefined();
    for (const f of window) expect(FIGURES[`${f}X4`]).toMatch(/CPU x4/);
    expect(SCENARIOS.find((s) => s.cpu === 4)).toMatchObject({ states: "scripts/perf/window.mjs", suffix: "X4" });
  });
  it("B443: the main thread while minimized is held to a budget, not report-only", () => {
    expect(REPORT_ONLY.has("winHiddenTaskMsPerSec")).toBe(false);
  });
});
