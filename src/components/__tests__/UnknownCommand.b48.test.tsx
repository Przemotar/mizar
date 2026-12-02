// @vitest-environment jsdom
//
// B48 (owner report 2026-10-02 14:18): a message began with `/` by accident. Claude Code 2.1.287
// read the first word as a command it does not have, wrote `Unknown command: /<word>` and
// `Args from unknown skill: <rest>` (system/informational, level warning), put the text back in
// its own input line and stayed idle - while the pane drew a spinner, the long-turn warning and
// an "unknown" bubble. Owner: behave as Claude Code does.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

const autoWrite = vi.hoisted(() => ({ calls: [] as Array<[string, string]> }));
vi.mock("@/lib/pty-auto-write", () => ({
  ptyClearInputLine: (sessionId: string, reason: string) => {
    autoWrite.calls.push([sessionId, reason]);
    return Promise.resolve();
  },
}));

import { handleSystemEvent, parseUnknownCommand } from "@/components/stream-view/handle-system-event";
import type { StreamEventContext } from "@/components/stream-view/event-context";
import { withTurnOwner } from "@/__tests__/helpers/turn-owner";
import { useMessageDeliveryStore, __resetDeliveryStoreForTests } from "@/stores/messageDeliveryStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { UserTextMessage } from "@/components/claude/messages/UserTextMessage";

// The two records as Claude Code wrote them (neutral words).
const UNKNOWN = { type: "system", subtype: "informational", level: "warning", content: "Unknown command: /How" };
const ARGS = { type: "system", subtype: "informational", level: "warning", content: "Args from unknown skill: does the fit stretch the image" };
const TEXT = "/How does the fit stretch the image\nto the edges?";

beforeEach(() => {
  __resetDeliveryStoreForTests();
  autoWrite.calls = [];
});
afterEach(cleanup);

function ctxStub() {
  return withTurnOwner({
    tab: { tabId: "t", session: { session_id: "s" } },
    sessionId: "s",
    appendSystemMsg: vi.fn(),
    setTurnState: vi.fn(),
    setPtyActivity: vi.fn(),
    setStuckTurn: vi.fn(),
    dispatchAuq: vi.fn(),
    turnInProgressRef: { current: true },
  });
}

describe("B48 - a message that starts with an unknown /command", () => {
  it("reads the command word from Claude Code's record only", () => {
    expect(parseUnknownCommand("Unknown command: /How")).toBe("How");
    expect(parseUnknownCommand("Args from unknown skill: x")).toBeNull();
    expect(parseUnknownCommand(undefined)).toBeNull();
  });

  it("ends the turn, marks the bubble, clears Claude Code's line and hands the text back", () => {
    const endsBefore = usePaneActivityStore.getState().byTab["t"]?.endSeq ?? 0;
    const inserted: Array<{ content: string; tabId?: string }> = [];
    const onInsert = (e: Event) => inserted.push((e as CustomEvent).detail);
    window.addEventListener("lc-insert-prompt", onInsert);
    useMessageDeliveryStore.getState().note("s", "bubble-1", TEXT);
    const ctx = ctxStub();

    handleSystemEvent(ctx as unknown as StreamEventContext, UNKNOWN as never);
    handleSystemEvent(ctx as unknown as StreamEventContext, ARGS as never);
    window.removeEventListener("lc-insert-prompt", onInsert);

    expect(ctx.turnInProgressRef.current).toBe(false);
    expect(ctx.setStuckTurn).toHaveBeenCalledWith(false);
    expect(usePaneActivityStore.getState().byTab["t"]?.endSeq).toBe(endsBefore + 1); // the end announced
    expect(useMessageDeliveryStore.getState().stateOf("bubble-1")).toBe("unknown-command");
    expect(autoWrite.calls).toEqual([["s", "unknown-command-to-input"]]);
    // the text as written, line break kept, into THIS pane's input box
    expect(inserted).toEqual([{ name: "unknown-command", content: TEXT, tabId: "t" }]);
    // Claude Code's own two rows stay, as it shows them
    const rows = ctx.appendSystemMsg.mock.calls.map((c) => String(c[0]));
    expect(rows).toEqual(["ℹ Claude Code: Unknown command: /How", "ℹ Claude Code: Args from unknown skill: does the fit stretch the image"]);
  });

  it("touches nothing when no unconfirmed message of the pane starts with that command", () => {
    useMessageDeliveryStore.getState().note("s", "b-other", "/Howdy partner");
    const ctx = ctxStub();
    handleSystemEvent(ctx as unknown as StreamEventContext, UNKNOWN as never);
    expect(ctx.turnInProgressRef.current).toBe(true);
    expect(autoWrite.calls).toEqual([]);
    expect(useMessageDeliveryStore.getState().stateOf("b-other")).toBe("pending");
  });

  it("the bubble says what happened and where the text is", () => {
    render(<UserTextMessage text={TEXT} deliveryState="unknown-command" />);
    const label = screen.getByTestId("delivery-unknown-command").textContent ?? "";
    expect(label).toContain("the text is back in the input box");
    // B787 (Mac QA, 2.1.334): the command reached Claude Code, which answered it - never "not sent"
    expect(label).toContain("nothing ran");
    expect(label).not.toMatch(/not sent/i);
  });
});
