// @vitest-environment jsdom
//
// B483 (owner, 2026-11-08: "rendering falls apart completely - top priority"): a plugin sent
// `/clear` into a running session. Claude Code 2.1.319 started a NEW conversation (new session id,
// new transcript) in the same process; the pane kept reading the old transcript, so it stood still
// at the last reply before the clear while the live row showed the new conversation's work. The
// tail now follows the process (sessions/pty_io.rs) and sends `system/session_cleared`; the pane
// clears as Claude Code's screen does and says what happened.

import { describe, it, expect, afterEach, vi } from "vitest";

vi.mock("@/lib/pty-auto-write", () => ({ ptyClearInputLine: () => Promise.resolve() }));

import { handleSystemEvent } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import {
  LOCAL_CLEAR_WINDOW_MS,
  conversationClearedNotice,
  markLocalClear,
  takeLocalClear,
} from "@/lib/conversation-cleared";

const CLEARED = {
  type: "system",
  subtype: "session_cleared",
  session_id: "pane-1",
  was: "11111111-2222-4333-8444-555555555555",
  now: "66666666-7777-4888-9999-000000000000",
};

function ctxStub(sessionId = "pane-1") {
  return {
    tab: { tabId: "t", session: { session_id: sessionId } },
    sessionId,
    appendSystemMsg: vi.fn(),
    setTurnState: vi.fn(),
    setPtyActivity: vi.fn(),
    setStuckTurn: vi.fn(),
    dispatchAuq: vi.fn(),
    turnInProgressRef: { current: false },
  };
}

function clearsSeen(run: () => void): string[] {
  const seen: string[] = [];
  const on = (e: Event) => seen.push((e as CustomEvent<{ sessionId: string }>).detail.sessionId);
  window.addEventListener("lc-clear-view", on);
  try {
    run();
  } finally {
    window.removeEventListener("lc-clear-view", on);
  }
  return seen;
}

afterEach(() => {
  takeLocalClear("pane-1");
  vi.restoreAllMocks();
});

describe("B483 - a /clear from outside the composer", () => {
  it("clears the pane and says a new conversation started, naming both ids", () => {
    const ctx = ctxStub();
    const seen = clearsSeen(() => handleSystemEvent(ctx as unknown as StreamEventContext, CLEARED as never));
    expect(seen).toEqual(["pane-1"]);
    expect(ctx.appendSystemMsg).toHaveBeenCalledTimes(1);
    const text = ctx.appendSystemMsg.mock.calls[0][0] as string;
    expect(text).toContain("new conversation");
    expect(text).toContain("66666666");
    expect(text).toContain("11111111");
    expect(text).not.toMatch(/same id|same transcript/i);
  });

  it("after the composer's own /clear, the tail's switch is not repeated", () => {
    markLocalClear("pane-1");
    const ctx = ctxStub();
    const seen = clearsSeen(() => handleSystemEvent(ctx as unknown as StreamEventContext, CLEARED as never));
    expect(seen).toEqual([]);
    expect(ctx.appendSystemMsg).not.toHaveBeenCalled();
    // the mark is used once: a later clear from a plugin is drawn again
    const again = clearsSeen(() => handleSystemEvent(ctx as unknown as StreamEventContext, CLEARED as never));
    expect(again).toEqual(["pane-1"]);
  });

  it("a composer /clear long ago does not swallow a later outside clear", () => {
    markLocalClear("pane-1", 1_000);
    expect(takeLocalClear("pane-1", 1_000 + LOCAL_CLEAR_WINDOW_MS + 1)).toBe(false);
    markLocalClear("pane-1", 1_000);
    expect(takeLocalClear("pane-1", 1_000 + LOCAL_CLEAR_WINDOW_MS)).toBe(true);
    expect(takeLocalClear("other-pane")).toBe(false);
  });

  it("the notice survives missing ids", () => {
    expect(conversationClearedNotice("", "")).toContain("?");
  });
});
