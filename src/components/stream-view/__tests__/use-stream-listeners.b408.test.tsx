// @vitest-environment jsdom
//
// B408 (architecture audit 2026-11-01): the pane's listener effect is keyed on the session and the
// tab's status, but it bound the `handleEvent` of the render that ran it. StreamView rebuilds that
// function (and the context it reads: the tab, its working folder) on every render, so a record
// arriving later was reduced with the values of an old render.

import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, cleanup } from "@testing-library/react";

const h = vi.hoisted(() => ({ stream: null as null | ((e: { payload: unknown }) => void) }));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    if (name.startsWith("claude-stream:")) h.stream = cb;
    return () => {};
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import { useStreamListeners, type UseStreamListenersArgs } from "../use-stream-listeners";
import type { RenderedMessage } from "@/lib/claude-session";
import type { Tab } from "@/stores/tabsStore";

afterEach(cleanup);

const ref = <T,>(current: T) => ({ current });

function args(handleEvent: UseStreamListenersArgs["handleEvent"]): UseStreamListenersArgs {
  const noop = () => {};
  return {
    tab: { tabId: "t-alpha", status: "ready" } as unknown as Tab,
    sessionId: "s-alpha",
    handleEvent,
    appendSystemMsg: noop,
    setMessages: noop,
    setStuckTurn: noop,
    setPtyActivity: noop,
    setLiveReply: noop,
    olderHistoricRef: ref([]),
    partialBuffer: ref(new Map()),
    turnInProgressRef: ref(false),
    isActiveRef: ref(false),
    containerRef: ref(null),
  };
}

describe("B408 the stream listener reduces with the latest render's handler", () => {
  it("a record after a re-render goes to the new handleEvent", async () => {
    const first = vi.fn();
    const latest = vi.fn();
    const { rerender } = renderHook((p: UseStreamListenersArgs) => useStreamListeners(p), {
      initialProps: args(first),
    });
    await vi.waitFor(() => expect(h.stream).not.toBeNull());
    rerender(args(latest));
    h.stream!({ payload: { type: "stdout", line: JSON.stringify({ type: "system", subtype: "alpha" }) } });
    // any other event of the pane applies what the frame batch holds first
    h.stream!({ payload: { type: "stderr", line: "flush" } });
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledWith({ type: "system", subtype: "alpha" });
  });
});

describe("B902 a message the backend gave back", () => {
  it("leaves the tray: it waits nowhere any more", () => {
    let messages = ["a", "b"].map((n) => ({ id: `user-local-${n}`, midTurn: "queued" })) as unknown as RenderedMessage[];
    renderHook(() =>
      useStreamListeners({ ...args(vi.fn()), setMessages: (next) => (messages = typeof next === "function" ? next(messages) : next) }),
    );
    window.dispatchEvent(new CustomEvent("lc-local-send-failed", { detail: { sessionId: "s-alpha", error: "stopped before it was sent", msgId: "b" } }));
    expect(messages.map((m) => m.midTurn)).toEqual(["queued", undefined]);
  });
});
