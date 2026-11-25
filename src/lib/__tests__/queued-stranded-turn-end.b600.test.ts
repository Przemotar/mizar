// B600 (report 2026-11-22-2241): a message with a screenshot, sent in the last second of a turn
// (Claude Code was running its Stop hooks; the turn's end landed one second after the send), lost
// its Enter and sat in Claude Code's input line as `[Image #2]<words>`. The turn ended, the tray
// called it unsent at once - no Enter - and his second try (the words moved to the box, Send) went
// without the picture. Now a stranded message Claude Code never queued gets the one Enter after the
// turn too; words Claude Code had queued and handed back (his Esc) are still unsent at once.
//
// FAILS BEFORE: strandedNeedsEnter did not exist (StreamView sent the Enter only mid-turn).
import { describe, it, expect } from "vitest";
import { strandedNeedsEnter, strandedQueuedIndex } from "@/lib/mid-turn-queue";
import type { RenderedMessage } from "@/lib/claude-session";

const WORDS = "Something here came apart badly";
const queued: RenderedMessage = {
  id: "user-local-m1",
  role: "user",
  contentBlocks: [{ type: "text", text: WORDS }],
  timestamp: 1,
  finalized: true,
  midTurn: "queued",
  attachmentPaths: ["/mock/images/clipboard-1.png"],
} as RenderedMessage;

describe("B600 - a send whose Enter was lost as the turn ended", () => {
  it("its input line with the image placeholder is found once the turn is over", () => {
    expect(strandedQueuedIndex([queued], `[Image #2]${WORDS}`, false)).toBe(0);
  });

  it("never queued by Claude Code: one Enter after the turn too", () => {
    expect(strandedNeedsEnter(false, false)).toBe(true);
  });

  it("queued and handed back (his Esc): no Enter after the turn", () => {
    expect(strandedNeedsEnter(false, true)).toBe(false);
  });

  it("mid-turn: one Enter either way (B147)", () => {
    expect(strandedNeedsEnter(true, false)).toBe(true);
    expect(strandedNeedsEnter(true, true)).toBe(true);
  });
});
