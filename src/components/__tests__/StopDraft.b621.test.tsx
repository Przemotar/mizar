// @vitest-environment jsdom
//
// B621 (run task 17): what Claude Code never read before his Stop comes back into the box. MEASURED on
// 2.1.332 (lib/stop-draft.ts): a message queued behind a running tool can be absorbed into the stopped
// tool's result and the request carrying it stopped too - in the transcript, never answered. That one,
// Mizar's own held messages, and a queue Claude Code hands back right after the Stop go to the box;
// nothing of his is sent after the Stop.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useState } from "react";

const sendKeys = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ptySendKeys: (...a: unknown[]) => sendKeys(...a),
}));

import { onPopAll, useStopDraft, useTrayStranded } from "@/components/stream-view/use-stop-draft";
import { noteInterrupt } from "@/lib/pane-moments";
import { useQueueStore } from "@/stores/queueStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { useMessageDeliveryStore } from "@/stores/messageDeliveryStore";
import { UNREAD_SETTLE_MS } from "@/lib/stop-draft";
import { __resetQueueLedgerForTests, ledgerEnqueue } from "@/lib/mid-turn-queue";
import type { RenderedMessage } from "@/lib/claude-session";

const S = "s-b621";
const T = "tab-b621";
const inserts: string[] = [];
const onInsert = (e: Event) => inserts.push((e as CustomEvent<{ content: string }>).detail.content);

const mine = (id: string, text: string, over: Partial<RenderedMessage> = {}): RenderedMessage =>
  ({ id, role: "user", contentBlocks: [{ type: "text", text }], timestamp: Date.now(), finalized: true, ...over }) as RenderedMessage;
const reply = (id: string): RenderedMessage =>
  ({ id, role: "assistant", contentBlocks: [{ type: "text", text: "on it" }], timestamp: Date.now(), finalized: true }) as RenderedMessage;

beforeEach(() => {
  vi.useFakeTimers();
  inserts.length = 0;
  window.addEventListener("lc-insert-prompt", onInsert);
  useQueueStore.setState({ byTab: {} });
  useAttachmentsStore.setState({ byTab: {} } as never);
  __resetQueueLedgerForTests();
  sendKeys.mockClear();
});
afterEach(() => {
  window.removeEventListener("lc-insert-prompt", onInsert);
  vi.useRealTimers();
});

function stopHook(initial: RenderedMessage[]) {
  return renderHook(
    ({ running, started }: { running: boolean; started: number }) => {
      const [messages, setMessages] = useState(initial);
      useStopDraft({ tabId: T, sessionId: S, messages, setMessages, turnInProgress: running, turnStartedAt: started });
      return messages;
    },
    { initialProps: { running: true, started: Date.now() - 5000 } },
  );
}

describe("B621 - the turn his Stop ended", () => {
  it("a message absorbed into it and never answered comes back to the box; its bubble says so", () => {
    const h = stopHook([reply("a0"), mine("steer", "after that, check the log", { midTurn: "inserted", attachmentPaths: ["/mock/a.png"] })]);
    noteInterrupt(S, Date.now());
    h.rerender({ running: false, started: Date.now() - 5000 });
    act(() => void vi.advanceTimersByTime(UNREAD_SETTLE_MS + 10));
    expect(inserts).toEqual(["after that, check the log"]);
    expect(useAttachmentsStore.getState().forTab(T).map((a) => a.path)).toEqual(["/mock/a.png"]);
    expect(h.result.current.find((m) => m.id === "steer")?.unreadAtStop).toBe(true);
  });

  it("judged even when the next turn starts at once (Claude Code took a queue as a new turn)", () => {
    const h = stopHook([reply("a0"), mine("steer", "after that, check the log", { midTurn: "inserted" })]);
    noteInterrupt(S, Date.now());
    h.rerender({ running: false, started: Date.now() - 5000 });
    h.rerender({ running: true, started: Date.now() });
    act(() => void vi.advanceTimersByTime(UNREAD_SETTLE_MS + 10));
    expect(inserts).toEqual(["after that, check the log"]);
  });

  it("one the model answered stays where it is", () => {
    const h = stopHook([mine("steer", "after that, check the log", { midTurn: "inserted" }), reply("a1")]);
    noteInterrupt(S, Date.now());
    h.rerender({ running: false, started: Date.now() - 5000 });
    act(() => void vi.advanceTimersByTime(UNREAD_SETTLE_MS + 10));
    expect(inserts).toEqual([]);
  });

  it("a turn that ended by itself gives nothing back", () => {
    const h = stopHook([reply("a0"), mine("steer", "after that, check the log", { midTurn: "inserted" })]);
    noteInterrupt(S, Date.now() - 60_000);
    h.rerender({ running: false, started: Date.now() - 5000 });
    act(() => void vi.advanceTimersByTime(UNREAD_SETTLE_MS + 10));
    expect(inserts).toEqual([]);
  });
});

describe("B621 - his Stop and Mizar's held messages", () => {
  it("they come back to the box as one draft and leave the queue (none goes out as a new turn)", () => {
    stopHook([]);
    useQueueStore.getState().push(T, "then run the tests", S);
    useQueueStore.getState().push(T, "and tag it", S);
    useQueueStore.getState().push(T, "hello", S, undefined, undefined, true); // waits for the start-up question
    act(() => void window.dispatchEvent(new CustomEvent("lc-interrupt-sent", { detail: { sessionId: S } })));
    expect(inserts).toEqual(["then run the tests\n\nand tag it"]);
    expect(useQueueStore.getState().get(T).map((q) => q.text)).toEqual(["hello"]);
  });
});

describe("B621 - a queue Claude Code hands back into its input line (popAll)", () => {
  const queued = () => mine("q1", "look at the second failure", { midTurn: "queued" });

  it("right after his Stop: to the box, the input line emptied, no unsent card", async () => {
    const h = renderHook(() => useState<RenderedMessage[]>([queued()]));
    noteInterrupt(S, Date.now());
    act(() => onPopAll(S, T, "look at the second failure", h.result.current[1]));
    await act(async () => void (await Promise.resolve()));
    expect(h.result.current[0]).toEqual([]);
    expect(inserts).toEqual(["look at the second failure"]);
    expect(sendKeys).toHaveBeenCalled();
  });

  it("with no Stop: the tray lets go and the unsent card takes over (B147, unchanged)", () => {
    const h = renderHook(() => useState<RenderedMessage[]>([queued()]));
    noteInterrupt(S, Date.now() - 60_000);
    useMessageDeliveryStore.setState({ byBubble: { q1: { sessionId: S, text: "look at the second failure", state: "delivered", at: Date.now() } } } as never);
    act(() => onPopAll(S, T, "look at the second failure", h.result.current[1]));
    expect(h.result.current[0].map((m) => m.midTurn)).toEqual([undefined]);
    expect(inserts).toEqual([]);
    expect(useMessageDeliveryStore.getState().byBubble["q1"]?.state).toBe("unsent");
  });
});

describe("B621 - a send stranded in the input line after his Stop", () => {
  it("gets no Enter: it comes back to the box and the line is emptied", () => {
    const words = "and the screenshot of the dialog";
    noteInterrupt(S, Date.now());
    const h = renderHook(() => {
      const [messages, setMessages] = useState<RenderedMessage[]>([mine("st", words, { midTurn: "queued", timestamp: Date.now() - 10_000 })]);
      useTrayStranded({ tabId: T, sessionId: S, messages, setMessages, tuiComposer: words, turnInProgress: false, trayHasQueued: messages.length > 0 });
      return messages;
    });
    act(() => void vi.advanceTimersByTime(1100));
    expect(sendKeys.mock.calls.some((c) => c[1] === "\r")).toBe(false);
    expect(inserts).toEqual([words]);
    expect(h.result.current).toEqual([]);
  });

  it("while the turn still reads as running after his Stop: no Enter, it waits", () => {
    const words = "and the screenshot of the dialog";
    noteInterrupt(S, Date.now());
    const h = renderHook(() => {
      const [messages, setMessages] = useState<RenderedMessage[]>([mine("st3", words, { midTurn: "queued", timestamp: Date.now() - 10_000 })]);
      useTrayStranded({ tabId: T, sessionId: S, messages, setMessages, tuiComposer: words, turnInProgress: true, trayHasQueued: true });
      return messages;
    });
    act(() => void vi.advanceTimersByTime(2100));
    expect(sendKeys.mock.calls.some((c) => c[1] === "\r")).toBe(false);
    expect(inserts).toEqual([]);
    expect(h.result.current).toHaveLength(1);
  });

  it("a message sent after his Stop is his new send: B600's rule, not the box", () => {
    const words = "and the screenshot of the dialog";
    noteInterrupt(S, Date.now() - 8000);
    renderHook(() => {
      const [messages, setMessages] = useState<RenderedMessage[]>([mine("st4", words, { midTurn: "queued", timestamp: Date.now() - 5000 })]);
      useTrayStranded({ tabId: T, sessionId: S, messages, setMessages, tuiComposer: words, turnInProgress: false, trayHasQueued: true });
    });
    expect(inserts).toEqual([]);
    expect(sendKeys.mock.calls.some((c) => c[1] === "\r")).toBe(true);
  });

  it("with no Stop it keeps B600's one Enter", () => {
    const words = "and the screenshot of the dialog";
    noteInterrupt(S, Date.now() - 60_000);
    ledgerEnqueue("other", "x");
    renderHook(() => {
      const [messages, setMessages] = useState<RenderedMessage[]>([mine("st2", words, { midTurn: "queued", timestamp: Date.now() - 10_000 })]);
      useTrayStranded({ tabId: T, sessionId: S, messages, setMessages, tuiComposer: words, turnInProgress: false, trayHasQueued: true });
    });
    expect(sendKeys.mock.calls.some((c) => c[1] === "\r")).toBe(true);
    expect(inserts).toEqual([]);
  });
});
