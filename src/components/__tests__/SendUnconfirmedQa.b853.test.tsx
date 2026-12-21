// @vitest-environment jsdom
//
// B853, QA re-run on Claude Code 2.1.332 (integration build):
// - C42: a second message sent while the first was still unconfirmed went as a plain bubble and was
//   drawn above the first reply for good (Claude Code: W1 / ok1 / W2 / W3 / ok2 ok3; Mizar: W1 / W2
//   / ok1 / W3 ...). The composer now sends it the mid-turn way: it waits in the tray and lands
//   where Claude Code takes it.
// - C34: an Esc right after a send must never take the bubble of a message Claude Code took (the
//   run's missing bubble was the list's virtualization - a 200-line reply pushed it past the 3000 px
//   overscan - and the Esc opened the Ask-first card; these pin that no B853 path removes it).

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";

const h = vi.hoisted(() => ({
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (e: { payload: unknown }) => void) => {
    h.listeners.set(name, cb);
    return Promise.resolve(() => h.listeners.delete(name));
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd === "read_claude_md_size") return Promise.resolve(0);
    if (cmd === "list_slash_commands") return Promise.resolve([]);
    return Promise.resolve(null);
  }),
}));

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readResumeTranscript: vi.fn(async () => []),
  backfillObservabilityFromTranscript: vi.fn(async () => undefined),
  ptySendKeys: vi.fn(async () => undefined),
}));

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent, context }: {
    data?: unknown[];
    itemContent?: (i: number, d: unknown, ctx: unknown) => unknown;
    context?: unknown;
  }) => (
    <div data-testid="virtuoso-stub">
      {(data ?? []).map((d, i) => (
        <div key={i}>{itemContent?.(i, d, context) as React.ReactNode}</div>
      ))}
    </div>
  ),
}));

import { StreamView } from "../stream-view/StreamView";
import type { Tab } from "@/stores/tabsStore";
import { __resetDeliveryStoreForTests } from "@/stores/messageDeliveryStore";
import { __resetQueueLedgerForTests } from "@/lib/mid-turn-queue";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { SEND_STOP_MS } from "@/lib/session-machine";
import { paneTurnState, turnSignal } from "../stream-view/pane-machine";
import { flushingStreamListener } from "@/__tests__/helpers/stream-records";
import { invoke } from "@tauri-apps/api/core";

const SESSION_ID = "sess-b853q";
const TAB: Tab = {
  tabId: "tab-b853q",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/tmp", agent_id: "agent" } as Tab["session"],
};

function push(record: unknown) {
  const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`));
  if (!cb) throw new Error("no claude-stream listener");
  act(() => cb({ payload: { type: "stdout", line: JSON.stringify({ sessionId: SESSION_ID, ...(record as object) }) } }));
}
const user = (text: string) => ({ type: "user", timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "text", text }] } });
const assistant = (id: string, text: string) => ({ type: "assistant", timestamp: new Date().toISOString(), message: { id, role: "assistant", content: [{ type: "text", text }] } });
const result = () => ({ type: "result", subtype: "success", result: "done", duration_ms: 5000 });
const localSend = (text: string, msgId: string, midTurn = false) =>
  act(() => {
    window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: SESSION_ID, text, attachmentPaths: [], msgId, midTurn } }));
  });
const transcriptText = () => screen.getByTestId("transcript").textContent ?? "";
const interrupts = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "interrupt_session").length;

async function mount() {
  render(
    <div className="lc-pane">
      <StreamView tab={TAB} isActive />
      <textarea data-testid="composer" />
    </div>,
  );
  await act(async () => {
    await Promise.resolve();
  });
}

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;
if (!("scrollTo" in Element.prototype)) {
  (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
}

beforeEach(() => {
  h.listeners.clear();
  __resetDeliveryStoreForTests();
  __resetQueueLedgerForTests();
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  window.localStorage.setItem("cl-esc-confirm-v1", "false");
});
afterEach(() => cleanup());

describe("B853 QA re-run C42 - a send while the first is unconfirmed", () => {
  it("THE CASE: the second message waits in the tray and lands after the first reply, as Claude Code took it", async () => {
    await mount();
    localSend("Warm-up 1: reply with ok1.", "w1");
    expect(usePaneActivityStore.getState().byTab[TAB.tabId]?.sendUnconfirmed).toBe(true);
    // the composer sends it the mid-turn way now (SendUnconfirmed.b853)
    localSend("Warm-up 2: reply with ok2.", "w2", true);
    expect(transcriptText()).not.toContain("Warm-up 2");
    expect(screen.getByTestId("tray-cc-item").textContent).toContain("Warm-up 2");
    // Claude Code: W1 as a turn, W2 queued, ok1, the end, then W2 as the next turn
    push(user("Warm-up 1: reply with ok1."));
    push({ type: "queue-operation", operation: "enqueue", content: "Warm-up 2: reply with ok2." });
    push(assistant("a1", "ok1"));
    push(result());
    push({ type: "queue-operation", operation: "dequeue" });
    push(user("Warm-up 2: reply with ok2."));
    push(assistant("a2", "ok2"));
    push(result());
    const t = transcriptText();
    expect(t.indexOf("Warm-up 1")).toBeGreaterThanOrEqual(0);
    expect(t.indexOf("ok1")).toBeGreaterThan(t.indexOf("Warm-up 1"));
    expect(t.indexOf("Warm-up 2")).toBeGreaterThan(t.indexOf("ok1"));
    expect(t.indexOf("ok2")).toBeGreaterThan(t.indexOf("Warm-up 2"));
    expect(screen.queryByTestId("tray-cc-item")).toBeNull();
  });
});

describe("B853 QA re-run C34 - an Esc right after a send keeps the bubble of a message Claude Code took", () => {
  const esc = () => fireEvent.keyDown(document.querySelector("[data-testid=composer]")!, { key: "Escape" });

  it("a held stop released by Claude Code's record: the bubble stays, the stop goes", async () => {
    await mount();
    localSend("Write the numbers 1 to 200, one per line.", "c34");
    vi.mocked(invoke).mockClear();
    esc();
    expect(usePaneActivityStore.getState().byTab[TAB.tabId]?.sendStopAt).toBeGreaterThan(0);
    push(user("Write the numbers 1 to 200, one per line."));
    await act(async () => {
      await Promise.resolve();
    });
    expect(interrupts()).toBe(1);
    push(assistant("n1", "1\n2\n3"));
    expect(transcriptText()).toContain("Write the numbers 1 to 200");
  });

  it("a held stop that ends the turn locally (no sign) keeps the bubble too", async () => {
    await mount();
    localSend("Write the numbers 1 to 200, one per line.", "c34b");
    esc();
    // B877: what the backend has not written yet is stopped there, before it is sent
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("stop_held_sends", { sessionId: SESSION_ID });
    act(() => {
      turnSignal(TAB.tabId, { kind: "tick", now: Date.now() + SEND_STOP_MS });
    });
    expect(paneTurnState(TAB.tabId).inProgress).toBe(false);
    expect(transcriptText()).toContain("Write the numbers 1 to 200");
    // Claude Code answering after all: still one bubble, above its reply - and B877: his stop reaches it, once
    vi.mocked(invoke).mockClear();
    push(user("Write the numbers 1 to 200, one per line."));
    push(assistant("n2", "Here they are."));
    await act(async () => {
      turnSignal(TAB.tabId, { kind: "screenStatus", now: Date.now(), status: { verb: "Crunching", detail: "1s · esc to interrupt", activity: null, activityDetail: null, tip: null } });
    });
    expect(interrupts()).toBe(1);
    const t = transcriptText();
    expect(t.match(/Write the numbers 1 to 200/g)).toHaveLength(1);
    expect(t.indexOf("Write the numbers 1 to 200")).toBeLessThan(t.indexOf("Here they are."));
  });
});
