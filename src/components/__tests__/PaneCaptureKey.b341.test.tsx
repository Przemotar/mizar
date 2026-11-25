// @vitest-environment jsdom
// B341 (3): Ctrl+Shift+B wrote one PTY capture PER PANE (every pane listens on window), so a
// newest-capture read (qa-run's ccScreen) could take the wrong pane. The key now belongs to the
// pane it was pressed in; with nothing focused, to the active pane; a raw terminal's own.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { useState } from "react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.reject(new Error("no tauri"))) }));

import { usePaneDiagnostics, captureKeyTargetsPane } from "../stream-view/use-pane-diagnostics";
import { notePaneInteraction } from "@/lib/report-events";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

afterEach(cleanup);

function Pane({ tabId, sessionId }: { tabId: string; sessionId: string }) {
  const [, setBlind] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [, setSize] = useState<number | null>(null);
  usePaneDiagnostics({
    tab: { tabId, agentId: "alpha" } as unknown as Tab,
    turnState: { inProgress: false } as never,
    messages: [],
    sessionId,
    setTranscriptBlind: setBlind,
    setCaptureToast: setToast,
    setClaudeMdSize: setSize,
  });
  // PaneShell's onPointerDownCapture (B59): a press anywhere in the pane notes it.
  return (
    <div className="lc-pane" data-pane-tab={tabId} onPointerDownCapture={() => notePaneInteraction(tabId)}>
      <div data-testid={`transcript-${tabId}`}>a reply</div>
      <textarea data-testid={`composer-${tabId}`} />
      {toast && <span data-testid={`toast-${tabId}`}>{toast}</span>}
    </div>
  );
}

function twoPanes(active: "a" | "b") {
  // No pane pressed yet (an id no pane carries); the active one is "the last one opened".
  notePaneInteraction("none");
  useTabsStore.setState({ tabs: [{ tabId: "tab-a" }, { tabId: "tab-b" }] as unknown as Tab[], activeTabId: `tab-${active}` });
  render(
    <>
      <Pane tabId="tab-a" sessionId="sess-aaaaaaaa" />
      <Pane tabId="tab-b" sessionId="sess-bbbbbbbb" />
      <div data-testid="sidebar"><input data-testid="search" /></div>
    </>,
  );
  const asked: string[] = [];
  const onCapture = (e: Event) => asked.push((e as CustomEvent<{ sessionId: string }>).detail.sessionId);
  window.addEventListener("lc-capture-pty-buffer", onCapture);
  return { asked, done: () => window.removeEventListener("lc-capture-pty-buffer", onCapture) };
}

const press = (target: EventTarget) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "B", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));

describe("Ctrl+Shift+B captures one pane (B341)", () => {
  it("pressed inside a pane, only that pane captures - even when the other one is active", () => {
    const { asked, done } = twoPanes("a");
    press(document.querySelector("[data-testid='composer-tab-b']")!);
    done();
    expect(asked).toEqual(["sess-bbbbbbbb"]);
  });

  it("with nothing focused and no pane pressed yet, only the active pane captures", () => {
    const { asked, done } = twoPanes("b");
    press(document.body);
    done();
    expect(asked).toEqual(["sess-bbbbbbbb"]);
  });

  it("pressed in B's transcript (focus stays on body), then the key: B captures, not the active A", () => {
    const { asked, done } = twoPanes("a");
    const transcript = document.querySelector("[data-testid='transcript-tab-b']")!;
    transcript.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    expect(document.activeElement).toBe(document.body);
    press(document.body);
    done();
    expect(asked).toEqual(["sess-bbbbbbbb"]);
  });

  it("pressed outside every pane (the sidebar), no pane captures", () => {
    const { asked, done } = twoPanes("a");
    press(document.querySelector("[data-testid='search']")!);
    done();
    expect(asked).toEqual([]);
  });

  it("only the pane whose session was saved shows the toast", () => {
    twoPanes("a");
    act(() => {
      // B493: a capture his key asked for (`fromKey`); a tool's capture shows no toast at all.
      window.dispatchEvent(new CustomEvent("lc-capture-saved", { detail: { path: "/opt/captures/pty-sess-aaa.txt", sessionId: "sess-aaaaaaaa", fromKey: true } }));
    });
    expect(document.querySelector("[data-testid='toast-tab-a']")).not.toBeNull();
    expect(document.querySelector("[data-testid='toast-tab-b']")).toBeNull();
  });

  it("B493: a capture no key asked for (the QA harness) shows no toast", () => {
    twoPanes("a");
    act(() => {
      window.dispatchEvent(new CustomEvent("lc-capture-saved", { detail: { path: "/opt/captures/pty-sess-aaa.txt", sessionId: "sess-aaaaaaaa" } }));
    });
    expect(document.querySelector("[data-testid='toast-tab-a']")).toBeNull();
  });
});

describe("captureKeyTargetsPane", () => {
  it("leaves a key pressed in a raw terminal to the terminal (it sends its own capture)", () => {
    document.body.innerHTML = "<div data-pane-tab='t1'><div data-testid='raw-terminal-host'><textarea id='x'></textarea></div></div>";
    const target = document.getElementById("x")!;
    expect(captureKeyTargetsPane({ defaultPrevented: false, target }, document, "t1", "t1")).toBe(false);
  });

  it("a key some other handler already consumed captures nothing", () => {
    document.body.innerHTML = "<div data-pane-tab='t1'><textarea id='x'></textarea></div>";
    const target = document.getElementById("x")!;
    expect(captureKeyTargetsPane({ defaultPrevented: true, target }, document, "t1", "t1")).toBe(false);
    expect(captureKeyTargetsPane({ defaultPrevented: false, target }, document, "t1", null)).toBe(true);
  });
});
