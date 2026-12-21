// @vitest-environment jsdom
//
// B77 (owner 2026-10-07) - files dropped on the window follow the paste's rule: a picture becomes
// a chip in the focused pane, any other file goes into that pane's text as its path, after a space.
// B295 (owner 2026-10-23) - while a file drag is over the window the composer under the cursor
// draws "Drop to attach" (the focused one over no pane); the drop lands in that pane; a drag that
// carries no files (the pane swap) draws nothing.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));
// The WebView2 bridge (Windows, R19/B393) is off unless a test turns it on.
const bridge = { on: false, paths: vi.fn(async (_files: File[]) => [] as string[]) };
vi.mock("@/lib/webview-drop-paths", () => ({
  webviewDropAvailable: () => bridge.on,
  webviewDropPaths: (files: File[]) => bridge.paths(files),
}));

import { useFileDrop, LEAVE_DEBOUNCE_MS } from "../use-file-drop";
import { PaneInput } from "@/components/pane-input/PaneInput";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { useFileDropOverStore } from "../file-drop-over";

const TAB: Tab = {
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/w", agent_id: "worker" } as Tab["session"],
};
const TAB2: Tab = {
  ...TAB,
  tabId: "tab-2",
  agentId: "beta",
  label: "beta",
  session: { session_id: "s2", working_dir: "/w2", agent_id: "beta" } as Tab["session"],
};

function Shell() {
  useFileDrop();
  return <PaneInput tab={TAB} />;
}

/** Two panes as PaneShell marks them (`.lc-pane[data-pane-tab]`); the first is the focused one. */
function TwoPanes() {
  useFileDrop();
  return (
    <>
      <div className="lc-pane" data-pane-tab="tab-1" data-testid="pane-1">
        <PaneInput tab={TAB} />
      </div>
      <div className="lc-pane" data-pane-tab="tab-2" data-testid="pane-2">
        <PaneInput tab={TAB2} />
      </div>
    </>
  );
}

/** jsdom has no layout: the element under the cursor is whatever the test says it is. */
function cursorOver(el: Element | null) {
  (document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () => el;
}

function dragEvent(type: string, uriList: string | null, extra: Record<string, unknown> = {}) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(ev, "dataTransfer", {
    value:
      uriList === null
        ? { types: ["text/plain"], files: { length: 0 }, getData: () => "" }
        : { types: ["Files", "text/uri-list"], files: { length: 1 }, getData: (t: string) => (t === "text/uri-list" ? uriList : "") },
  });
  for (const [k, v] of Object.entries(extra)) Object.defineProperty(ev, k, { value: v });
  act(() => {
    window.dispatchEvent(ev);
  });
  return ev;
}

function drop(uriList: string) {
  dragEvent("drop", uriList);
}

const targets = () =>
  screen.queryAllByTestId("file-drop-target").map((el) => el.closest("[data-pane-tab]")?.getAttribute("data-pane-tab"));
const textOf = (pane: string) => (screen.getByTestId(pane).querySelector("textarea") as HTMLTextAreaElement).value;

beforeEach(() => {
  window.localStorage.clear();
  useAttachmentsStore.setState({ byTab: {} });
  useFileDropOverStore.setState({ tabId: null });
  useTabsStore.setState({ tabs: [TAB, TAB2], activeTabId: "tab-1" } as never);
  cursorOver(null);
  bridge.on = false;
  bridge.paths.mockReset();
});
afterEach(cleanup);

describe("B77 - a drop", () => {
  it("a picture becomes a chip, the other file its path in the text", () => {
    render(<Shell />);
    drop("file:///tmp/shot.png\r\nfile:///tmp/a%20b.pdf");
    expect(useAttachmentsStore.getState().forTab("tab-1").map((a) => a.path)).toEqual(["/tmp/shot.png"]);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe('"/tmp/a b.pdf"');
  });

  it("a path dropped after typed words follows them after one space", () => {
    render(<Shell />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "compare with" } });
    drop("file:///tmp/notes.md");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("compare with /tmp/notes.md");
  });

  it("B393 (Windows): a drop with no uri-list hands its Files to the WebView2 bridge, and the paths it answers land", async () => {
    render(<Shell />);
    bridge.on = true;
    bridge.paths.mockResolvedValue(["C:/mock/drop sample.pdf", "C:/mock/shot.png"]);
    const file = new File(["%PDF"], "drop sample.pdf");
    const ev = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(ev, "dataTransfer", {
      value: { types: ["Files"], files: { length: 1, 0: file }, getData: () => "" },
    });
    await act(async () => {
      window.dispatchEvent(ev);
      await Promise.resolve();
    });
    expect(bridge.paths).toHaveBeenCalledWith([file]);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe('"C:/mock/drop sample.pdf"');
    expect(useAttachmentsStore.getState().forTab("tab-1").map((a) => a.path)).toEqual(["C:/mock/shot.png"]);
  });
});

describe("B772 - on the Mac a file from Downloads goes in as Mizar's copy", () => {
  it("THE CASE: the PDF from Downloads lands as the staged copy's path", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    const mocked = vi.mocked(invoke);
    mocked.mockImplementation((async (cmd: string) =>
      cmd === "stage_dropped_file" ? "/Users/1/.claude-launcher/drops/20261202-130000-project.pdf" : []) as never);
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    render(<Shell />);
    const file = new File(["%PDF"], "project.pdf");
    const ev = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(ev, "dataTransfer", {
      value: {
        types: ["Files", "text/uri-list"],
        files: { length: 1, 0: file },
        getData: (t: string) => (t === "text/uri-list" ? "file:///Users/1/Downloads/project.pdf" : ""),
      },
    });
    await act(async () => {
      window.dispatchEvent(ev);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(mocked).toHaveBeenCalledWith("stage_dropped_file", expect.any(Uint8Array), { headers: { "x-file-name": "project.pdf" } });
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("/Users/1/.claude-launcher/drops/20261202-130000-project.pdf");
    platform.mockRestore();
    mocked.mockImplementation((async () => []) as never);
  });
});

describe("B295 - the drop-over state", () => {
  it("a file drag over the second pane marks that composer only, and the drop lands there", () => {
    render(<TwoPanes />);
    expect(targets()).toEqual([]);
    cursorOver(screen.getByTestId("pane-2").querySelector("textarea"));
    const over = dragEvent("dragover", "file:///tmp/shot.png", { clientX: 900, clientY: 700 });
    expect(over.defaultPrevented).toBe(true);
    expect(targets()).toEqual(["tab-2"]);
    expect(screen.getByTestId("file-drop-target").textContent).toBe("Drop to attach");
    drop("file:///tmp/shot.png");
    expect(targets()).toEqual([]);
    expect(useAttachmentsStore.getState().forTab("tab-2").map((a) => a.path)).toEqual(["/tmp/shot.png"]);
    expect(useAttachmentsStore.getState().forTab("tab-1")).toEqual([]);
  });

  it("over no pane the focused pane is the target", () => {
    render(<TwoPanes />);
    cursorOver(document.body);
    dragEvent("dragover", "file:///tmp/notes.md", { clientX: 10, clientY: 10 });
    expect(targets()).toEqual(["tab-1"]);
    drop("file:///tmp/notes.md");
    expect(textOf("pane-1")).toBe("/tmp/notes.md");
    expect(textOf("pane-2")).toBe("");
  });

  it("B299 (3): over no pane a minimized focused pane is no target, and the drop lands nowhere", () => {
    useTabsStore.setState({ tabs: [{ ...TAB, minimized: true }, TAB2], activeTabId: "tab-1" } as never);
    render(<TwoPanes />);
    cursorOver(document.body);
    dragEvent("dragover", "file:///tmp/notes.md", { clientX: 10, clientY: 10 });
    expect(targets()).toEqual([]);
    drop("file:///tmp/notes.md");
    expect(textOf("pane-1")).toBe("");
    expect(textOf("pane-2")).toBe("");
  });

  it("B299: a drop without coordinates (a synthetic event) still lands in the focused pane", () => {
    render(<TwoPanes />);
    (document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError("non-finite");
      return null;
    };
    drop("file:///tmp/notes.md");
    expect(textOf("pane-1")).toBe("/tmp/notes.md");
  });

  it("a drag that carries no files (the pane swap) draws nothing and is not claimed", () => {
    render(<TwoPanes />);
    cursorOver(screen.getByTestId("pane-2").querySelector("textarea"));
    const over = dragEvent("dragover", null, { clientX: 900, clientY: 700 });
    expect(over.defaultPrevented).toBe(false);
    expect(targets()).toEqual([]);
  });

  it("leaving the window or pressing Escape clears the target", () => {
    vi.useFakeTimers();
    try {
      render(<TwoPanes />);
      cursorOver(screen.getByTestId("pane-2").querySelector("textarea"));
      dragEvent("dragover", "file:///tmp/shot.png");
      expect(targets()).toEqual(["tab-2"]);
      // a boundary inside the document: still over the window
      dragEvent("dragleave", "file:///tmp/shot.png", { relatedTarget: document.body });
      expect(targets()).toEqual(["tab-2"]);
      // a null relatedTarget (WKWebView, older Chromium: at EVERY boundary) followed by a dragover
      // within the debounce: the target stays, nothing re-mounts
      const before = screen.getByTestId("file-drop-target");
      dragEvent("dragleave", "file:///tmp/shot.png", { relatedTarget: null });
      act(() => {
        vi.advanceTimersByTime(LEAVE_DEBOUNCE_MS - 30);
      });
      dragEvent("dragover", "file:///tmp/shot.png");
      act(() => {
        vi.advanceTimersByTime(LEAVE_DEBOUNCE_MS + 20);
      });
      expect(targets()).toEqual(["tab-2"]);
      expect(screen.getByTestId("file-drop-target")).toBe(before);
      // the same dragleave with no dragover after it: gone once the debounce has run
      dragEvent("dragleave", "file:///tmp/shot.png", { relatedTarget: null });
      expect(targets()).toEqual(["tab-2"]);
      act(() => {
        vi.advanceTimersByTime(LEAVE_DEBOUNCE_MS);
      });
      expect(targets()).toEqual([]);
      dragEvent("dragover", "file:///tmp/shot.png");
      expect(targets()).toEqual(["tab-2"]);
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(targets()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
