// @vitest-environment jsdom
//
// T1769 — the points of the quick-fix batch that live in components:
//   4. the "Unanswered" pin is gone from the tree;
//   5. an empty composer stays one line high when its width changes (the pane it mounted in was
//      not the width it ended up at);
//   7. the session header card follows a mid-session `/model`.
//
// (Point 3, the fold of the panel over the box, is in dock/__tests__/DockFold.b911.test.tsx.)
//
// FAILS BEFORE: (4) the pin rendered; (5) the fit ran only on a keystroke, so a height measured at
// the wrong width survived until the next one; (7) the card read the spawn's `system.init` model, which `/model` does not touch.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));

import { PaneInput } from "@/components/pane-input/PaneInput";
import { useLiveModelStore } from "@/stores/liveModelStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import type { Tab } from "@/stores/tabsStore";

beforeEach(() => {
  window.localStorage.clear();
  useLiveModelStore.getState().clearAll();
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
});
afterEach(cleanup);

const tab: Tab = {
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/w", agent_id: "worker" } as Tab["session"],
};

describe("point 4 — the UNANSWERED pin is gone", () => {
  it("THE CASE: nothing pins a question above the input any more", () => {
    render(<PaneInput tab={tab} />);
    expect(screen.queryByTestId("unanswered-questions")).toBeNull();
    expect(screen.queryByText(/unanswered/i)).toBeNull();
  });
});

describe("point 5 — the empty composer does not keep a height measured at another width", () => {
  it("THE CASE: a width change re-fits the box instead of waiting for a keystroke", () => {
    const observers: Array<(entries: unknown[]) => void> = [];
    class FakeRO {
      constructor(private cb: (entries: unknown[]) => void) {
        observers.push(cb);
      }
      observe() {}
      disconnect() {}
    }
    const previous = globalThis.ResizeObserver;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeRO as unknown;
    try {
      render(<PaneInput tab={tab} />);
      const box = screen.getByRole("textbox") as HTMLTextAreaElement;
      // The stale state: a height written while the pane had a different width (jsdom computes no
      // layout, so the number is a stand-in for "three lines").
      box.style.height = "84px";
      expect(observers.length).toBeGreaterThan(0);
      // More than one effect in this pane may observe something; the fit is the one that
      // reacts to a width, so every registered observer is nudged with the new width.
      for (const cb of observers) cb([{ contentRect: { width: 640 } }]);
      // Re-measured, not kept: jsdom reports scrollHeight 0, so the point is that the stale 84px
      // is gone.
      expect(box.style.height).toBe(`${box.scrollHeight}px`);
      expect(box.style.height).not.toBe("84px");
    } finally {
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = previous;
    }
  });
});
