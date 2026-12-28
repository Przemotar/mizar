// B217 (owner 2026-10-18, SPEC § 3 and § 8): which pane is warm, at what level, and when the arrival
// plays. FAILS BEFORE: lib/pane-warmth.ts did not exist; a waiting pane had one amber frame whether
// he had looked or not, a question in the pane he was in included.
// B241 (owner 2026-10-19, docs/redesign/b241/SPEC.md): a wait never fades (level 1 for both kinds) and
// the pane he is in is warm too; the arrival is only the 180 ms fade in.

import { describe, it, expect } from "vitest";
import {
  ARRIVAL_MS,
  EMPTY_TRACK,
  arrivalFor,
  shouldPlayArrival,
  stepWarmTrack,
  warmAttrs,
  warmth,
  type TrackInput,
  type WarmTrack,
} from "@/lib/pane-warmth";
import type { AttentionState } from "@/lib/attention-state";

const NOW = 1_800_000_000_000;
const question: AttentionState = { kind: "needs-you", why: "decision", ageMs: 0, word: "question", label: "question · 0s", title: "" };
const yourTurn: AttentionState = { kind: "needs-you", why: "your-turn", ageMs: 0, word: "your turn", label: "your turn · 0s", title: "" };
const bgYourTurn: AttentionState = { kind: "background", why: "your-turn", ageMs: 0, word: "your turn", label: "your turn · 0s", title: "" };
const seenTurn: AttentionState = { kind: "quiet", ageMs: 0, word: "", label: "", title: "" };
const working = (ageMs: number | null): AttentionState => ({ kind: "working", ageMs, word: "working", label: "working", title: "" });
const subagent: AttentionState = { kind: "background", ageMs: 0, word: "subagent 0:00", label: "subagent 0:00 · you can write", title: "" };

const away = { active: false, windowFocused: true, arrivalAt: 0, now: NOW };

describe("warmth(pane)", () => {
  it("B241: is warm in the pane he is in too (active, window focused) - a question, an unseen turn", () => {
    expect(warmth({ ...away, attention: question, active: true })).toEqual({ kind: "question", level: 1, phase: "settled", settle: 1 });
    expect(warmth({ ...away, attention: yourTurn, active: true }).level).toBe(1);
    expect(warmth({ ...away, attention: question, active: true, windowFocused: false }).level).toBe(1);
  });

  it("a seen your turn is plain", () => {
    expect(warmth({ ...away, attention: seenTurn }).level).toBe(0);
  });

  it("B241: never fades - full strength for a question and for your turn, however long it waits", () => {
    expect(warmth({ ...away, attention: question })).toEqual({ kind: "question", level: 1, phase: "settled", settle: 1 });
    expect(warmth({ ...away, attention: yourTurn })).toEqual({ kind: "your-turn", level: 1, phase: "settled", settle: 1 });
    expect(warmth({ ...away, attention: yourTurn, arrivalAt: NOW - 3_600_000 }).level).toBe(1);
  });

  it("a subagent pane whose main turn ended unseen is warm as your turn; a plain subagent is not", () => {
    expect(warmth({ ...away, attention: bgYourTurn }).kind).toBe("your-turn");
    expect(warmth({ ...away, attention: subagent }).level).toBe(0);
    expect(warmth({ ...away, attention: working(5000) }).level).toBe(0);
  });

  it("the arrival is the 180 ms fade in only, then settled at the same level", () => {
    expect(ARRIVAL_MS).toBe(180);
    expect(warmth({ ...away, attention: yourTurn, arrivalAt: NOW - 100 })).toEqual({ kind: "your-turn", level: 1, phase: "arrive", settle: 1 });
    expect(warmth({ ...away, attention: yourTurn, arrivalAt: NOW - ARRIVAL_MS }).phase).toBe("settled");
  });
});

describe("shouldPlayArrival(pane)", () => {
  const ok = { active: false, workedMs: 25_000, lastArrivalAt: NOW - 61_000, motion: true, now: NOW };
  it("plays when all four gates pass", () => {
    expect(shouldPlayArrival(ok)).toBe(true);
  });
  it("never in the pane he is in", () => {
    expect(shouldPlayArrival({ ...ok, active: true })).toBe(false);
  });
  it("only after more than 20 s of work", () => {
    expect(shouldPlayArrival({ ...ok, workedMs: 20_000 })).toBe(false);
  });
  it("not within 60 s of its last arrival", () => {
    expect(shouldPlayArrival({ ...ok, lastArrivalAt: NOW - 60_000 })).toBe(false);
    expect(shouldPlayArrival({ ...ok, lastArrivalAt: 0 })).toBe(true);
  });
  it("not with motion off: the pane is simply warm (B241, no 3 s step)", () => {
    expect(shouldPlayArrival({ ...ok, motion: false })).toBe(false);
    expect(arrivalFor({ ...ok, motion: false })).toBeNull();
    expect(arrivalFor(ok)).toEqual({ ms: ARRIVAL_MS });
  });
});

describe("the per-tab track", () => {
  const run = (steps: Array<Partial<TrackInput> & { attention: AttentionState; at: number }>, start: WarmTrack = EMPTY_TRACK) =>
    steps.reduce(
      (t, s) => stepWarmTrack(t, { active: false, windowFocused: true, motion: true, ...s, now: s.at }),
      start,
    );

  it("a long turn that ends unseen arrives once", () => {
    const t = run([
      { attention: working(0), at: NOW },
      { attention: working(30_000), at: NOW + 30_000 },
      { attention: yourTurn, at: NOW + 31_000 },
    ]);
    expect(t.arrivalAt).toBe(NOW + 31_000);
    expect(t.lastArrivalAt).toBe(NOW + 31_000);
    // a later render of the same wait does not restart it
    const again = stepWarmTrack(t, { attention: yourTurn, active: false, windowFocused: true, motion: true, now: NOW + 40_000 });
    expect(again.arrivalAt).toBe(NOW + 31_000);
  });

  it("the working stretch starts at the turn's own clock", () => {
    const t = run([
      { attention: working(25_000), at: NOW },
      { attention: yourTurn, at: NOW + 1000 },
    ]);
    expect(t.arrivalAt).toBe(NOW + 1000);
  });

  it("a short turn goes straight to settled", () => {
    const t = run([
      { attention: working(0), at: NOW },
      { attention: yourTurn, at: NOW + 5000 },
    ]);
    expect(t.arrivalAt).toBe(0);
    expect(warmth({ attention: yourTurn, active: false, windowFocused: true, arrivalAt: t.arrivalAt, now: NOW + 5000 }).phase).toBe("settled");
  });

  it("a second wait within 60 s of the last arrival skips it", () => {
    const t = run([
      { attention: working(0), at: NOW },
      { attention: question, at: NOW + 30_000 },
      { attention: working(0), at: NOW + 35_000 },
      { attention: yourTurn, at: NOW + 70_000 },
    ]);
    expect(t.lastArrivalAt).toBe(NOW + 30_000);
    expect(t.arrivalAt).toBe(0);
  });

  it("a new wait with no work since the last one gets no arrival (the stretch is spent)", () => {
    const t = run([
      { attention: working(0), at: NOW },
      { attention: yourTurn, at: NOW + 30_000 },
      { attention: seenTurn, at: NOW + 200_000 },
      { attention: yourTurn, at: NOW + 300_000 },
    ]);
    expect(t.lastArrivalAt).toBe(NOW + 30_000);
    expect(t.arrivalAt).toBe(0);
  });

  it("a question in the pane he is in: warm at once, no fade in; still warm on leaving", () => {
    let t = run([
      { attention: working(0), at: NOW, active: true },
      { attention: question, at: NOW + 30_000, active: true },
    ]);
    expect(t.arrivalAt).toBe(0);
    expect(warmth({ attention: question, active: true, windowFocused: true, arrivalAt: t.arrivalAt, now: NOW + 30_000 }).level).toBe(1);
    t = stepWarmTrack(t, { attention: question, active: false, windowFocused: true, motion: true, now: NOW + 40_000 });
    const w = warmth({ attention: question, active: false, windowFocused: true, arrivalAt: t.arrivalAt, now: NOW + 40_000 });
    expect(w).toEqual({ kind: "question", level: 1, phase: "settled", settle: 1 });
  });

  it("entering the pane during an arrival cancels it; leaving brings it back settled", () => {
    let t = run([
      { attention: working(0), at: NOW },
      { attention: question, at: NOW + 30_000 },
    ]);
    expect(t.arrivalAt).toBe(NOW + 30_000);
    t = stepWarmTrack(t, { attention: question, active: true, windowFocused: true, motion: true, now: NOW + 31_000 });
    t = stepWarmTrack(t, { attention: question, active: false, windowFocused: true, motion: true, now: NOW + 32_000 });
    expect(warmth({ attention: question, active: false, windowFocused: true, arrivalAt: t.arrivalAt, arrivalMs: t.arrivalMs, now: NOW + 32_000 }).phase).toBe("settled");
  });

  it("motion off: no arrival", () => {
    const t = run([
      { attention: working(0), at: NOW, motion: false },
      { attention: yourTurn, at: NOW + 30_000, motion: false },
    ]);
    expect(t.arrivalAt).toBe(0);
  });
});

describe("the pane root's attributes", () => {
  it("plain: none", () => {
    expect(warmAttrs(warmth({ ...away, attention: seenTurn }))).toEqual({ style: {} });
  });
  it("warm: data-warm, data-warm-kind and --warm-settle", () => {
    expect(warmAttrs(warmth({ ...away, attention: question }))).toEqual({
      "data-warm": "settled",
      "data-warm-kind": "question",
      style: { "--warm-settle": "1" },
    });
    expect(warmAttrs(warmth({ ...away, attention: yourTurn, arrivalAt: NOW }))).toEqual({
      "data-warm": "arrive",
      "data-warm-kind": "your-turn",
      style: { "--warm-settle": "1" },
    });
  });
});
