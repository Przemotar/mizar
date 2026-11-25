// @vitest-environment jsdom
//
// B252 (owner, live 2026-10-19: under a turn "done 12:03" the pane showed "✻ Creating… (7m 49s)" and
// an old tool preview while the raw terminal was clean). The parser buffer of a pane that mounts on
// a running session started at 200x50 and replayed the backlog at that size; the PTY had been
// resized before the buffer listened for `pty-size:`, and Claude Code's differential repaints into
// a grid of another size left rows that were never on the terminal. The backlog now carries the
// PTY's size, and the buffer takes it before it writes.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";

const h = vi.hoisted(() => ({ calls: [] as unknown[][] }));

vi.mock("@xterm/xterm", () => {
  class Terminal {
    cols: number;
    rows: number;
    buffer = { active: { getNullCell: () => ({}), baseY: 0, length: 0, getLine: () => undefined, viewportY: 0 } };
    constructor(o: { cols: number; rows: number }) {
      this.cols = o.cols;
      this.rows = o.rows;
      h.calls.push(["new", o.cols, o.rows]);
    }
    open() {}
    onData() {
      return { dispose() {} };
    }
    write(d: string, cb?: () => void) {
      h.calls.push(["write", d]);
      cb?.();
    }
    resize(c: number, r: number) {
      h.calls.push(["resize", c, r]);
      this.cols = c;
      this.rows = r;
    }
    dispose() {}
  }
  return { Terminal };
});

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listenSessionStream: vi.fn(async () => () => {}),
  readSessionBacklog: vi.fn(async () => ({ data: "SCREEN", last_seq: 3, cols: 201, rows: 30 })),
  writeSessionProtocol: vi.fn(async () => undefined),
  ptyResize: vi.fn(async () => undefined),
}));

import { PtyLiveStatus } from "../terminal/PtyLiveStatus";
import { backlogSize } from "@/lib/ipc/sessions";

afterEach(cleanup);

describe("B252 the parser buffer replays the backlog at the PTY's size", () => {
  it("backlogSize: the PTY's size when it differs, else nothing", () => {
    expect(backlogSize({ data: "", last_seq: 0, cols: 201, rows: 30 }, { cols: 200, rows: 50 })).toEqual({ cols: 201, rows: 30 });
    expect(backlogSize({ data: "", last_seq: 0, cols: 200, rows: 50 }, { cols: 200, rows: 50 })).toBeNull();
    expect(backlogSize({ data: "", last_seq: 0 }, { cols: 200, rows: 50 })).toBeNull();
  });

  it("a pane mounting on a running session resizes its buffer before it writes the backlog", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<PtyLiveStatus sessionId="s-b252" ready onStatus={() => {}} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    const at = (kind: string) => h.calls.findIndex((c) => c[0] === kind && (kind !== "write" || c[1] === "SCREEN"));
    expect(h.calls[at("resize")]).toEqual(["resize", 201, 30]);
    expect(at("resize")).toBeGreaterThan(-1);
    expect(at("resize")).toBeLessThan(at("write"));
    vi.useRealTimers();
  });
});
