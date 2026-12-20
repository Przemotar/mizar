// B382 (B370 builder): every open session rewrites its statusline with the figure of ITS last API
// response, so an idle session's fresh sample carried an older, lower 5-hour figure; the pace read it
// as a window reset, restarted its fit and dropped or shifted the forced yellow / red tone.
import { describe, it, expect } from "vitest";
import { fiveHourPace, oneSamplePerResponse } from "../limits-pace";
import { appendSamples, type LimitsSample } from "@/stores/statuslineFeedStore";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";

const NOW = Date.parse("2026-10-26T18:00:00Z");
const MIN = 60_000;
const RESET = NOW + 40 * MIN;
const at = (minAgo: number, five: number, resetMs: number | null = RESET): LimitsSample => ({ atMs: NOW - minAgo * MIN, five, seven: null, fiveResetMs: resetMs });

describe("B382: the pace across several sessions' readings", () => {
  it("THE REPORT: an idle session's lower figure between the active one's does not restart the fit", () => {
    const samples = [at(20, 50), at(15, 58), at(12, 31), at(10, 66), at(6, 31), at(5, 74), at(0, 82)];
    const pace = fiveHourPace(samples, new Date(RESET).toISOString(), NOW);
    expect(pace?.samples).toBe(5);
    expect(pace?.pctPerHour).toBeCloseTo(96, 0);
    expect(pace?.beforeReset).toBe(true);
  });
  it("a later reset still starts a new run (no current reset known: the last five hours count)", () => {
    const old = NOW - 22 * MIN;
    const next = old + 5 * 60 * MIN;
    const samples = [at(30, 90, old), at(25, 95, old), at(20, 2, next), at(10, 12, next), at(0, 22, next)];
    const pace = fiveHourPace(samples, null, NOW);
    expect(pace?.samples).toBe(3);
    expect(pace?.pctPerHour).toBeCloseTo(60, 0);
  });
  it("a reading of an earlier window is dropped, wherever it lands", () => {
    const samples = [at(20, 50), at(10, 60), at(5, 97, RESET - 300 * MIN), at(0, 70)];
    expect(fiveHourPace(samples, new Date(RESET).toISOString(), NOW)?.samples).toBe(3);
  });
  it("samples without a reset keep the old rule: a drop is a reset", () => {
    const samples = [at(30, 80, null), at(25, 90, null), at(20, 5, null), at(10, 15, null), at(0, 25, null)];
    expect(fiveHourPace(samples, null, NOW)?.samples).toBe(3);
  });
  it("the store keeps the reading's reset on the sample", () => {
    const r = { session_uuid: "s", at: new Date(NOW).toISOString(), rate_limits: { five_hour: { pct: 40, resets_at: new Date(RESET).toISOString() } } } as unknown as StatuslineReading;
    expect(appendSamples([], [r], NOW)[0]).toEqual({ atMs: NOW, five: 40, seven: null, fiveResetMs: RESET, session: "s" });
  });

  // B387: an idle session (b) rewrites its statusline with the figure of its last API response at the
  // START of the run, before the active session (a) shows anything higher; its cost does not move, so
  // only its first sample is one response. The active session's flat stretch still counts.
  it("B387: an idle session's repeated old figure is one sample; an active flat stretch stays", () => {
    const s = (minAgo: number, five: number, session: string, cost: number): LimitsSample => ({ ...at(minAgo, five), session, cost });
    const samples = [s(30, 20, "b", 4), s(28, 20, "b", 4), s(26, 20, "b", 4), s(24, 20, "b", 4), s(20, 40, "a", 1), s(15, 40, "a", 1.2), s(10, 50, "a", 1.5), s(0, 60, "a", 2)];
    expect(oneSamplePerResponse(samples).map((x) => x.atMs)).toEqual([30, 20, 15, 10, 0].map((m) => NOW - m * MIN));
    const pace = fiveHourPace(samples, new Date(RESET).toISOString(), NOW);
    expect(pace?.samples).toBe(5);
    // before: the four stale 20 % points at the start pulled the slope up (it fitted 8 points)
    const without = samples.map(({ session: _s, cost: _c, ...rest }) => rest);
    expect(fiveHourPace(without, new Date(RESET).toISOString(), NOW)!.pctPerHour).toBeGreaterThan(pace!.pctPerHour);
  });
});
