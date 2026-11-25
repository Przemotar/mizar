// @vitest-environment jsdom
//
// B492 review: Claude Code 2.1.319 draws a Monitor event row (`● Monitor event: tick 1 · <desc>`)
// that the screen mirror skips. A reply found ABOVE such a row may be the last turn's finished reply
// (the event opened a new turn under it); it must not be drawn a second time under the transcript's
// own row - a short one ("Done.") and a table-first one included - while a new reply streaming above
// an event row is still mirrored.
import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useLiveReply } from "../use-live-reply";
import { extractLiveReply, replyInRecentTranscript, type ReplyAnchor } from "@/lib/pty-reply";
import type { RenderedMessage } from "@/lib/claude-session";

const turn = { inProgress: true, startedAt: 1, lastUsage: null };
const msg = (id: string, role: RenderedMessage["role"], text: string): RenderedMessage => ({
  id,
  role,
  contentBlocks: [{ type: "text", text }],
  timestamp: 1,
  finalized: true,
});
const EVENT = "● Monitor event: tick 1 · Tick counter from a mock interval";

/** The screen -> the hook, as PtyLiveStatus hands it over. */
function shown(messages: RenderedMessage[], screen: string[]): boolean {
  const meta: { aboveEvent: boolean; anchor?: ReplyAnchor } = { aboveEvent: false };
  const reply = extractLiveReply(screen, undefined, undefined, meta);
  const { result } = renderHook(() => useLiveReply({ messages, turnState: turn }));
  act(() => result.current.onScreenReply(reply, meta.aboveEvent, meta.anchor));
  return result.current.showLiveReply;
}

describe("B492 review: a reply above a Monitor event row", () => {
  it("a short finished reply (`Done.`) is not drawn again", () => {
    const screen = ["❯ go", "", "● Done.", "", EVENT, "", "✻ Inferring…"];
    const meta = { aboveEvent: false };
    expect(extractLiveReply(screen, undefined, undefined, meta)).toBe("Done.");
    expect(meta.aboveEvent).toBe(true);
    expect(shown([msg("u", "user", "go"), msg("a", "assistant", "Done.")], screen)).toBe(false);
  });

  it("a finished reply that opens with a table is not drawn again", () => {
    const md = "| name | state |\n|---|---|\n| alpha | ok |\n\nAll checks passed.";
    const screen = [
      "❯ go",
      "",
      "● ┌───────┬───────┐",
      "  │ name  │ state │",
      "  ├───────┼───────┤",
      "  │ alpha │ ok    │",
      "  └───────┴───────┘",
      "",
      "  All checks passed.",
      "",
      EVENT,
      "",
      "✻ Inferring…",
    ];
    expect(replyInRecentTranscript(extractLiveReply(screen), [md])).toBe(true);
    expect(shown([msg("u", "user", "go"), msg("a", "assistant", md)], screen)).toBe(false);
  });

  it("a new reply streaming above an event row is still mirrored", () => {
    const screen = ["❯ go", "", "● Here is the first part", "  of the new reply", "", EVENT, "", "✻ Inferring…"];
    expect(shown([msg("u", "user", "go"), msg("a", "assistant", "Done.")], screen)).toBe(true);
  });

  it("with no event row the old first-line rule alone decides (a short reply streams)", () => {
    const screen = ["❯ go", "", "● Done.", "", "✻ Inferring…"];
    expect(shown([msg("u", "user", "go"), msg("a", "assistant", "Earlier answer.")], screen)).toBe(true);
  });
});
