// @vitest-environment jsdom
//
// T1744 (s832) — the raw PTY terminal is its OWN window, and nothing else.
//
// The in-pane panel is gone (four defects in one live day; user verdict A). What is pinned here is
// the shape that replaced it: a 200x50 terminal that fills the window, a WebGL renderer with a
// working DOM fallback, raw keystroke pass-through, and ONE window per session.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";

interface TermOpts {
  cols: number;
  rows: number;
  fontSize: number;
  lineHeight: number;
  fontFamily: string;
  theme: { background: string; foreground: string; cursor: string };
}

const writes: string[] = [];
const ctorOpts: TermOpts[] = [];
let keyHandler: ((e: { key: string; domEvent: KeyboardEvent }) => void) | null = null;
/** s836 point F: the mouse-report channel. The component forwards only what `isMouseReport` accepts. */
let _dataHandler: ((data: string) => void) | null = null;
/** s836 point B: every fit and the history replay must end at the bottom of the buffer. */
let _scrollToBottomCalls = 0;
/** The terminal instance the last render built — used to read the font the fit pass applied. */
let lastTerm: { options: { fontSize: number } } | null = null;
/** Set by a test to make `loadAddon` throw the way a machine without a GL context does. */
let webglThrows = false;
const loadedAddons: string[] = [];

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    element = document.createElement("div");
    cols: number;
    rows: number;
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
    }
    // s835: the live options object xterm exposes — the font-scaling pass writes `fontSize` here.
    options: { fontSize: number };
    constructor(opts: TermOpts) {
      ctorOpts.push(opts);
      this.cols = opts.cols;
      this.rows = opts.rows;
      this.options = { fontSize: opts.fontSize };
      lastTerm = this as unknown as { options: { fontSize: number } };
    }
    open() {}
    loadAddon(a: { name: string }) {
      if (webglThrows) throw new Error("WebGL2 not supported");
      loadedAddons.push(a.name);
    }
    write(s: string) {
      writes.push(s);
    }
    writeln(s: string) {
      writes.push(s);
    }
    onKey(cb: (e: { key: string; domEvent: KeyboardEvent }) => void) {
      keyHandler = cb;
      return { dispose() {} };
    }
    // s836 point F: xterm turns a wheel gesture into a mouse report on THIS channel (it also
    // carries the capability replies, which is why the component filters it).
    onData(cb: (data: string) => void) {
      _dataHandler = cb;
      return { dispose() {} };
    }
    // s836 point F: claude runs on the alternate screen; the wheel rule asks which buffer is live.
    buffer = { active: { type: "alternate" as const } };
    // s836 point B: the viewport is put back at the bottom after every fit and after the replay.
    scrollToBottom() {
      _scrollToBottomCalls += 1;
    }
    dispose() {}
  },
}));
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { name = "webgl"; } }));
// s836 point B: the grid comes from xterm's OWN measurement. In jsdom nothing is laid out, so the
// addon answers `undefined` - exactly the case the arithmetic fallback exists for.
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    name = "fit";
    proposeDimensions() {
      return undefined;
    }
  },
}));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

let emit: ((evt: { type: string; chunk?: string }) => void) | null = null;
const sentKeys: Array<[string, string]> = [];
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listenSessionStream: async (_id: string, cb: (evt: { type: string; chunk?: string }) => void) => {
    emit = cb;
    return () => {};
  },
  ptySendKeys: async (id: string, key: string) => {
    sentKeys.push([id, key]);
  },
  // s836 point 3: the terminal replays the session's ring buffer, then resizes the real PTY.
  readSessionBacklog: async () => ({ data: "REPLAYED", last_seq: 7 }),
  ptyResize: async (id: string, cols: number, rows: number) => {
    resized.push([id, cols, rows]);
  },
}));
const resized: Array<[string, number, number]> = [];

const emitted: Array<[string, unknown]> = [];
vi.mock("@tauri-apps/api/event", () => ({
  emit: async (name: string, payload: unknown) => {
    emitted.push([name, payload]);
  },
  listen: async () => () => {},
}));

const setSize = vi.fn(async () => {});
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ setSize }),
  LogicalSize: class {
    constructor(
      public width: number,
      public height: number,
    ) {}
  },
}));

const setFocus = vi.fn(async () => {});
let existingWindow: unknown = null;
const created: Array<{ label: string; options: Record<string, unknown> }> = [];
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: class {
    static async getByLabel() {
      return existingWindow;
    }
    constructor(label: string, options: Record<string, unknown>) {
      created.push({ label, options });
    }
    once(event: string, cb: () => void) {
      if (event === "tauri://created") setTimeout(cb, 0);
      return Promise.resolve(() => {});
    }
  },
}));

import { PtyDebugWindow, resolveThemeColor } from "@/routes/PtyDebugWindow";
import {
  openPtyDebugWindow,
  ptyDebugWindowLabel,
  ptyDebugWindowUrl,
} from "@/lib/ptydebug-window";

beforeEach(() => {
  writes.length = 0;
  ctorOpts.length = 0;
  loadedAddons.length = 0;
  sentKeys.length = 0;
  resized.length = 0;
  emitted.length = 0;
  created.length = 0;
  keyHandler = null;
  lastTerm = null;
  emit = null;
  webglThrows = false;
  existingWindow = null;
  setSize.mockClear();
  setFocus.mockClear();
});
afterEach(cleanup);

describe("PtyDebugWindow — the window IS the terminal", () => {
  it("renders a 200x50 terminal at 13px / 1.25 with the app's mono font", () => {
    render(<PtyDebugWindow sessionId="sess-1" />);
    expect(screen.getByTestId("pty-debug-window")).toBeTruthy();
    expect(ctorOpts).toHaveLength(1);
    const o = ctorOpts[0];
    // 200x50 is the RUST PTY's size: the AUQ / permission parsers read the hidden M2 terminal at
    // that shape, so this view must never negotiate a different one.
    expect(o.cols).toBe(200);
    expect(o.rows).toBe(50);
    expect(o.fontSize).toBe(13);
    expect(o.lineHeight).toBe(1.25);
    expect(o.fontFamily).toContain("JetBrains Mono Variable"); // bundled via @fontsource-variable
    expect(o.fontFamily).toContain("Menlo");
  });

  it("uses the WebGL renderer and says so in the header", () => {
    render(<PtyDebugWindow sessionId="sess-1" />);
    // s836 point B: the fit addon (xterm's own cell measurement) loads alongside the renderer.
    expect(loadedAddons).toContain("webgl");
    expect(screen.getByTestId("ptydebug-renderer").textContent).toContain("webgl");
  });

  it("falls back to the DOM renderer when WebGL init throws, without losing the terminal", async () => {
    webglThrows = true;
    render(<PtyDebugWindow sessionId="sess-1" />);
    expect(loadedAddons).toEqual([]);
    expect(screen.getByTestId("ptydebug-renderer").textContent).toContain("dom");
    // The terminal still exists and still takes stream data — the fallback is not a dead view.
    act(() => emit?.({ type: "data", chunk: "hello" }));
    await vi.waitFor(() => expect(writes).toContain("hello"));
  });

  // s836 point 3: the history limit is GONE - the terminal replays the session's PTY ring, so the
  // header no longer has to confess "history from window open".
  it("replays the session history on open instead of starting from now", async () => {
    render(<PtyDebugWindow sessionId="sess-1" />);
    await vi.waitFor(() => expect(writes).toContain("REPLAYED"));
    expect(screen.getByTestId("ptydebug-renderer").textContent).not.toContain(
      "history from window open",
    );
  });

  it("sends keystrokes RAW to the PTY (never writeSession, which would submit on every key)", () => {
    render(<PtyDebugWindow sessionId="sess-1" />);
    keyHandler?.({ key: "a", domEvent: { ctrlKey: false, shiftKey: false, key: "a" } as KeyboardEvent });
    expect(sentKeys).toEqual([["sess-1", "a"]]);
  });

  it("Ctrl+Shift+B captures over the Tauri event bus instead of typing a 'B'", async () => {
    render(<PtyDebugWindow sessionId="sess-1" />);
    keyHandler?.({
      key: "B",
      domEvent: { ctrlKey: true, shiftKey: true, key: "B" } as KeyboardEvent,
    });
    expect(sentKeys).toEqual([]);
    // A DOM CustomEvent cannot cross into the main window where the capture handler lives.
    await vi.waitFor(() =>
      expect(emitted).toEqual([["lc-capture-pty-buffer", { sessionId: "sess-1", fromKey: true }]]),
    );
  });

  it("writes the stream and marks the end of the session", async () => {
    render(<PtyDebugWindow sessionId="sess-1" />);
    act(() => emit?.({ type: "data", chunk: "x" }));
    act(() => emit?.({ type: "end" }));
    // The replay lands first (the ring), then the live chunk that arrived while it was loading.
    await vi.waitFor(() => expect(writes).toContain("x"));
    expect(writes.some((w) => w.includes("session ended"))).toBe(true);
  });
});

// s836 point 3 (owner decision 1a): the PTY is the size of the terminal on screen. The s835 model
// (fixed 200x50 grid + a font scaled down to fit, bottom-anchored when even 7 px was too big) is
// gone: claude code now redraws for the real grid after a SIGWINCH, so nothing is clipped and
// nothing has to shrink to 7 px.
describe("the PTY follows the surface (s836 point 3)", () => {
  it("keeps a readable font and derives the GRID from the surface", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 936, // 120 cols * 13 px * 0.6
      height: 650, // 40 rows * 13 px * 1.25
      top: 0, left: 0, right: 936, bottom: 650, x: 0, y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    render(<PtyDebugWindow sessionId="sess-1" />);
    const host = screen.getByTestId("raw-terminal-host");
    expect(host.getAttribute("data-grid")).toBe("120x40");
    expect(lastTerm!.options.fontSize).toBe(13);
    vi.restoreAllMocks();
  });

  it("RESIZES THE REAL PTY to that grid (debounced), so claude redraws for what is on screen", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 936, height: 650, top: 0, left: 0, right: 936, bottom: 650, x: 0, y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    render(<PtyDebugWindow sessionId="sess-1" />);
    await vi.waitFor(() => expect(resized).toEqual([["sess-1", 120, 40]]), { timeout: 2000 });
    vi.restoreAllMocks();
  });

  it("never asks for a grid claude code cannot lay out (the jsdom 0x0 floor)", async () => {
    render(<PtyDebugWindow sessionId="sess-1" />);
    const host = screen.getByTestId("raw-terminal-host");
    expect(host.getAttribute("data-grid")).toBe("40x10");
  });

  it("offers docking into the grid, and the request crosses the window boundary over the event bus", async () => {
    render(<PtyDebugWindow sessionId="sess-1" />);
    const dock = screen.getByTestId("ptydebug-dock");
    dock.click();
    await vi.waitFor(() =>
      expect(emitted.some(([name]) => name === "lc-dock-raw-terminal")).toBe(true),
    );
  });
});

describe("resolveThemeColor — the terminal follows the active theme", () => {
  it("falls back when the variable is unset instead of inventing a palette", () => {
    expect(resolveThemeColor("--definitely-not-a-token", "#0c0a09")).toBe("#0c0a09");
  });

  it("reads a set variable", () => {
    document.documentElement.style.setProperty("--test-token", "#112233");
    expect(resolveThemeColor("--test-token", "#000000")).toBe("#112233");
    document.documentElement.style.removeProperty("--test-token");
  });
});

describe("openPtyDebugWindow — one window per session", () => {
  it("labels under the `detached_` prefix the capability file scopes permissions to", () => {
    // `src-tauri/capabilities/default.json` grants window permissions to ["main", "detached_*"];
    // a window labelled anything else comes up with no permissions and renders blank.
    expect(ptyDebugWindowLabel("a81a5451-7232-7635")).toBe("detached_ptydebug_a81a5451_7232_7635");
  });

  it("routes via a QUERY param — a `#fragment` is mangled inside WebviewUrl::App (s672)", () => {
    expect(ptyDebugWindowUrl("sess-1")).toBe("index.html?ptydebug=sess-1");
  });

  it("creates the window on the first call", async () => {
    const label = await openPtyDebugWindow("sess-1");
    expect(label).toBe("detached_ptydebug_sess_1");
    expect(created).toHaveLength(1);
    expect(created[0].options.url).toBe("index.html?ptydebug=sess-1");
  });

  it("FOCUSES an existing window instead of opening a second one", async () => {
    existingWindow = { setFocus };
    await openPtyDebugWindow("sess-1");
    expect(setFocus).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(0);
  });
});

describe("the in-pane panel is GONE (T1744)", () => {
  it("has no PtyDebugTerminal component and no pane mount left behind", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = path.join(__dirname, "..", "..");
    expect(fs.existsSync(path.join(src, "components", "PtyDebugTerminal.tsx"))).toBe(false);
    const shell = fs.readFileSync(path.join(src, "components", "pane", "PaneShell.tsx"), "utf8");
    expect(shell).not.toContain("PtyDebugTerminal");
    expect(shell).not.toContain("showDebugTerminal");
    // The pane's request for the raw terminal (`lc-open-debug-terminal`) is still routed by the
    // pane. Since s836 it docks a grid tile, and B72 (owner 2026-10-06) took the menu's second entry
    // away: the WINDOW opens from the tile's own pop-out button.
    expect(shell).toContain('window.addEventListener("lc-open-debug-terminal", onOpenDebug)');
    const tile = fs.readFileSync(path.join(src, "components", "terminal", "TerminalTile.tsx"), "utf8");
    expect(tile).toContain("openPtyDebugWindow");
  });
});
