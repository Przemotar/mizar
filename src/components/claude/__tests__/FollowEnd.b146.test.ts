// @vitest-environment jsdom
// B146 (owner 2026-10-13: "the stick to the end escapes - e.g. while I write a reply"): following the
// end is the reader's intent. Reaching the end starts it; only a reading gesture ends it; content
// growth and a shrinking viewport (the composer growing) never do.
import { describe, it, expect } from "vitest";
import { FOLLOW_REENGAGE_PX, UP_GESTURE_MS, followAfterScroll, isReadingKey } from "@/components/claude/messages/transcript-scroll";

const LONG_AGO = 10_000;

describe("B146 following the end", () => {
  it("content growing far below a follower does not end following (the old rule: > 120 px = off)", () => {
    expect(followAfterScroll(true, 600, LONG_AGO)).toBe(true);
    expect(followAfterScroll(true, FOLLOW_REENGAGE_PX + 1, LONG_AGO)).toBe(true);
  });

  it("an upward scroll ends it, even a small one near the end", () => {
    expect(followAfterScroll(true, 40, 50)).toBe(false);
    expect(followAfterScroll(true, 400, UP_GESTURE_MS - 1)).toBe(false);
  });

  it("any real move up ends it, however it was made (a key, a drag, a jump, a script)", () => {
    expect(followAfterScroll(true, 2000, LONG_AGO, 1800)).toBe(false);
    expect(followAfterScroll(true, 400, LONG_AGO, 300)).toBe(false);
  });

  it("a short clamp near the end (the browser, a row re-measured shorter for a frame) keeps it", () => {
    expect(followAfterScroll(true, 77, LONG_AGO, 77)).toBe(true);
  });

  it("a row re-measured above the view (top and height drop together) is not a move up", () => {
    expect(followAfterScroll(true, 300, LONG_AGO, 0)).toBe(true);
    expect(followAfterScroll(true, 300, LONG_AGO, -250)).toBe(true); // content grew
  });

  it("a reader who is not following stays put while content grows", () => {
    expect(followAfterScroll(false, 900, LONG_AGO)).toBe(false);
  });

  it("coming back down to the end starts it again; the very end always does", () => {
    expect(followAfterScroll(false, 80, LONG_AGO)).toBe(true);
    expect(followAfterScroll(false, 0, 10)).toBe(true);
  });

  it("ArrowUp typed in the composer is not reading history; on the page it is", () => {
    const textarea = document.createElement("textarea");
    const div = document.createElement("div");
    expect(isReadingKey({ key: "ArrowUp", target: textarea })).toBe(false);
    expect(isReadingKey({ key: "ArrowUp", target: div })).toBe(true);
    expect(isReadingKey({ key: "PageUp", target: div })).toBe(true);
    expect(isReadingKey({ key: "a", target: div })).toBe(false);
  });
});
