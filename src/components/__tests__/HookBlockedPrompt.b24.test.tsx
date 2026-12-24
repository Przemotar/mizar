// @vitest-environment jsdom
//
// B24 (owner report 2026-09-29): a UserPromptSubmit hook refused the message. Claude Code wrote one
// record (2.1.284: system/informational, level "warning", preventContinuation true) and went back
// to its prompt, while the pane spun "Running..." forever, the bubble said "unknown", and the hook's
// reason was cut mid-word at 300 characters.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
const autoWrite = vi.hoisted(() => ({ calls: [] as Array<[string, string]> }));
vi.mock("@/lib/pty-auto-write", () => ({
  ptyClearInputLine: (sessionId: string, reason: string) => {
    autoWrite.calls.push([sessionId, reason]);
    return Promise.resolve();
  },
}));


import { handleSystemEvent, isPromptBlockedByHook } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import { withTurnOwner } from "@/__tests__/helpers/turn-owner";
import { useMessageDeliveryStore, __resetDeliveryStoreForTests } from "@/stores/messageDeliveryStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { UserTextMessage } from "@/components/claude/messages/UserTextMessage";

// The record's shape as measured; the hook's own text is replaced by a long neutral reason.
const REASON = "LOCK: another live session holds this project. Use that session, or wait 5 minutes after it goes quiet and this one takes over. ".repeat(4);
const BLOCKED = {
  type: "system",
  subtype: "informational",
  level: "warning",
  preventContinuation: true,
  content: `UserPromptSubmit operation blocked by hook:\n[python3 "/opt/hooks/lock-guard.py"]: ${REASON}\n\nOriginal prompt: hello`,
};

beforeEach(() => {
  autoWrite.calls = [];
  __resetDeliveryStoreForTests();
});
afterEach(cleanup);

function ctxStub() {
  const turnInProgressRef = { current: true };
  const ctx = {
    tab: { tabId: "t", session: { session_id: "s" } },
    sessionId: "s",
    appendSystemMsg: vi.fn(),
    setTurnState: vi.fn(),
    setPtyActivity: vi.fn(),
    setStuckTurn: vi.fn(),
    dispatchAuq: vi.fn(),
    turnInProgressRef,
  };
  return withTurnOwner(ctx);
}

describe("B24 - a prompt a hook blocked", () => {
  it("is recognised only when both markers agree", () => {
    expect(isPromptBlockedByHook(BLOCKED)).toBe(true);
    expect(isPromptBlockedByHook({ ...BLOCKED, preventContinuation: false })).toBe(false);
    expect(isPromptBlockedByHook({ preventContinuation: true, content: "Backgrounding after the current tool finishes" })).toBe(false);
  });

  it("ends the turn, shows the hook's reason whole, and marks the unconfirmed message blocked", () => {
    const endsBefore = usePaneActivityStore.getState().byTab["t"]?.endSeq ?? 0;
    useMessageDeliveryStore.getState().note("s", "bubble-1", "hello");
    const ctx = ctxStub();
    handleSystemEvent(ctx as unknown as StreamEventContext, BLOCKED as never);

    expect(ctx.turnInProgressRef.current).toBe(false);
    expect(ctx.setTurnState).toHaveBeenCalled();
    expect(ctx.setStuckTurn).toHaveBeenCalledWith(false);
    expect(usePaneActivityStore.getState().byTab["t"]?.endSeq).toBe(endsBefore + 1); // the end announced
    const shown = String(ctx.appendSystemMsg.mock.calls[0]![0]);
    expect(shown).toContain("a hook blocked this message");
    expect(shown).toContain(REASON.trim()); // whole, not cut at 300 characters
    expect(useMessageDeliveryStore.getState().stateOf("bubble-1")).toBe("blocked");
  });

  it("hands the text back to the box and empties Claude Code's own line, where 2.1.358 puts it", () => {
    const inserted: unknown[] = [];
    const onInsert = (e: Event) => inserted.push((e as CustomEvent).detail);
    window.addEventListener("lc-insert-prompt", onInsert);
    useMessageDeliveryStore.getState().note("s", "bubble-1", "hello");
    handleSystemEvent(ctxStub() as unknown as StreamEventContext, BLOCKED as never);
    window.removeEventListener("lc-insert-prompt", onInsert);
    expect(inserted).toEqual([{ name: "hook-blocked", content: "hello", tabId: "t" }]);
    expect(autoWrite.calls).toEqual([["s", "hook-blocked-to-input"]]);
  });

  it("the bubble says it was not sent", () => {
    render(<UserTextMessage text="hello" deliveryState="blocked" />);
    expect(screen.getByTestId("delivery-blocked").textContent).toContain("not sent - blocked by a hook");
  });

  it("a message Claude Code already confirmed is not re-labelled", () => {
    useMessageDeliveryStore.getState().note("s", "b-ok", "earlier");
    useMessageDeliveryStore.getState().confirm("s", "earlier");
    useMessageDeliveryStore.getState().markBlocked("s");
    expect(useMessageDeliveryStore.getState().stateOf("b-ok")).toBe("delivered");
  });
});
