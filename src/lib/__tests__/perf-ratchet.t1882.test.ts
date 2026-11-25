// T1882 step 2 - the nightly perf budget tightens itself when a run beats it, and never loosens.

import { describe, it, expect } from "vitest";
import { ratchet } from "../../../scripts/perf-ratchet.mjs";

const spec = () => ({
  count_margin: 0.1,
  cases: {
    "1": {
      scrollP95Ms: { measured: 17.4, max: 21.8 },
      scrollRenders: { measured: 1000, max: 1100, ratchet: true },
    },
  },
});

describe("ratchet", () => {
  it("THE CASE: a run under the measured count becomes the new budget (+ the count margin)", () => {
    const { spec: next, changes } = ratchet(spec(), new Map([[1, { scrollRenders: 800, scrollP95Ms: 10 }]]), "2026-09-24");
    expect(next.cases["1"].scrollRenders).toEqual({ measured: 800, max: 880, ratchet: true, measured_on: "2026-09-24" });
    expect(changes).toEqual(["1p scrollRenders: 1000 -> 800 (max 1100 -> 880)"]);
  });

  it("a run over the measured count loosens nothing", () => {
    const s = spec();
    const { spec: next, changes } = ratchet(s, new Map([[1, { scrollRenders: 1050 }]]), "2026-09-24");
    expect(next).toEqual(s);
    expect(changes).toEqual([]);
  });

  it("a wall-clock metric without `ratchet` never moves, and a missing value is not a zero", () => {
    const s = spec();
    const { spec: next } = ratchet(s, new Map([[1, { scrollP95Ms: 1, scrollRenders: null }]]), "2026-09-24");
    expect(next).toEqual(s);
  });

  it("does not mutate the spec it was given", () => {
    const s = spec();
    ratchet(s, new Map([[1, { scrollRenders: 10 }]]), "2026-09-24");
    expect(s.cases["1"].scrollRenders.measured).toBe(1000);
  });
});
