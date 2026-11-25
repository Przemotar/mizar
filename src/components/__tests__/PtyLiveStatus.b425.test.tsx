// @vitest-environment jsdom
//
// B425 review: the WIRING of the unread-prompt note in the hidden-terminal poller, through a
// stand-in terminal whose screen each step sets (the B408 harness) and the real readers. The note
// comes from a settled frame only, clears when the prompt goes and when the pane goes, never comes
// for a screen a reader took, and a screen the launcher asked for (`armOwnScreen`) is not one. The
// app log gets one line per screen shape.

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";

const h = vi.hoisted(() => ({
  rows: [] as string[],
  stream: null as null | ((evt: { type: "data"; chunk: string; seq?: number }) => void),
  logged: [] as string[],
}));

vi.mock("@xterm/xterm", () => {
  const cell = (ch: string) => ({
    getChars: () => ch,
    isDim: () => 0,
    isFgRGB: () => 0,
    getFgColor: () => 0,
    getWidth: () => 1,
    isBold: () => 0,
    isItalic: () => 0,
  });
  const line = (text: string | undefined, cols: number) => {
    const chars = Array.from(text ?? "");
    return { length: cols, translateToString: () => text ?? "", getCell: (x: number) => cell(chars[x] ?? "") };
  };
  class Terminal {
    cols: number;
    rows: number;
    parser = { registerOscHandler: () => ({ dispose() {} }), registerCsiHandler: () => ({ dispose() {} }) };
    constructor(o: { cols: number; rows: number }) {
      this.cols = o.cols;
      this.rows = o.rows;
    }
    get buffer() {
      return {
        active: { baseY: 0, viewportY: 0, length: this.rows, getNullCell: () => ({}), getLine: (r: number) => line(h.rows[r], this.cols) },
      };
    }
    open() {}
    onData() {
      return { dispose() {} };
    }
    write(_data: string, cb?: () => void) {
      cb?.();
    }
    resize() {}
    dispose() {}
  }
  return { Terminal };
});
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listenSessionStream: vi.fn(async (_id: string, cb: (evt: { type: "data"; chunk: string; seq?: number }) => void) => {
    h.stream = cb;
    return () => {};
  }),
  readSessionBacklog: vi.fn(async () => ({ data: "", last_seq: 0 })),
  writeSessionProtocol: vi.fn(async () => undefined),
  savePtyCapture: vi.fn(async () => "/mock/capture.txt"),
  ptyResize: vi.fn(async () => undefined),
}));
vi.mock("@/lib/crash-log", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeInfoToAppLog: (msg: string) => {
    if (msg.startsWith("B425")) h.logged.push(msg);
  },
}));

import { PtyLiveStatus } from "../terminal/PtyLiveStatus";
import { useUnreadScreenStore } from "@/stores/unreadScreenStore";
import { installLiveModelCatalog, CC_MANIFEST_VERSION } from "@/generated/cc-capabilities";

const SID = "s-b425";
const RULE = "─".repeat(90);
/** A permission prompt as a later release might draw it: one option, a footer no reader keys on. */
const PROMPT = [
  "● I'll write the note.",
  "",
  RULE,
  " Bash command",
  " echo probe > probe-note.txt",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "",
  " Press Enter to pick · Esc to dismiss",
];
/** Today's permission prompt: the reader takes it. */
const KNOWN = [
  "● I'll write the note.",
  "",
  RULE,
  " Bash command",
  " echo probe > probe-note.txt",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. No",
  "",
  " Esc to cancel · Tab to amend",
];
const IDLE = ["● Done.", "", RULE, "❯ ", RULE, "  ? for shortcuts"];

const flush = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
/** New bytes that draw `rows`; `ms` of polls (100 ms each; a changed screen settles on the second). */
async function show(rows: string[], ms = 250) {
  h.rows = rows;
  h.stream?.({ type: "data", chunk: "x" });
  await flush(ms);
}
const note = () => useUnreadScreenStore.getState().bySession[SID] ?? null;

function mount() {
  return render(<PtyLiveStatus sessionId={SID} ready onStatus={() => {}} onMenu={() => {}} />);
}

beforeEach(() => {
  vi.useFakeTimers();
  h.rows = [];
  h.stream = null;
  h.logged = [];
  installLiveModelCatalog({ ccVersion: "99.0.0", catalog: null, error: null });
});
afterEach(() => {
  cleanup();
  useUnreadScreenStore.getState().clearSession(SID);
  installLiveModelCatalog(null);
  vi.useRealTimers();
});

describe("B425 the unread-prompt note in the poller", () => {
  it("comes from a settled frame only, and clears when the prompt goes", async () => {
    mount();
    await flush(50);
    await show(PROMPT, 100); // one scan: the changed frame is not settled yet
    expect(note()).toBeNull();
    await flush(150);
    expect(note()).toEqual({ installed: "99.0.0", tested: CC_MANIFEST_VERSION });
    await show(IDLE);
    expect(note()).toBeNull();
  });

  it("clears when the pane goes", async () => {
    const view = mount();
    await flush(50);
    await show(PROMPT);
    expect(note()).not.toBeNull();
    view.unmount();
    expect(note()).toBeNull();
  });

  it("never comes for a screen a reader took", async () => {
    mount();
    await flush(50);
    await show(KNOWN);
    expect(note()).toBeNull();
    expect(h.logged).toEqual([]);
  });

  it("the tested version logs once per shape and shows nothing", async () => {
    installLiveModelCatalog({ ccVersion: CC_MANIFEST_VERSION, catalog: null, error: null });
    mount();
    await flush(50);
    await show(PROMPT);
    await show(PROMPT.map((l) => (l === " ❯ 1. Yes" ? " ❯ 2. Yes" : l))); // another digit, the same shape
    await show(IDLE);
    await show(PROMPT);
    expect(note()).toBeNull();
    expect(h.logged).toHaveLength(1);
    expect(h.logged[0]).toContain("log only");
  });

  it("a screen the launcher asked for (a `/mcp` list) is not an unread prompt until the input box is back", async () => {
    mount();
    await flush(50);
    useUnreadScreenStore.getState().armOwnScreen(SID, Date.now());
    await show(IDLE); // the command still in the box
    await show(PROMPT);
    expect(note()).toBeNull();
    expect(h.logged).toEqual([]);
    await show(IDLE); // the list closed
    await show(PROMPT);
    expect(note()).not.toBeNull();
  });
});
