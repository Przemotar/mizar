// @vitest-environment jsdom
//
// B215 (owner report 2026-10-16 21:54): sent, Esc to cancel, edited, sent again - Claude Code got the
// old and the new text glued together. MEASURED on Claude Code 2.1.302: an Esc before any reply
// rewinds the turn and puts the text back into Claude Code's input line. The launcher now takes it
// back into its own box, empties that line, and ends the turn.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import type { RenderedMessage } from "@/lib/claude-session";

const sent: { keys: string; reason: string }[] = [];
vi.mock("@/lib/tauri", () => ({
  ptySendKeys: vi.fn(async (_sid: string, keys: string, reason: string) => {
    sent.push({ keys, reason });
  }),
}));

import { registerScreenReader } from "@/lib/pty-screen-registry";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import {
  INTERRUPT_PENDING_TEXT,
  INTERRUPT_RESTORED_TEXT,
  restoredAfterInterrupt,
  withdrawRewoundSend,
  lastLocalSend,
} from "@/lib/interrupt-restore";
import { useInterruptRestore } from "@/components/stream-view/use-interrupt-restore";
import { paneTurnState, registerPaneTurn, turnSignal } from "@/components/stream-view/pane-machine";

const RULE = "─".repeat(60);
const MSG = "Write the numbers from 1 to 300, one per line.";
const screen = (typed: string) => ({ lines: ["", RULE, `❯ ${typed}`, RULE, "  ⏵⏵ bypass permissions on"], dimRows: [false, false, false, false, false] });
const user = (id: string, text: string): RenderedMessage => ({ id, role: "user", contentBlocks: [{ type: "text", text }], timestamp: 1, finalized: true });
const sys = (text: string): RenderedMessage => ({ id: `sys-${text.length}`, role: "system", contentBlocks: [{ type: "system", text }], timestamp: 2, finalized: true });

describe("B215: the text Claude Code puts back after an Esc", () => {
  it("matches the last send whatever the screen's wrapping did to its spaces", () => {
    expect(restoredAfterInterrupt("Write the numbers from 1 to 300,\none per line.", MSG)).toBe(MSG);
    expect(restoredAfterInterrupt("", MSG)).toBeNull();
    expect(restoredAfterInterrupt("something he typed in the terminal", MSG)).toBeNull();
    // more came back than the message (an earlier line): all of it goes to the box
    expect(restoredAfterInterrupt(`draft ${MSG}`, MSG)).toBe(`draft ${MSG}`);
  });

  it("the rewound bubble and the pending note leave the view; nothing else does", () => {
    const msgs = [user("user-local-a", "earlier"), user("user-local-b", MSG), sys(INTERRUPT_PENDING_TEXT)];
    expect(lastLocalSend(msgs)?.id).toBe("user-local-b");
    expect(withdrawRewoundSend(msgs, "user-local-b").map((m) => m.id)).toEqual(["user-local-a"]);
  });
});

describe("B215: useInterruptRestore", () => {
  let typed = "";
  let unregister: () => void = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    sent.length = 0;
    typed = "";
    unregister = registerScreenReader("s1", () => screen(typed));
  });
  afterEach(() => {
    unregister();
    usePaneActivityStore.setState({ byTab: {} });
    vi.useRealTimers();
  });

  const setup = (sentAt = 1, over: Partial<RenderedMessage> = {}) => {
    let messages: RenderedMessage[] = [{ ...user("user-local-b", MSG), timestamp: sentAt, ...over }, sys(INTERRUPT_PENDING_TEXT)];
    const setMessages = vi.fn((f: RenderedMessage[] | ((p: RenderedMessage[]) => RenderedMessage[])) => {
      messages = typeof f === "function" ? f(messages) : f;
    });
    const appendSystemMsg = vi.fn();
    const setTurnState = vi.fn();
    const inserted: string[] = [];
    const onInsert = (e: Event) => inserted.push((e as CustomEvent<{ content: string }>).detail.content);
    window.addEventListener("lc-insert-prompt", onInsert);
    // the pane's turn owner holds the turn: a send, then the Esc's interrupt (B410 stage 2)
    const refs = { turnInProgressRef: { current: false } };
    registerPaneTurn("t1", { ...refs, turnStartedAtRef: { current: null }, setTurnState, setSpinnerPhase: vi.fn(), setStuckTurn: vi.fn(), setPtyActivity: vi.fn(), dispatchAuq: vi.fn() });
    turnSignal("t1", { kind: "localSend", now: Date.now() });
    turnSignal("t1", { kind: "interrupt", now: Date.now() });
    const hook = renderHook(() =>
      useInterruptRestore({
        tabId: "t1",
        sessionId: "s1",
        messages,
        setMessages: setMessages as never,
        appendSystemMsg,
        setPtyActivity: vi.fn(),
        setStuckTurn: vi.fn(),
      }),
    );
    return { get messages() { return messages; }, appendSystemMsg, setTurnState, inserted, refs, done: () => { hook.unmount(); window.removeEventListener("lc-insert-prompt", onInsert); } };
  };

  it("the message comes back to the box, Claude Code's line is emptied and the turn ends", async () => {
    const h = setup();
    window.dispatchEvent(new CustomEvent("lc-interrupt-sent", { detail: { sessionId: "s1" } }));
    typed = MSG; // Claude Code rewound: the text is back in its input line
    await vi.advanceTimersByTimeAsync(400);
    expect(h.inserted).toEqual([MSG]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.reason).toBe("interrupt-to-input");
    expect(sent[0]!.keys.startsWith("\x7f")).toBe(true); // B202's whole-input clear, never Ctrl+C
    expect(sent[0]!.keys).not.toContain("\x03");
    expect(h.refs.turnInProgressRef.current).toBe(false);
    expect(paneTurnState("t1").interruptPending).toBe(false);
    expect(h.messages).toEqual([]);
    expect(h.appendSystemMsg).toHaveBeenCalledWith(INTERRUPT_RESTORED_TEXT);
    h.done();
  });

  // The night of 31.12, 3 of 3 on Claude Code 2.1.358: an Esc 0.8 s after the send. The rewind was drawn
  // before the first look at the line, so it was never seen empty, and the send was under a second old.
  it("an Esc within a second of the send, the text back at once: Claude Code had taken it, so it is a rewind", async () => {
    vi.setSystemTime(10_000);
    const h = setup(10_000);
    usePaneActivityStore.setState({ byTab: { t1: { lastActivityTs: 10_500, lastEndTurnTs: 0, lastUserInputTs: 10_000, sendTakenAt: 10_500 } } });
    vi.setSystemTime(10_800);
    typed = MSG;
    window.dispatchEvent(new CustomEvent("lc-interrupt-sent", { detail: { sessionId: "s1" } }));
    await vi.advanceTimersByTimeAsync(400);
    expect(h.inserted).toEqual([MSG]);
    expect(h.messages).toEqual([]);
    h.done();
  });

  it("the same Esc with only an earlier message taken: our text may still wait for its Enter", async () => {
    vi.setSystemTime(10_000);
    const h = setup(10_000);
    usePaneActivityStore.setState({ byTab: { t1: { lastActivityTs: 9_000, lastEndTurnTs: 0, lastUserInputTs: 10_000, sendTakenAt: 9_000 } } });
    vi.setSystemTime(10_800);
    typed = MSG;
    window.dispatchEvent(new CustomEvent("lc-interrupt-sent", { detail: { sessionId: "s1" } }));
    await vi.advanceTimersByTimeAsync(3500);
    expect(h.inserted).toEqual([]);
    h.done();
  });

  it("a message sent into the turn of one just taken: that sign was not its own", async () => {
    vi.setSystemTime(10_000);
    const h = setup(10_000, { midTurn: "queued" });
    usePaneActivityStore.setState({ byTab: { t1: { lastActivityTs: 10_500, lastEndTurnTs: 0, lastUserInputTs: 10_000, sendTakenAt: 10_500 } } });
    vi.setSystemTime(10_800);
    typed = MSG;
    window.dispatchEvent(new CustomEvent("lc-interrupt-sent", { detail: { sessionId: "s1" } }));
    await vi.advanceTimersByTimeAsync(3500);
    expect(h.inserted).toEqual([]);
    h.done();
  });

  it("a reply had started (nothing comes back): the line is left alone", async () => {
    const h = setup();
    window.dispatchEvent(new CustomEvent("lc-interrupt-sent", { detail: { sessionId: "s1" } }));
    await vi.advanceTimersByTimeAsync(3500);
    expect(h.inserted).toEqual([]);
    expect(sent).toHaveLength(0);
    expect(paneTurnState("t1").interruptPending).toBe(true); // the old watchdog still owns this case
    h.done();
  });
});
