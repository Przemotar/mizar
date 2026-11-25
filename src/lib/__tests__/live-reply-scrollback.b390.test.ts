// B390 (report 2026-10-23-1730, owner: "it was streaming that message so I did not see it - when it
// reached the end it showed; streaming should always show the text as it grows"). MEASURED on
// Claude Code 2.1.316 at 100x30 (`tui-fixtures/b390-long-reply-2.1.316-100x30.json`, a throwaway
// probe session): a 45-line reply leaves only its last 13 items in the viewport; its bullet row is in
// the scrollback, so the viewport-only read mirrored nothing until the transcript landed.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractLiveReply, extractLiveReplyAcross, replyNeedsScrollback } from "@/lib/pty-reply";

const frame: { cols: number; above: string[]; viewport: string[] } = JSON.parse(
  readFileSync(join(__dirname, "..", "tui-fixtures", "b390-long-reply-2.1.316-100x30.json"), "utf8"),
);

describe("B390 - a reply taller than the screen streams too", () => {
  it("THE CAPTURE: the viewport alone has no reply; with the scrollback it is the whole reply", () => {
    expect(extractLiveReply(frame.viewport, undefined, frame.cols)).toBeNull();
    expect(replyNeedsScrollback(frame.viewport)).toBe(true);
    const reply = extractLiveReplyAcross(frame.viewport, () => frame.above, undefined, frame.cols);
    expect(reply?.split("\n")[0]).toMatch(/^1\. The sea /);
    expect(reply).toContain("45. Whatever its moods, the sea continues its endless motion");
    expect(reply?.split("\n")).toHaveLength(45);
  });

  it("styled rows are asked by their index in scrollback + viewport", () => {
    const asked: number[] = [];
    extractLiveReplyAcross(frame.viewport, () => frame.above, (i) => {
      asked.push(i);
      return [...frame.above, ...frame.viewport][i] ?? "";
    }, frame.cols);
    expect(Math.min(...asked)).toBeLessThan(frame.above.length);
    expect(Math.max(...asked)).toBeGreaterThanOrEqual(frame.above.length);
  });

  it("with the turn's prompt echo on screen the scrollback (an earlier turn) is never read", () => {
    const viewport = ["❯ next question", "", "✻ Hatching… (2s · ↓ 3 tokens)", "", "─".repeat(40), "❯ ", "─".repeat(40)];
    let read = false;
    const reply = extractLiveReplyAcross(viewport, () => {
      read = true;
      return ["● An old answer from the turn before.", ""];
    });
    expect(read).toBe(false);
    expect(reply).toBeNull();
  });
});
