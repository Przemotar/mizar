// @vitest-environment jsdom
//
// B408 (architecture audit 2026-11-01): the hidden-terminal poller, driven through a stand-in
// terminal whose screen each step sets. The parsers are stubbed on marker words (STATUS, MENU,
// PLUGIN, USAGE, FEEDBACK), so what is under test is the poller's own control flow: which frames
// it scans, and what it retires.
//
// 3. A Claude Code screen of its own (/feedback, /plugin, /usage) returned before the card and the
//    other screens were retired: a card shown before a /plugin screen stayed up, a /plugin screen
//    replaced by /feedback too. (A status is withdrawn by the unsettled scan every changed screen
//    gets first, so that half of the finding was not real; its test is a guard.)
// 1. The scan gate compared the rows' TEXT only, so a row turning grey or dim (read by the dim and
//    muted sweeps) under the same text was never read.
// 4. The replayed backlog marked the screen dirty when it was WRITTEN, not when the terminal had
//    applied it, so a poll in between consumed the flag on the old screen and the replayed one
//    was never read.

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";

interface Row {
  text: string;
  grey?: boolean;
}

const h = vi.hoisted(() => ({
  rows: [] as { text: string; grey?: boolean }[],
  hold: false,
  pending: [] as { data: string; cb?: () => void }[],
  sgr: [] as (() => boolean)[],
  sgrReturns: [] as boolean[],
  stream: null as null | ((evt: { type: "data"; chunk: string; seq?: number }) => void),
  backlog: { data: "", last_seq: 0 } as { data: string; last_seq: number },
  menuParses: 0,
}));

vi.mock("@xterm/xterm", () => {
  const cell = (ch: string, grey: boolean) => ({
    getChars: () => ch,
    isDim: () => 0,
    isFgRGB: () => (grey ? 1 : 0),
    getFgColor: () => 0x808080,
    getWidth: () => 1,
    isBold: () => 0,
    isItalic: () => 0,
  });
  const line = (row: { text: string; grey?: boolean } | undefined, cols: number) => {
    const chars = Array.from(row?.text ?? "");
    return {
      length: cols,
      translateToString: () => row?.text ?? "",
      getCell: (x: number) => cell(chars[x] ?? "", Boolean(row?.grey)),
    };
  };
  class Terminal {
    cols: number;
    rows: number;
    parser = {
      registerOscHandler: () => ({ dispose() {} }),
      registerCsiHandler: (id: { final: string }, fn: () => boolean) => {
        if (id.final === "m") h.sgr.push(fn);
        return { dispose() {} };
      },
    };
    constructor(o: { cols: number; rows: number }) {
      this.cols = o.cols;
      this.rows = o.rows;
    }
    get buffer() {
      return {
        active: {
          baseY: 0,
          viewportY: 0,
          length: this.rows,
          getNullCell: () => ({}),
          getLine: (r: number) => line(h.rows[r], this.cols),
        },
      };
    }
    open() {}
    onData() {
      return { dispose() {} };
    }
    write(data: string, cb?: () => void) {
      if (h.hold) {
        h.pending.push({ data, cb });
        return;
      }
      // the parser's SGR handlers see every `ESC [ ... m` the bytes carry
      if (new RegExp(`${String.fromCharCode(27)}\\[[\\d;]*m`).test(data)) for (const fn of h.sgr) h.sgrReturns.push(fn());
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
  readSessionBacklog: vi.fn(async () => h.backlog),
  writeSessionProtocol: vi.fn(async () => undefined),
  savePtyCapture: vi.fn(async () => "/mock/capture.txt"),
  ptyResize: vi.fn(async () => undefined),
}));

const has = (lines: string[], word: string) => lines.some((l) => l.includes(word));
const STATUS = { verb: "Thinking", detail: "3s", activity: null, activityDetail: null, tip: null };

vi.mock("@/lib/pty-activity", async (orig) => {
  const real = await orig<typeof import("@/lib/pty-activity")>();
  return { ...real, extractStatusFromLines: (lines: string[]) => (has(lines, "STATUS") ? STATUS : null) };
});
vi.mock("@/lib/pty-usage-tui", async (orig) => {
  const real = await orig<typeof import("@/lib/pty-usage-tui")>();
  return { ...real, parseUsageTui: (lines: string[]) => (has(lines, "USAGE") ? { kind: "usage" } : null) };
});
vi.mock("@/lib/pty-plugin-tui", async (orig) => {
  const real = await orig<typeof import("@/lib/pty-plugin-tui")>();
  return { ...real, parsePluginTui: (lines: string[]) => (has(lines, "PLUGIN") ? { tabs: [], rows: [] } : null) };
});
vi.mock("@/lib/pty-feedback-tui", async (orig) => {
  const real = await orig<typeof import("@/lib/pty-feedback-tui")>();
  return { ...real, parseFeedbackTui: (lines: string[]) => (has(lines, "FEEDBACK") ? { kind: "feedback" } : null) };
});
vi.mock("@/lib/pty-auq", async (orig) => {
  const real = await orig<typeof import("@/lib/pty-auq")>();
  return {
    ...real,
    // the card says whether the sweep saw a grey row, so an attribute-only change shows on it
    parseAuqMenu: (lines: string[], opts?: { mutedRows?: boolean[] }) => {
      h.menuParses++;
      if (!has(lines, "MENU")) return null;
      const muted = Boolean(opts?.mutedRows?.some(Boolean));
      return { source: "permission", options: [{ label: "Yes" }, { label: "No" }], pendingText: muted ? "grey" : "plain" };
    },
    parseAuqMenuWithScrollback: () => null,
    menuScreenKey: (menu: { pendingText?: string }) => `menu:${menu.pendingText}`,
  };
});

import { PtyLiveStatus } from "../terminal/PtyLiveStatus";

const flush = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/** New bytes that draw `rows`, then two polls (a changed screen is read again to settle). */
async function step(rows: Row[], bytes = "x") {
  h.rows = rows;
  h.stream?.({ type: "data", chunk: bytes });
  await flush(250);
}

function mount() {
  const calls = {
    status: [] as unknown[],
    menu: [] as unknown[],
    plugin: [] as unknown[],
    usage: [] as unknown[],
    feedback: [] as unknown[],
  };
  render(
    <PtyLiveStatus
      sessionId="s-b408"
      ready
      onStatus={(s) => calls.status.push(s)}
      onMenu={(m) => calls.menu.push(m)}
      onPluginTui={(p) => calls.plugin.push(p)}
      onUsageTui={(u) => calls.usage.push(u)}
      onFeedbackTui={(f) => calls.feedback.push(f)}
    />,
  );
  return calls;
}

beforeEach(() => {
  vi.useFakeTimers();
  h.rows = [];
  h.hold = false;
  h.pending = [];
  h.sgr = [];
  h.sgrReturns = [];
  h.stream = null;
  h.backlog = { data: "", last_seq: 0 };
  h.menuParses = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("B408 (3) a Claude Code screen of its own retires what it covers", () => {
  it("a status published before the /usage report opens is withdrawn (a guard: the unsettled scan between already did)", async () => {
    const calls = mount();
    await flush(50);
    await step([{ text: "STATUS" }]);
    expect(calls.status.at(-1)).toEqual(STATUS);
    await step([{ text: "USAGE" }]);
    expect(calls.usage.at(-1)).toEqual({ kind: "usage" });
    expect(calls.status.at(-1)).toBeNull();
  });

  it("a card shown before a /plugin screen is retired", async () => {
    const calls = mount();
    await flush(50);
    await step([{ text: "MENU" }]);
    expect(calls.menu.at(-1)).toMatchObject({ source: "permission" });
    await step([{ text: "PLUGIN" }]);
    expect(calls.plugin.at(-1)).toEqual({ tabs: [], rows: [] });
    expect(calls.menu.at(-1)).toBeNull();
  });

  it("a card stays while the report on screen also draws a menu (B323: it still asks)", async () => {
    const calls = mount();
    await flush(50);
    await step([{ text: "MENU" }]);
    await step([{ text: "USAGE" }, { text: "❯ 1. Yes" }]);
    expect(calls.usage.at(-1)).toMatchObject({ asks: true });
    expect(calls.menu.at(-1)).toMatchObject({ source: "permission" });
  });

  it("a /plugin screen replaced by /feedback is retired", async () => {
    const calls = mount();
    await flush(50);
    await step([{ text: "PLUGIN" }]);
    expect(calls.plugin.at(-1)).not.toBeNull();
    await step([{ text: "FEEDBACK" }]);
    expect(calls.feedback.at(-1)).toEqual({ kind: "feedback" });
    expect(calls.plugin.at(-1)).toBeNull();
  });
});

describe("B408 (1) a row changing only its colour is read", () => {
  it("a permission row turning grey under the same text reaches the card", async () => {
    const calls = mount();
    await flush(50);
    await step([{ text: "MENU" }, { text: "description" }], "\x1b[0mMENU");
    expect(calls.menu.at(-1)).toMatchObject({ pendingText: "plain" });
    await step([{ text: "MENU" }, { text: "description", grey: true }], "\x1b[38;2;128;128;128mdescription");
    expect(calls.menu.at(-1)).toMatchObject({ pendingText: "grey" });
    // the watch only notes the SGR: xterm's own handler must still apply it
    expect(h.sgrReturns.length).toBeGreaterThan(0);
    expect(h.sgrReturns.every((r) => r === false)).toBe(true);
  });

  it("an SGR and the text it styles in two PTY chunks, a scan between them", async () => {
    const calls = mount();
    await flush(50);
    await step([{ text: "MENU" }, { text: "description" }], "\x1b[0mMENU");
    expect(calls.menu.at(-1)).toMatchObject({ pendingText: "plain" });
    // chunk 1: the SGR alone (nothing redrawn yet); chunk 2: the row, no SGR of its own
    await step([{ text: "MENU" }, { text: "description" }], "\x1b[38;2;128;128;128m");
    await step([{ text: "MENU" }, { text: "description", grey: true }], "description");
    expect(calls.menu.at(-1)).toMatchObject({ pendingText: "grey" });
  });

  it("bytes that change neither text nor attributes do not run the parsers", async () => {
    mount();
    await flush(50);
    await step([{ text: "alpha" }]);
    const before = h.menuParses;
    // no SGR in the bytes: one compare
    await step([{ text: "alpha" }], "\x1b[?25l");
    // SGR, but every row reads the same after the sweep
    await step([{ text: "alpha" }], "\x1b[0m");
    expect(h.menuParses).toBe(before);
  });
});

describe("B408 (4) the replayed screen is read once the terminal applied it", () => {
  it("a poll while the backlog is still being parsed does not consume the read", async () => {
    h.hold = true;
    h.backlog = { data: "REPLAY", last_seq: 2 };
    const calls = mount();
    // the backlog is written; polls run while the terminal is still parsing it
    await flush(400);
    expect(h.pending.map((p) => p.data)).toEqual(["REPLAY"]);
    expect(calls.status).toEqual([]);
    // the terminal applies it
    h.rows = [{ text: "STATUS" }];
    h.hold = false;
    for (const p of h.pending.splice(0)) p.cb?.();
    await flush(250);
    expect(calls.status.at(-1)).toEqual(STATUS);
  });

  it("chunks queued during the replay mark the screen when they are applied", async () => {
    h.hold = true;
    h.backlog = { data: "REPLAY", last_seq: 2 };
    let resolveBacklog: (b: { data: string; last_seq: number }) => void = () => {};
    const tauri = await import("@/lib/tauri");
    vi.mocked(tauri.readSessionBacklog).mockImplementationOnce(
      () => new Promise((r) => (resolveBacklog = r as typeof resolveBacklog)) as ReturnType<typeof tauri.readSessionBacklog>,
    );
    const calls = mount();
    await flush(50);
    h.stream?.({ type: "data", chunk: "LIVE", seq: 3 });
    resolveBacklog({ data: "REPLAY", last_seq: 2 });
    await flush(400);
    expect(h.pending.map((p) => p.data)).toEqual(["REPLAY", "LIVE"]);
    h.hold = false;
    // the backlog is applied on the old rows: read, nothing to publish
    h.pending.shift()?.cb?.();
    await flush(250);
    expect(calls.status).toEqual([]);
    // the live chunk queued behind it draws the status, and is read once applied
    h.rows = [{ text: "STATUS" }];
    h.pending.shift()?.cb?.();
    await flush(250);
    expect(calls.status.at(-1)).toEqual(STATUS);
  });
});
