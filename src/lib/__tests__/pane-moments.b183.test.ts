// B183 batch 1 (docs/redesign/b183/SPEC.md items 1-3, 19): the pure decisions behind the pane's
// one-shot moments and the sidebar row's join.

import { describe, it, expect } from "vitest";
import { INTERRUPT_CUT_MS, landingFace, meltOnPickUp, turnEndFades } from "@/lib/pane-moments";
import { JOINED_MS, JoinedRows } from "@/lib/joined-rows";
import type { Warmth } from "@/lib/pane-warmth";

const warm: Warmth = { kind: "your-turn", level: 0.4, phase: "settled", settle: 0.4 };
const plain: Warmth = { kind: null, level: 0, phase: null, settle: 0 };

describe("B183 (2) - the turn end's cross-fade", () => {
  const now = 1_000_000;
  it("working -> anything else fades, with motion on", () => {
    expect(turnEndFades("working", "quiet", 0, now, true)).toBe(true);
    expect(turnEndFades("working", "needs-you", 0, now, true)).toBe(true);
    expect(turnEndFades("working", "background", 0, now, true)).toBe(true);
  });
  it("not under Motion Off, not for a change that is not a turn's end", () => {
    expect(turnEndFades("working", "quiet", 0, now, false)).toBe(false);
    expect(turnEndFades("quiet", "working", 0, now, true)).toBe(false);
    expect(turnEndFades("needs-you", "quiet", 0, now, true)).toBe(false);
  });
  it("an interrupt stays a cut (an Esc just before), an old one does not count", () => {
    expect(turnEndFades("working", "quiet", now - 2000, now, true)).toBe(false);
    expect(turnEndFades("working", "quiet", now - INTERRUPT_CUT_MS - 1, now, true)).toBe(true);
  });
});

describe("B183 (3) - the melt on a pick-up", () => {
  it("warm -> plain while he is in the pane melts, keeping the warmth it had", () => {
    expect(meltOnPickUp(warm, plain, true, true)).toEqual({ kind: "your-turn", settle: 0.4 });
  });
  it("a question answered elsewhere (another window), or under Motion Off: no melt", () => {
    const question = { ...warm, kind: "question" as const };
    expect(meltOnPickUp(question, plain, false, true)).toBeNull();
    expect(meltOnPickUp(warm, plain, true, false)).toBeNull();
  });
  it("B241: your turn melts on the maintainer's pick-up even before the pane is the active one", () => {
    const yourTurn = { ...warm, kind: "your-turn" as const };
    expect(meltOnPickUp(yourTurn, plain, false, true)).toEqual({ kind: "your-turn", settle: yourTurn.settle });
  });
  it("plain -> warm, or warm -> warm: no melt", () => {
    expect(meltOnPickUp(plain, warm, true, true)).toBeNull();
    expect(meltOnPickUp(warm, { ...warm, phase: "arrive" }, true, true)).toBeNull();
  });
});

describe("B183 (1) - the landing light's face", () => {
  it("alternates with the arrival count, so a second jump replays it", () => {
    expect(landingFace(true, 2, false)).toBe("a");
    expect(landingFace(true, 3, false)).toBe("b");
  });
  it("none when nothing arrived, and none on a warm or melting pane (only the warm arrival)", () => {
    expect(landingFace(false, 3, false)).toBeUndefined();
    expect(landingFace(true, 3, true)).toBeUndefined();
    // Motion Off: no face at all, so the pane root carries nothing to draw (gate b183-batch1-off)
    expect(landingFace(true, 3, false, false)).toBeUndefined();
  });
});

describe("B183 (19) - a row joins Open sessions", () => {
  it("a key new to the list is new for JOINED_MS, wherever it lands; known keys never are", () => {
    const j = new JoinedRows();
    j.note(["a", "b"], ["a", "c", "b"], 1000);
    expect(j.isNew("c", 1000)).toBe(true);
    expect(j.isNew("a", 1000)).toBe(false);
    expect(j.isNew("c", 1000 + JOINED_MS + 1)).toBe(false);
  });
  it("a restored pane's row only moved (same key): not new; a list that never changed: nothing new", () => {
    const j = new JoinedRows();
    j.note(["a", "b"], ["b", "a"], 1000);
    expect(j.isNew("a", 1000)).toBe(false);
    expect(new JoinedRows().isNew("a", 0)).toBe(false);
  });
});
