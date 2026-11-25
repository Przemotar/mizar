// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { activeRule, minutesLeft, quietForAnHour, quietMark, quietSilences, QUIET_HOUR_MS, useQuietRulesStore } from "./quiet-rules";

const NOW = 1_000_000_000;

describe("B433: a project's quiet rule decides the toast and the sound", () => {
  it("'all' (or no rule) lets every event speak", () => {
    for (const e of ["decision", "turn_done", "error", "worker_done"] as const) {
      expect(quietSilences(undefined, e, NOW)).toBe(false);
      expect(quietSilences({ mode: "all" }, e, NOW)).toBe(false);
    }
  });
  it("'only when it asks' keeps questions, permissions and errors; a finished turn or subagent is quiet", () => {
    const r = { mode: "asks" as const };
    expect(quietSilences(r, "decision", NOW)).toBe(false);
    expect(quietSilences(r, "error", NOW)).toBe(false);
    expect(quietSilences(r, "turn_done", NOW)).toBe(true);
    expect(quietSilences(r, "worker_done", NOW)).toBe(true);
  });
  it("'silent' keeps everything quiet; a timed one ends on its own", () => {
    expect(quietSilences({ mode: "silent" }, "decision", NOW)).toBe(true);
    const hour = { mode: "silent" as const, until: NOW + QUIET_HOUR_MS };
    expect(quietSilences(hour, "decision", NOW + QUIET_HOUR_MS - 1)).toBe(true);
    expect(quietSilences(hour, "decision", NOW + QUIET_HOUR_MS)).toBe(false);
    expect(activeRule(hour, NOW + QUIET_HOUR_MS)).toEqual({ mode: "all" });
  });
  it("an end more than an hour ahead (the clock moved back) counts as ended", () => {
    expect(activeRule({ mode: "silent", until: NOW + QUIET_HOUR_MS }, NOW)).toEqual({ mode: "silent", until: NOW + QUIET_HOUR_MS });
    expect(activeRule({ mode: "silent", until: NOW + QUIET_HOUR_MS + 1 }, NOW)).toEqual({ mode: "all" });
    expect(quietSilences({ mode: "silent", until: NOW + 5 * QUIET_HOUR_MS }, "decision", NOW)).toBe(false);
  });
  it("no project rule silences the 5-hour quota (it is about every session)", () => {
    expect(quietSilences({ mode: "silent" }, "quota", NOW)).toBe(false);
  });
});

describe("B433: the row's mark", () => {
  it("none for 'all', a bell for 'asks', a crossed bell with the minutes left for a timed silence", () => {
    expect(quietMark(undefined, NOW)).toBeNull();
    expect(quietMark({ mode: "asks" }, NOW)).toMatchObject({ icon: "bell", left: null });
    expect(quietMark({ mode: "silent" }, NOW)).toMatchObject({ icon: "bellOff", left: null });
    expect(quietMark({ mode: "silent", until: NOW + 52 * 60_000 }, NOW)).toMatchObject({ icon: "bellOff", left: "52m" });
    expect(quietMark({ mode: "silent", until: NOW + 52 * 60_000 }, NOW + 52 * 60_000)).toBeNull();
  });
  it("rounds the minutes up and never shows 0", () => {
    expect(minutesLeft(NOW + 59 * 60_000 + 30_000, NOW)).toBe(60);
    expect(minutesLeft(NOW + 5_000, NOW)).toBe(1);
  });
});

describe("B433: the rules store", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useQuietRulesStore.setState({ byProject: {} });
  });
  it("keeps a rule per project, persists it, and 'all' removes it", () => {
    useQuietRulesStore.getState().setRule("beta", { mode: "asks" });
    expect(useQuietRulesStore.getState().byProject.beta).toEqual({ mode: "asks" });
    expect(JSON.parse(window.localStorage.getItem("cl-quiet-rules-v1")!)).toEqual({ beta: { mode: "asks" } });
    useQuietRulesStore.getState().setRule("beta", { mode: "all" });
    expect(useQuietRulesStore.getState().byProject.beta).toBeUndefined();
  });
  it("'Quiet for 1 h' is a silence that ends an hour from now", () => {
    quietForAnHour("delta", NOW);
    expect(useQuietRulesStore.getState().byProject.delta).toEqual({ mode: "silent", until: NOW + QUIET_HOUR_MS });
  });
});
