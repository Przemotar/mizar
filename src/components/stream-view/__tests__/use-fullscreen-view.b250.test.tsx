// @vitest-environment jsdom
//
// B250 B8 (QA run 2026-10-19, CC 2.1.303): leaving /plugin with Esc was sent as an interrupt of a
// model turn there was none of ("Interrupt sent · waiting for confirmation...", a `(no content)` row,
// "claude went quiet without a completion event"). While a full-screen view the composer sent is
// opening or open, Esc in the pane is Claude Code's own Esc for the view, and nothing else hears it.

import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";

const writes: Array<[string, string, string]> = [];
vi.mock("@/lib/pty-auto-write", () => ({
  ptyAutoWrite: (sid: string, keys: string, reason: string) => {
    writes.push([sid, keys, reason]);
    return Promise.resolve();
  },
}));

import { useFullScreenView } from "../use-fullscreen-view";
import { FULLSCREEN_SENT_EVENT } from "@/lib/slash-fullscreen";

afterEach(() => {
  cleanup();
  writes.length = 0;
});

function setup(cardUp = false) {
  const pane = document.createElement("div");
  pane.className = "lc-pane";
  const container = document.createElement("div");
  pane.appendChild(container);
  document.body.appendChild(pane);
  const containerRef = { current: container };
  const isActiveRef = { current: true };
  const hook = renderHook(({ up }) => useFullScreenView({ sessionId: "s1", cardUp: up, containerRef, isActiveRef }), {
    initialProps: { up: cardUp },
  });
  return { hook, pane };
}

function pressEsc(): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  act(() => {
    document.body.dispatchEvent(e);
  });
  return e;
}

describe("useFullScreenView", () => {
  it("Esc while /plugin opens sends CC's own Esc and consumes the key", () => {
    const { hook } = setup();
    act(() => {
      window.dispatchEvent(new CustomEvent(FULLSCREEN_SENT_EVENT, { detail: { sessionId: "s1", name: "plugin" } }));
    });
    expect(hook.result.current.fullScreenView?.phase).toBe("opening");
    // The interrupt listener skips an Esc another handler consumed (`escapeInterruptsPane`).
    const e = pressEsc();
    expect(e.defaultPrevented, "the interrupt listener must not see this Esc").toBe(true);
    expect(writes).toEqual([["s1", "\x1b", "fullscreen-view-esc"]]);
    expect(hook.result.current.fullScreenView).toBeNull();
  });

  it("an Esc with no view open is left alone (a real turn's interrupt still works)", () => {
    setup();
    const e = pressEsc();
    expect(e.defaultPrevented).toBe(false);
    expect(writes).toEqual([]);
  });

  it("is open while the card is up and over when the card goes", () => {
    const { hook } = setup();
    act(() => {
      window.dispatchEvent(new CustomEvent(FULLSCREEN_SENT_EVENT, { detail: { sessionId: "s1", name: "usage" } }));
    });
    hook.rerender({ up: true });
    expect(hook.result.current.fullScreenView?.phase).toBe("open");
    hook.rerender({ up: false });
    expect(hook.result.current.fullScreenView).toBeNull();
  });

  it("ignores a send for another session", () => {
    const { hook } = setup();
    act(() => {
      window.dispatchEvent(new CustomEvent(FULLSCREEN_SENT_EVENT, { detail: { sessionId: "other", name: "plugin" } }));
    });
    expect(hook.result.current.fullScreenView).toBeNull();
  });
});
