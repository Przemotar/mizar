// @vitest-environment jsdom
//
// E16 / B631 (variant 2): the star line asks once - after 30 sent prompts AND at a quiet moment (no
// pane working or waiting, 20 s without typing); once shown it stays, across a restart, until he
// clicks it or its x; then never again. The count stops once it showed.

import { describe, it, expect, beforeEach, vi } from "vitest";

const quiet = { workingPanes: 0, waitingPanes: 0, msSinceInput: 60_000 };
let mod: typeof import("@/lib/star-nudge");

beforeEach(async () => {
  window.localStorage.clear();
  vi.resetModules();
  mod = await import("@/lib/star-nudge");
});

const sendN = (n: number) => {
  for (let i = 0; i < n; i++) mod.noteSentPrompt();
};

describe("E16 B631: the star line's once rule", () => {
  it("not before 30 sent prompts", () => {
    sendN(29);
    expect(mod.starNudgeVisible(mod.starNudgeNow(), quiet)).toBe(false);
    sendN(1);
    expect(mod.starNudgeVisible(mod.starNudgeNow(), quiet)).toBe(true);
  });

  it("past the count, only at a quiet moment", () => {
    sendN(30);
    const s = mod.starNudgeNow();
    expect(mod.starNudgeVisible(s, { ...quiet, workingPanes: 1 })).toBe(false);
    expect(mod.starNudgeVisible(s, { ...quiet, waitingPanes: 1 })).toBe(false);
    expect(mod.starNudgeVisible(s, { ...quiet, msSinceInput: 5_000 })).toBe(false);
  });

  it("once shown it stays, busy or not, and after a restart", async () => {
    sendN(30);
    mod.markStarShown();
    expect(mod.starNudgeVisible(mod.starNudgeNow(), { workingPanes: 3, waitingPanes: 2, msSinceInput: 0 })).toBe(true);
    vi.resetModules();
    const again = await import("@/lib/star-nudge");
    expect(again.starNudgeVisible(again.starNudgeNow(), { workingPanes: 3, waitingPanes: 0, msSinceInput: 0 })).toBe(true);
  });

  it("clicked or dismissed: never again, the count stops", async () => {
    sendN(30);
    mod.markStarShown();
    mod.markStarDone();
    sendN(500);
    expect(mod.starNudgeVisible(mod.starNudgeNow(), quiet)).toBe(false);
    vi.resetModules();
    const again = await import("@/lib/star-nudge");
    expect(again.starNudgeVisible(again.starNudgeNow(), quiet)).toBe(false);
    expect(again.starNudgeNow().done).toBe(true);
  });

  it("nothing but the count and two flags is kept, in local storage", () => {
    sendN(3);
    expect(JSON.parse(window.localStorage.getItem("claude-launcher:star-nudge")!)).toEqual({ sent: 3, shown: false, done: false });
  });
});
