// B480 (report 2026-11-08-1739 with a clip; gate 480 pasted-to-full-short): in a short pane, text
// pasted into a composer already at its full height moved the transcript back up to where it stood
// before he started typing (171 px, no resize; measured twice within 5 ms) and that move read as "he
// is reading", so following ended and the end stayed under the box. Only his hand ends following now.

import { describe, it, expect } from "vitest";
import { followAfterScroll, FOLLOW_REENGAGE_PX, READER_HAND_MS, PAGE_MOVE_REPIN_MS } from "@/components/claude/messages/transcript-scroll";

describe("B480 - a move up with no hand on the transcript keeps following", () => {
  it("the page moving a follower 171 px up keeps the intent", () => {
    expect(followAfterScroll(true, 171, 10_000, 171, false)).toBe(true);
  });

  it("his hand on it (a wheel, a key, a pointer held) still ends it", () => {
    expect(followAfterScroll(true, 171, 10_000, 171, true)).toBe(false);
    // the default stays the reader's, as B146 decided
    expect(followAfterScroll(true, 171, 10_000, 171)).toBe(false);
  });

  it("a non-follower is not made one by a move up", () => {
    expect(followAfterScroll(false, 171, 10_000, 171, false)).toBe(false);
  });

  it("near the end and part of a scroll-up keep their B146 meaning", () => {
    expect(followAfterScroll(false, FOLLOW_REENGAGE_PX, 10_000, 50, true)).toBe(true);
    expect(followAfterScroll(true, 171, 100, 171, false)).toBe(false);
  });

  it("the repin covers the second move that came 5 ms later, and stays short", () => {
    expect(PAGE_MOVE_REPIN_MS[0]).toBeLessThanOrEqual(16);
    expect(Math.max(...PAGE_MOVE_REPIN_MS)).toBeLessThan(READER_HAND_MS);
  });
});
