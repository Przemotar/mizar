// @vitest-environment jsdom
//
// B94 stage 1: the pane's parser buffer reads Claude Code's OSC 7501 states and never answers the
// query itself. The answer is written once per question by the PTY's reader, ahead of the DA reply
// Claude Code's probe waits on (`src-tauri/src/program_status.rs`, its tests count the answers); a
// second answer from here would reach Claude Code unasked, and a late one would be useless. A real
// xterm parser (@xterm/headless) stands in for the hidden terminal.

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";

const h = vi.hoisted(() => ({
  emit: null as null | ((evt: { type: "data"; chunk: string; seq?: number }) => void),
  backlog: "",
  replies: [] as string[],
}));

vi.mock("@xterm/xterm", async () => {
  const { Terminal: Headless } = await import("@xterm/headless");
  class Terminal extends Headless {
    constructor(o: { cols: number; rows: number; scrollback?: number }) {
      super({ ...o, allowProposedApi: true });
    }
    open() {}
  }
  return { Terminal };
});

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listenSessionStream: vi.fn(async (_id: string, cb: typeof h.emit) => {
    h.emit = cb;
    return () => {};
  }),
  readSessionBacklog: vi.fn(async () => ({ data: h.backlog, last_seq: 0 })),
  writeSessionProtocol: vi.fn(async (_id: string, d: string) => {
    h.replies.push(d);
  }),
  ptyResize: vi.fn(async () => undefined),
}));

import { PtyLiveStatus } from "../terminal/PtyLiveStatus";
import { useProgramStatusStore } from "@/stores/programStatusStore";

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
/** Claude Code's start-up probe batch as written (XTVERSION, kitty keys, OSC 7501, the DA sentinel). */
const PROBE = "\x1b[>0q\x1b[?u\x1b]7501;?\x07\x1b[c";

async function mount(sessionId: string) {
  render(<PtyLiveStatus sessionId={sessionId} ready onStatus={() => {}} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

async function stream(chunk: string, seq: number) {
  await act(async () => {
    h.emit?.({ type: "data", chunk, seq });
    await vi.advanceTimersByTimeAsync(50);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  h.emit = null;
  h.backlog = "";
  h.replies = [];
  useProgramStatusStore.setState({ bySession: {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("B94 the parser buffer and OSC 7501", () => {
  it("answers no OSC 7501 query (the reader does), and records the states that follow", async () => {
    await mount("s-osc");
    await stream(PROBE, 1);
    expect(h.replies.filter((r) => r.includes("]7501"))).toEqual([]);

    await stream(`\x1b]7501;state=blocked:app=claude-code:kind=question:msg=${b64("answer: Which fruit? (Apple · Pear)")}\x07`, 2);
    const rec = useProgramStatusStore.getState().bySession["s-osc"];
    expect(rec?.replayed).toBe(false);
    expect(rec?.status).toMatchObject({ state: "blocked", kind: "question", msg: "answer: Which fruit? (Apple · Pear)" });

    // A subagent row is not the session's own state.
    await stream("\x1b]7501;state=working:app=claude-code:id=agent-1\x1b\\", 3);
    expect(useProgramStatusStore.getState().bySession["s-osc"]?.status.state).toBe("blocked");

    await stream("\x1b]7501;state=clear\x07", 4);
    expect(useProgramStatusStore.getState().bySession["s-osc"]?.status.state).toBe("clear");
    expect(h.replies.filter((r) => r.includes("]7501"))).toEqual([]);
  });

  it("a state in the replayed backlog is marked replayed; the query in it draws no answer", async () => {
    h.backlog = `${PROBE}\x1b]7501;state=idle:app=claude-code\x07`;
    await mount("s-replay");
    expect(useProgramStatusStore.getState().bySession["s-replay"]).toMatchObject({ replayed: true, status: { state: "idle" } });
    expect(h.replies.filter((r) => r.includes("]7501"))).toEqual([]);
    await stream("\x1b]7501;state=working:app=claude-code\x07", 1);
    expect(useProgramStatusStore.getState().bySession["s-replay"]).toMatchObject({ replayed: false, status: { state: "working" } });
  });

  it("the session's record is released when its buffer goes away", async () => {
    await mount("s-gone");
    await stream("\x1b]7501;state=idle:app=claude-code\x07", 1);
    expect(useProgramStatusStore.getState().bySession["s-gone"]).toBeDefined();
    cleanup();
    expect(useProgramStatusStore.getState().bySession["s-gone"]).toBeUndefined();
  });
});
