// @vitest-environment jsdom
//
// B587 (readers audit B585 24b, QA C41 03-after on Claude Code 2.1.329): a short reply ("Hi") was
// drawn twice while the turn still worked - the transcript's record had landed, the screen mirror
// still held the same words, and the first-line rule ignores a head under 8 characters. The
// transcript's newest assistant text OF THIS TURN is the data; the live row with exactly its words
// is that record, already drawn.
import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useLiveReply } from "../use-live-reply";
import type { RenderedMessage } from "@/lib/claude-session";

const turn = { inProgress: true, startedAt: 1, lastUsage: null };
const msg = (id: string, role: RenderedMessage["role"], text: string): RenderedMessage => ({
  id,
  role,
  contentBlocks: [{ type: "text", text }],
  timestamp: 1,
  finalized: true,
});

function shown(messages: RenderedMessage[], live: string): boolean {
  const { result } = renderHook(() => useLiveReply({ messages, turnState: turn }));
  // B604: the screen's turn opener is the newest message's echo
  const newest = [...messages].reverse().find((m) => m.role === "user");
  const text = newest?.contentBlocks[0]?.type === "text" ? newest.contentBlocks[0].text : "";
  act(() => result.current.onScreenReply(live, false, { kind: "echo", text }));
  return result.current.showLiveReply;
}

describe("B587: a short reply whose record landed while the turn still works", () => {
  it("is drawn once (the record), and a new turn's same words still stream", () => {
    // streaming: the record is not there yet
    expect(shown([msg("u1", "user", "Say hi")], "Hi")).toBe(true);
    // the record lands while the live row still holds "Hi"
    expect(shown([msg("u1", "user", "Say hi"), msg("a1", "assistant", "Hi")], "Hi")).toBe(false);
    // the previous turn's "Hi" is not this turn's: a new "Hi" streaming under a new prompt is drawn
    expect(
      shown([msg("u1", "user", "Say hi"), msg("a1", "assistant", "Hi"), msg("u2", "user", "Again")], "Hi"),
    ).toBe(true);
    // review (2): a message absorbed INTO the running turn is not a new turn - "Hi" before it is
    // still this turn's
    const inserted: RenderedMessage = { ...msg("u2", "user", "Also this"), midTurn: "inserted" };
    expect(shown([msg("u1", "user", "Say hi"), msg("a1", "assistant", "Hi"), inserted], "Hi")).toBe(false);
  });
});
