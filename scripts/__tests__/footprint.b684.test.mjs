// B684 (the user 28.11, D0036): perf-check holds Mizar's footprint at rest to absolute budgets; each
// budget fails on an injected regression.
import { describe, it, expect } from "vitest";
import { FOOTPRINT, footprintVerdict } from "../perf-check.mjs";

const rest = { callsPerSec: 0.233, gitStatusPerSec: 0, byCommand: { list_background_sessions: { calls: 2, perSec: 0.067 }, update_check: { calls: 1, perSec: 0.033 } } };

describe("B684: the footprint at rest", () => {
  it("today's idle scene is within every budget", () => {
    expect(footprintVerdict(rest)).toEqual([]);
  });
  it("too many IPC calls fail", () => {
    expect(footprintVerdict({ ...rest, callsPerSec: 4.4 })[0]).toMatch(/IPC at rest 4.4 calls\/s/);
  });
  it("any git status at rest fails", () => {
    expect(footprintVerdict({ ...rest, gitStatusPerSec: 0.1 }).join()).toMatch(/git status at rest/);
  });
  it("a subagent read at rest fails", () => {
    const v = footprintVerdict({ ...rest, byCommand: { ...rest.byCommand, list_subagents: { calls: 10, perSec: 0.33 } } });
    expect(v.join()).toMatch(/list_subagents at rest: 10 call/);
  });
  it("no figures fail", () => {
    expect(footprintVerdict(null)).toEqual(["the idle scene wrote no figures"]);
  });
  it("the scene is the idle one, short enough for a check", () => {
    expect(FOOTPRINT.states).toBe("scripts/perf/idle-ipc.mjs");
    expect(FOOTPRINT.idleSeconds).toBeLessThanOrEqual(60);
  });
});
