// @vitest-environment jsdom
//
// T1811 (owner s848, P0): "an interrupt on one session (project-a) also interrupted the
// other one (project-b)". Transcripts: both logged "[Request interrupted by user]" at
// 2026-09-22T17:51:27.408Z / .412Z. Two real StreamViews, each inside its own `.lc-pane` with a
// composer beside it (as PaneShell lays them out), both mid-turn; Esc goes through the same
// window keydown listener the app uses, and the assertion is on the IPC the backend receives.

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

function tab(id: string): Tab {
  return {
    tabId: `tab-${id}`,
    agentId: id,
    label: id,
    status: "ready",
    overrides: {},
    session: { session_id: `sess-${id}`, working_dir: "/tmp", agent_id: id } as Tab["session"],
  };
}

const A = tab("project-a");
const B = tab("project-b");

async function mountTwoBusyPanes(active: "A" | "B" = "B") {
  render(
    <>
      <div className="lc-pane" data-testid="pane-A">
        <StreamView tab={A} isActive={active === "A"} />
        <textarea data-testid="composer-A" />
      </div>
      <div className="lc-pane" data-testid="pane-B">
        <StreamView tab={B} isActive={active === "B"} />
        <textarea data-testid="composer-B" />
      </div>
      <input data-testid="outside" />
    </>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  // Open a turn in BOTH panes (a local send does that) - both are busy, as in the incident.
  for (const t of [A, B]) {
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", { detail: { sessionId: t.session!.session_id, text: "go" } }),
      );
      turnSignal(t.tabId, { kind: "screenLive", now: Date.now() }); // B853: Claude Code works on it
    });
  }
  vi.mocked(invoke).mockClear();
}

function interruptedSessions(): string[] {
  return vi
    .mocked(invoke)
    .mock.calls.filter(([cmd]) => cmd === "interrupt_session")
    .map(([, args]) => (args as { sessionId: string }).sessionId);
}

// B391: these cases test where an Esc goes; the "Ask first" guard has its own test (EscConfirm.b391).
beforeEach(() => {
  h.listeners.clear();
  window.localStorage.setItem("cl-esc-confirm-v1", "false");
});
afterEach(() => cleanup());

describe("T1811 - an interrupt reaches exactly the session it was aimed at", () => {
  it("Esc in pane A's composer interrupts A and never B", async () => {
    await mountTwoBusyPanes("B");
    const composerA = document.querySelector<HTMLTextAreaElement>("[data-testid=composer-A]")!;
    fireEvent.keyDown(composerA, { key: "Escape" });
    expect(interruptedSessions()).toEqual(["sess-project-a"]);
  });

  it("Esc in pane B's composer interrupts B and never A", async () => {
    await mountTwoBusyPanes("A");
    const composerB = document.querySelector<HTMLTextAreaElement>("[data-testid=composer-B]")!;
    fireEvent.keyDown(composerB, { key: "Escape" });
    expect(interruptedSessions()).toEqual(["sess-project-b"]);
  });

  it("Esc with nothing focused goes to the one active pane only", async () => {
    await mountTwoBusyPanes("A");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(interruptedSessions()).toEqual(["sess-project-a"]);
  });

  // B250 A9 (QA run C14): Esc on a question card is the card's decline, never an interrupt.
  // The QA re-run: the card has no Esc handler of its own, so the key must still reach Claude Code
  // (one Esc, which it records as a decline) - only the interrupt's row and rewind watch stay out.
  it("Esc while the pane shows a question card sends Claude Code's Esc, with no 'Interrupt sent' row", async () => {
    await mountTwoBusyPanes("A");
    const { usePaneActivityStore } = await import("@/stores/paneActivityStore");
    usePaneActivityStore.getState().setMenuOpen(A.tabId, true);
    const rewindWatch = vi.fn();
    window.addEventListener("lc-interrupt-sent", rewindWatch);
    try {
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(interruptedSessions()).toEqual(["sess-project-a"]);
      await act(async () => {
        await Promise.resolve();
      });
      expect(rewindWatch).not.toHaveBeenCalled();
      expect(document.body.textContent).not.toContain("Interrupt sent");
    } finally {
      window.removeEventListener("lc-interrupt-sent", rewindWatch);
      usePaneActivityStore.getState().setMenuOpen(A.tabId, false);
    }
  });

  it("Esc in a field outside every pane interrupts nothing", async () => {
    await mountTwoBusyPanes("A");
    const outside = document.querySelector<HTMLInputElement>("[data-testid=outside]")!;
    fireEvent.keyDown(outside, { key: "Escape" });
    expect(interruptedSessions()).toEqual([]);
  });

  it("an Esc another handler already consumed (a popover closing) is not an interrupt", async () => {
    await mountTwoBusyPanes("A");
    const composerA = document.querySelector<HTMLTextAreaElement>("[data-testid=composer-A]")!;
    composerA.addEventListener("keydown", (e) => e.preventDefault());
    fireEvent.keyDown(composerA, { key: "Escape" });
    expect(interruptedSessions()).toEqual([]);
  });
});
