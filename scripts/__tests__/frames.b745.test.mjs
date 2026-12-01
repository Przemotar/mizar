// B745 (D0076): the frame-by-frame pass finds the frames of a flow that show none of its states.
import { describe, it, expect } from "vitest";
import { bareFrames, framesSummary } from "../gate/frames.mjs";

const f = (t, pane, starting, ready) => ({ t, pane, starting, ready });
const rule = { from: (x) => x.pane, until: (x) => x.ready, ok: (x) => x.starting };

describe("B745: bare frames of a flow", () => {
  it("finds B744's case: the pane before its starting state", () => {
    const frames = [f(0, false, false, false), f(16, true, false, false), f(33, true, false, false), f(50, true, true, false), f(66, true, false, true)];
    expect(bareFrames(frames, rule).map((x) => x.t)).toEqual([16, 33]);
  });

  it("a flow that shows its state from the first frame has none", () => {
    const frames = [f(0, false, false, false), f(16, true, true, false), f(33, true, false, true)];
    expect(bareFrames(frames, rule)).toEqual([]);
  });

  it("a flow that never becomes ready counts every frame after the start", () => {
    const frames = [f(0, true, true, false), f(16, true, false, false)];
    expect(bareFrames(frames, rule).map((x) => x.t)).toEqual([16]);
  });

  it("nothing started: nothing to judge", () => {
    expect(bareFrames([f(0, false, false, false)], rule)).toEqual([]);
  });

  it("says it in one line", () => {
    expect(framesSummary([f(0, true, false, false), f(16, true, true, false)], [f(0, true, false, false)])).toBe("2 frames over 16 ms, 1 bare (first at +0 ms)");
  });
});
