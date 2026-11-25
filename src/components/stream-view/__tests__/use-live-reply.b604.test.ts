// @vitest-environment jsdom
//
// B604 (his word 2026-11-23, after B602): the screen mirror shows a reply only when the row that
// opened the turn on that screen - his message's echo, or a task notification row - is the current
// turn's. An earlier turn's echo (a short pane, a view not at the bottom without its pill) used to
// let that turn's reply through as this one's; now nothing is mirrored and the transcript draws it.
//
// FAILS BEFORE: the earlier turn's reply was shown.
import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useLiveReply } from "../use-live-reply";
import { extractLiveReply, type ReplyAnchor } from "@/lib/pty-reply";
import type { RenderedMessage } from "@/lib/claude-session";

const turn = { inProgress: true, startedAt: 1, lastUsage: null };
const msg = (id: string, role: RenderedMessage["role"], text: string, midTurn?: RenderedMessage["midTurn"]): RenderedMessage =>
  ({ id, role, contentBlocks: [{ type: "text", text }], timestamp: 1, finalized: true, ...(midTurn ? { midTurn } : {}) }) as RenderedMessage;
const NOTIFY = "<task-notification><task-id>b1</task-id><status>completed</status><summary>Background command \"Run the tests\" completed</summary></task-notification>";

function shown(messages: RenderedMessage[], screen: string[]): boolean {
  const meta: { aboveEvent: boolean; anchor?: ReplyAnchor } = { aboveEvent: false };
  const reply = extractLiveReply(screen, undefined, undefined, meta);
  const { result } = renderHook(() => useLiveReply({ messages, turnState: turn }));
  act(() => result.current.onScreenReply(reply, meta.aboveEvent, meta.anchor));
  return result.current.showLiveReply;
}

const before = [msg("u1", "user", "Give me the steps"), msg("a1", "assistant", "Here are the steps for the parent panel.")];

describe("B604 - the mirrored reply belongs to the current turn's message", () => {
  it("an earlier turn's echo and reply on screen: nothing is mirrored", () => {
    const screen = ["❯ Give me the steps", "", "● Here are the steps for the parent panel, in", "  three parts.", "", "✻ Zesting… (3s)"];
    expect(shown([...before, msg("u2", "user", "The icon does not work either")], screen)).toBe(false);
  });

  it("no turn opener on screen at all: nothing is mirrored", () => {
    expect(shown([...before, msg("u2", "user", "The icon does not work either")], ["● Some older words.", "", "✻ Zesting…"])).toBe(false);
  });

  it("the current message's echo (wrapped, an image placeholder first): mirrored", () => {
    const screen = ["❯ [Image #2]The icon does not work", "  either, nothing can be tapped", "", "● Let me check what blocks the taps first:", "", "✻ Zesting… (3s)"];
    expect(shown([...before, msg("u2", "user", "The icon does not work either, nothing can be tapped")], screen)).toBe(true);
  });

  it("a message sent mid-turn that Claude Code took next: its echo counts", () => {
    const screen = ["❯ Also check the save file", "", "● Checking the save file now:", "", "✻ Zesting…"];
    expect(shown([...before, msg("u2", "user", "Look at the logs"), msg("u3", "user", "Also check the save file", "dequeued")], screen)).toBe(true);
  });

  it("a task notification opens the turn: mirrored only when the turn began with one", () => {
    const screen = ['● Background command "Run the tests" completed (exit code 0)', "", "● The tests pass; publishing now:", "", "✻ Zesting…"];
    expect(shown([...before, msg("n1", "user", NOTIFY)], screen)).toBe(true);
    expect(shown([...before, msg("u2", "user", "Ship it")], screen)).toBe(false);
  });
});
