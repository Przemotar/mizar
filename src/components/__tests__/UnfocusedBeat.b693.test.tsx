// @vitest-environment jsdom
//
// B693 (the user's go 2026-12-03): several working panes, each with records at its own moment, cost a
// drawn frame each. A pane that is not the active one gathers its bulk records and draws them on one
// beat shared by all of them. FAILS BEFORE: every pane drew each record on the next frame.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

const h = vi.hoisted(() => ({
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
  onReply: null as null | ((t: string | null) => void),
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

vi.mock("@/components/terminal/PtyLiveStatus", () => ({
  PtyLiveStatus: (props: { onReply?: (t: string | null) => void }) => {
    h.onReply = props.onReply ?? null;
    return null;
  },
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
import { useTabsStore, type Tab } from "@/stores/tabsStore";

import { __resetDeliveryStoreForTests } from "@/stores/messageDeliveryStore";
import { __resetQueueLedgerForTests } from "@/lib/mid-turn-queue";

const SESSION_ID = "sess-b693";
const TAB: Tab = {
  tabId: "tab-b693",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/mock/work", agent_id: "agent" } as Tab["session"],
};


/** The raw listener: records wait for the frame, as in the app. */
function pushRaw(record: unknown) {
  const cb = h.listeners.get(`claude-stream:${SESSION_ID}`);
  if (!cb) throw new Error("no claude-stream listener");
  cb({ payload: { type: "stdout", line: JSON.stringify(record) } });
}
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


const mount = async (isActive: boolean) => {
  render(<StreamView tab={TAB} isActive={isActive} />);
  await act(async () => { await Promise.resolve(); });
};
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** The beat of a pane he is not in (stream-record-batch.ts). */
const UNFOCUSED_BEAT_MS = 400;

describe("B693: a pane he is not in draws on a slower beat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.listeners.clear();
    __resetDeliveryStoreForTests();
    __resetQueueLedgerForTests();
    useTabsStore.setState({ tabs: [TAB], activeTabId: "another" });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("its records wait for the beat and land together, in order", async () => {
    await mount(false);
    act(() => pushRaw(assistant("a", "alpha")));
    await pass(UNFOCUSED_BEAT_MS / 2);
    act(() => pushRaw(assistant("b", "beta")));
    expect(transcriptText()).not.toContain("alpha");
    await pass(UNFOCUSED_BEAT_MS / 2 + 20); // the beat, then its frame
    expect(transcriptText()).toMatch(/alpha[\s\S]*beta/);
  });

  it("the active pane draws on the next frame, as before", async () => {
    await mount(true);
    act(() => pushRaw(assistant("a", "alpha")));
    await pass(20);
    expect(transcriptText()).toContain("alpha");
  });

  it("a turn's end lands at once; so does everything when he goes into the pane", async () => {
    await mount(false);
    act(() => pushRaw(assistant("a", "alpha")));
    act(() => pushRaw({ type: "result", subtype: "success", duration_ms: 5000 }));
    expect(transcriptText()).toContain("alpha");
    act(() => pushRaw(assistant("b", "beta")));
    expect(transcriptText()).not.toContain("beta");
    act(() => useTabsStore.setState({ activeTabId: TAB.tabId }));
    expect(transcriptText()).toContain("beta");
  });

  it("the reply on the screen never goes before its record is drawn", async () => {
    await mount(false);
    act(() => h.onReply?.("alpha words"));
    act(() => pushRaw(assistant("a", "alpha words")));
    act(() => h.onReply?.("alpha words, more of them")); // it goes on: the beat holds
    expect(transcriptText()).not.toContain("alpha");
    act(() => h.onReply?.(null));
    expect(transcriptText()).toContain("alpha words");
  });
});
