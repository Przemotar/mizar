// @vitest-environment jsdom
//
// B250 B6 follow-up (QA run C34, 2026-10-19): an Esc 400 ms after a send sent NO interrupt (no
// `interrupt_session` in the audit log), so Claude Code answered in full. The send went out as a
// "mid-turn" one - the pane still read busy from the warm-up turn that had already ended - and a
// mid-turn send never opened a turn, so the Esc found no turn to interrupt. A send into a pane with
// no turn running opens one, whatever the pane's busy flag said.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act, fireEvent } from "@testing-library/react";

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
  Virtuoso: () => <div data-testid="virtuoso-stub" />,
}));

import { invoke } from "@tauri-apps/api/core";
import { StreamView } from "../stream-view/StreamView";
import { turnSignal } from "../stream-view/pane-machine";
import type { Tab } from "@/stores/tabsStore";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;
if (!("scrollTo" in Element.prototype)) {
  (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
}

const T: Tab = {
  tabId: "tab-alpha",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "sess-alpha", working_dir: "/opt/alpha", agent_id: "alpha" } as Tab["session"],
};

const interrupts = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "interrupt_session").length;

// B391: these cases test where an Esc goes; the "Ask first" guard has its own test (EscConfirm.b391).
beforeEach(() => {
  h.listeners.clear();
  window.localStorage.setItem("cl-esc-confirm-v1", "false");
});
afterEach(() => cleanup());

describe("B250 B6 Esc right after a send interrupts", () => {
  it("a send flagged mid-turn into a pane with no turn running still opens a turn", async () => {
    render(
      <div className="lc-pane">
        <StreamView tab={T} isActive />
        <textarea data-testid="composer" />
      </div>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", {
          detail: { sessionId: "sess-alpha", text: "Write the numbers 1 to 200.", msgId: "m1", midTurn: true },
        }),
      );
    });
    vi.mocked(invoke).mockClear();
    fireEvent.keyDown(document.querySelector("[data-testid=composer]")!, { key: "Escape" });
    // B853: Claude Code has shown nothing of the message yet - the stop waits for its first sign
    expect(interrupts()).toBe(0);
    act(() => {
      turnSignal(T.tabId, { kind: "screenStatus", status: { verb: "Crunching", detail: "0s · esc to interrupt", activity: null, activityDetail: null, tip: null }, now: Date.now() });
    });
    expect(interrupts()).toBe(1);
  });

  it("B853: a held stop is dropped when the turn ends before Claude Code shows the message", async () => {
    render(
      <div className="lc-pane">
        <StreamView tab={T} isActive />
        <textarea data-testid="composer" />
      </div>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", { detail: { sessionId: "sess-alpha", text: "hello", msgId: "m2" } }),
      );
    });
    vi.mocked(invoke).mockClear();
    fireEvent.keyDown(document.querySelector("[data-testid=composer]")!, { key: "Escape" });
    act(() => {
      turnSignal(T.tabId, { kind: "externalEnd", how: "stranded", now: Date.now() });
    });
    act(() => {
      turnSignal(T.tabId, { kind: "screenLive", now: Date.now() });
    });
    expect(interrupts()).toBe(0);
  });
});
