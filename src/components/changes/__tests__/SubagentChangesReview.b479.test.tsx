// @vitest-environment jsdom
//
// B479 review: (3) with the Changes view open over a subagent's view, an Esc the Changes view lets
// pass (focus fell to the page) is consumed by the subagent view - it never reaches the pane's
// interrupt - and the hidden subagent view stays open; an Esc the Changes view takes is left to it.
// (4) a subagent's review is its own, and a worktree's paths go into the composer whole.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";

vi.mock("@/lib/subagent-view", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  subagentTranscript: () => new Promise(() => {}),
}));

import { SubagentViewerOverlay, __resetSubagentCacheForTests } from "@/components/claude/SubagentViewer";
import { sendReview } from "../ChangesView";
import { useReviewStore } from "@/stores/reviewStore";

const TARGET = { parentSessionId: "s1", agentId: "a1", title: "worker" };

let pane: HTMLElement;
let body: HTMLElement;
beforeEach(() => {
  __resetSubagentCacheForTests();
  pane = document.createElement("div");
  pane.className = "lc-pane";
  body = document.createElement("div");
  body.className = "lc-pane-body";
  pane.appendChild(body);
  document.body.appendChild(pane);
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});
afterEach(() => {
  cleanup();
  pane.remove();
});

const esc = (target: EventTarget) => {
  const e = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
};

const changesView = () => {
  const v = document.createElement("div");
  v.setAttribute("data-testid", "changes-view");
  v.className = "lc-ch-view";
  const btn = document.createElement("button");
  v.appendChild(btn);
  body.appendChild(v);
  return { v, btn };
};

describe("B479 Esc with the Changes view over a subagent", () => {
  it("b479: focus on the page - consumed (no interrupt), the hidden subagent view stays", () => {
    const onClose = vi.fn();
    render(<SubagentViewerOverlay target={TARGET} onClose={onClose} />, { container: body.appendChild(document.createElement("div")) });
    changesView();
    const e = esc(document.body);
    expect(e.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("b479: inside the Changes view - left to it, the subagent view stays", () => {
    const onClose = vi.fn();
    render(<SubagentViewerOverlay target={TARGET} onClose={onClose} />, { container: body.appendChild(document.createElement("div")) });
    const { btn } = changesView();
    const e = esc(btn);
    expect(e.defaultPrevented).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("b479: Esc in a comment editor inside the Changes view closes the editor and nothing else", () => {
    const onClose = vi.fn();
    render(<SubagentViewerOverlay target={TARGET} onClose={onClose} />, { container: body.appendChild(document.createElement("div")) });
    const { v } = changesView();
    const editor = document.createElement("textarea");
    v.appendChild(editor);
    let editorClosed = false;
    // the editor's own Esc (ReviewDiff): it cancels and stops the key there
    editor.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      editorClosed = true;
      ev.stopPropagation();
    });
    const paneInterrupt = vi.fn();
    window.addEventListener("keydown", paneInterrupt);
    try {
      const e = esc(editor);
      expect(editorClosed).toBe(true);
      expect(e.defaultPrevented).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
      expect(paneInterrupt).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", paneInterrupt);
    }
  });

  it("b479: an open menu keeps its Esc (not consumed while focus is in the pane)", () => {
    const onClose = vi.fn();
    render(<SubagentViewerOverlay target={TARGET} onClose={onClose} />, { container: body.appendChild(document.createElement("div")) });
    changesView();
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    pane.appendChild(menu);
    const trigger = document.createElement("button");
    body.appendChild(trigger);
    try {
      const e = esc(trigger);
      expect(e.defaultPrevented).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      menu.remove();
    }
  });

  it("b479: no Changes view - Esc closes the subagent view as before", () => {
    const onClose = vi.fn();
    render(<SubagentViewerOverlay target={TARGET} onClose={onClose} />, { container: body.appendChild(document.createElement("div")) });
    const e = esc(document.body);
    expect(e.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("B479 a subagent's review", () => {
  it("b479: its comments are kept under its own key and a worktree's paths are sent whole", () => {
    const key = "s1#subagent:a1";
    const st = useReviewStore.getState();
    st.openEditor(key, { path: "src/a.ts", side: "new", start: 3, end: 3, text: "check this", scope: "session", lines: ["const a = 1;"], sortLine: 3 });
    st.saveEditor(key);
    expect(useReviewStore.getState().bySession[key]?.comments.length).toBe(1);
    expect(useReviewStore.getState().bySession["s1"]?.comments.length ?? 0).toBe(0);
    let sent = "";
    const onInsert = (ev: Event) => {
      const d = (ev as CustomEvent<{ content: string; handled?: boolean }>).detail;
      sent = d.content;
      d.handled = true;
    };
    window.addEventListener("lc-insert-prompt", onInsert);
    try {
      expect(sendReview("tab-1", key, ["src/a.ts"], "/mock/alpha-wt/")).toBe("sent");
    } finally {
      window.removeEventListener("lc-insert-prompt", onInsert);
    }
    expect(sent).toContain("/mock/alpha-wt/src/a.ts:3");
  });
});
