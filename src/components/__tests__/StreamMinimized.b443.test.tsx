// @vitest-environment jsdom
//
// B443: minimized (WebView2 keeps the page visible and drawing), a pane's bulk records gather on a
// slow timer instead of every frame; a turn's end still lands at once - with the records before it -
// and marks the pane (lastEndTurnTs: the attention state and the toast come from it); restore applies
// what waits in one pass.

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
import type { Tab } from "@/stores/tabsStore";
import { __resetDeliveryStoreForTests } from "@/stores/messageDeliveryStore";
import { __resetQueueLedgerForTests } from "@/lib/mid-turn-queue";
import { setWindowMinimized, __resetAppHiddenForTests } from "@/lib/app-hidden";
import { usePaneActivityStore } from "@/stores/paneActivityStore";

const SESSION_ID = "sess-b443";
const TAB: Tab = {
  tabId: "tab-b443",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/mock/work", agent_id: "agent" } as Tab["session"],
};

async function mount() {
  render(<StreamView tab={TAB} />);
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

beforeEach(() => {
  window.localStorage.setItem("cl-esc-confirm-v1", "false");
  h.listeners.clear();
  __resetDeliveryStoreForTests();
  __resetQueueLedgerForTests();
  __resetAppHiddenForTests();
});
afterEach(() => {
  cleanup();
  __resetAppHiddenForTests();
});

const endTurnAt = () => usePaneActivityStore.getState().byTab[TAB.tabId]?.lastEndTurnTs ?? 0;

describe("B443 - a minimized window", () => {
  it("THE CASE: a pane that finishes while minimized lands its turn end at once and is marked", async () => {
    await mount();
    act(() => setWindowMinimized(true));
    act(() => pushRaw(assistant("m1", "work while minimized")));
    await nextFrame();
    await nextFrame();
    expect(transcriptText()).not.toContain("work while minimized"); // the frames no longer apply it
    const before = endTurnAt();
    act(() => pushRaw({ type: "result", subtype: "success", duration_ms: 7000 }));
    const t = transcriptText();
    expect(t).toContain("work while minimized");
    expect(t).toMatch(/for 7s/);
    expect(t.indexOf("work while minimized")).toBeLessThan(t.search(/for 7s/));
    expect(endTurnAt()).toBeGreaterThan(before); // busy -> ready: the mark and the notification
  });

  it("restore applies what gathered at once, in arrival order", async () => {
    await mount();
    act(() => setWindowMinimized(true));
    act(() => pushRaw(assistant("r1", "first gathered")));
    act(() => pushRaw(assistant("r2", "second gathered")));
    expect(transcriptText()).not.toContain("first gathered");
    act(() => setWindowMinimized(false));
    const t = transcriptText();
    expect(t.indexOf("first gathered")).toBeGreaterThanOrEqual(0);
    expect(t.indexOf("first gathered")).toBeLessThan(t.indexOf("second gathered"));
  });

  it("while minimized the slow timer still applies the records after about a second", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await mount();
      act(() => setWindowMinimized(true));
      act(() => pushRaw(assistant("s1", "slow but sure")));
      expect(transcriptText()).not.toContain("slow but sure");
      act(() => void vi.advanceTimersByTime(1100)); // the beat, then a frame or its 100 ms backup (B693)
      expect(transcriptText()).toContain("slow but sure");
    } finally {
      vi.useRealTimers();
    }
  });
});
