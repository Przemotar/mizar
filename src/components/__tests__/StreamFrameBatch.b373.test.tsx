// @vitest-environment jsdom
//
// B373: the records one frame brings are ONE React commit of the pane (each was its own commit, and
// each commit its own style / layout / paint, ~10 ms of main thread in a busy run). Order stays the
// arrival order; a turn's end and his own sent bubble are not held for the frame.

import { Profiler } from "react";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

const h = vi.hoisted(() => ({
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
  /** The interrupt's round trip, held open by a test. */
  interruptDone: null as null | (() => void),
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
    if (cmd === "interrupt_session") return new Promise<null>((r) => { h.interruptDone = () => r(null); });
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
import { turnSignal } from "../stream-view/pane-machine";
import type { Tab } from "@/stores/tabsStore";
import { __resetDeliveryStoreForTests } from "@/stores/messageDeliveryStore";
import { __resetQueueLedgerForTests } from "@/lib/mid-turn-queue";

const SESSION_ID = "sess-b373";
const TAB: Tab = {
  tabId: "tab-b373",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/mock/work", agent_id: "agent" } as Tab["session"],
};

let commits = 0;
async function mount() {
  render(
    <Profiler id="pane" onRender={() => { commits++; }}>
      <StreamView tab={TAB} />
    </Profiler>,
  );
  await act(async () => {
    await Promise.resolve();
  });
}
/** The raw listener: records wait for the frame, as in the app. */
function pushRaw(record: unknown) {
  const cb = h.listeners.get(`claude-stream:${SESSION_ID}`);
  if (!cb) throw new Error("no claude-stream listener");
  cb({ payload: { type: "stdout", line: JSON.stringify(record) } });
}
const nextFrame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
const assistant = (id: string, text: string) => ({
  type: "assistant",
  message: { id, role: "assistant", content: [{ type: "text", text }] },
});
const transcriptText = () => screen.getByTestId("transcript").textContent ?? "";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;
if (!("scrollTo" in Element.prototype)) {
  (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
}

// B391: the interrupt row is under test, not the "Ask first" guard (EscConfirm.b391).
beforeEach(() => {
  window.localStorage.setItem("cl-esc-confirm-v1", "false");
  h.listeners.clear();
  __resetDeliveryStoreForTests();
  __resetQueueLedgerForTests();
  commits = 0;
  h.interruptDone = null;
});
afterEach(() => cleanup());

describe("B373 - a frame's records are one commit", () => {
  it("five records in one frame cost the commits of one, and land in arrival order", async () => {
    await mount();
    // one record, settled
    act(() => pushRaw(assistant("a0", "zero")));
    await nextFrame();
    await nextFrame();
    const before1 = commits;
    act(() => pushRaw(assistant("a1", "one")));
    await nextFrame();
    await nextFrame();
    const perOne = commits - before1;
    // five records, one frame; each arrives in its own task (its own act), as Tauri delivers them
    const before5 = commits;
    for (const [id, text] of [["b1", "alpha"], ["b2", "beta"], ["b3", "gamma"], ["b4", "delta"], ["b5", "epsilon"]]) {
      act(() => pushRaw(assistant(id!, text!)));
    }
    expect(transcriptText()).not.toContain("alpha"); // nothing before the frame
    await nextFrame();
    await nextFrame();
    const perFive = commits - before5;
    expect(perOne).toBeGreaterThan(0);
    expect(perFive).toBe(perOne);
    const t = transcriptText();
    const order = ["alpha", "beta", "gamma", "delta", "epsilon"].map((w) => t.indexOf(w));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("a turn's end lands at once, after the records queued before it", async () => {
    await mount();
    act(() => pushRaw(assistant("c1", "closing words")));
    act(() => pushRaw({ type: "result", subtype: "success", duration_ms: 5000 }));
    // no frame waited for
    const t = transcriptText();
    expect(t).toContain("closing words");
    expect(t).toMatch(/for 5s/);
    expect(t.indexOf("closing words")).toBeLessThan(t.search(/for 5s/));
  });

  it("his sent bubble is drawn at once, after a record that came before it", async () => {
    await mount();
    act(() => pushRaw(assistant("d1", "earlier reply")));
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", { detail: { sessionId: SESSION_ID, text: "my next question", msgId: "m1" } }),
      );
    });
    const t = transcriptText();
    expect(t).toContain("my next question");
    expect(t.indexOf("earlier reply")).toBeGreaterThanOrEqual(0);
    expect(t.indexOf("earlier reply")).toBeLessThan(t.indexOf("my next question"));
  });

  it("a record that arrives during the interrupt's round trip lands above the 'Interrupt sent' row", async () => {
    await mount();
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", { detail: { sessionId: SESSION_ID, text: "do the long thing", msgId: "m2" } }),
      );
      turnSignal(TAB.tabId, { kind: "screenLive", now: Date.now() }); // B853: Claude Code works on it
    });
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(h.interruptDone).not.toBeNull(); // the Esc went to Claude Code
    // the record comes in while the interrupt is on its way, and waits for its frame
    act(() => pushRaw(assistant("e1", "a reply already on its way")));
    // the round trip returns before any frame: the row must not overtake the record
    await act(async () => {
      h.interruptDone!();
      await Promise.resolve();
      await Promise.resolve();
    });
    const t = transcriptText();
    const row = t.indexOf("Interrupt sent");
    expect(row).toBeGreaterThan(0);
    expect(t.indexOf("a reply already on its way")).toBeGreaterThanOrEqual(0);
    expect(t.indexOf("a reply already on its way")).toBeLessThan(row);
  });
});
