// @vitest-environment jsdom
//
// E11 / B640: restored panes draw their histories one at a time, a frame apart, and not under his
// typing; a lone resume draws at once; a pane closed before its turn draws nothing and does not hold
// the queue.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// a fresh copy per test: the fake clock starts over each test, his last key must too
let drawHistoryInTurn: typeof import("@/lib/history-turns").drawHistoryInTurn;

// the module's own numbers: a 300 ms pause in his typing lets a history draw; a turn waits at most 2 s
const QUIET_MS = 300;
const MAX_WAIT_MS = 2000;

let frames: Array<() => void> = [];
const frame = () => {
  const run = frames;
  frames = [];
  run.forEach((f) => f());
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  vi.resetModules();
  ({ drawHistoryInTurn } = await import("@/lib/history-turns"));
  (await import("@/lib/last-input")).msSinceInput(); // listening, as the app is once a pane opened
  vi.advanceTimersByTime(MAX_WAIT_MS);
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    frames.push(cb);
    return frames.length;
  });
});
afterEach(() => {
  // drain whatever a test left queued
  for (let i = 0; i < 10; i++) {
    frame();
    vi.advanceTimersByTime(MAX_WAIT_MS);
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("E11 B640: one history per frame", () => {
  it("the first draws at once, the next only after two frames", () => {
    const drawn: string[] = [];
    drawHistoryInTurn(() => drawn.push("a"));
    drawHistoryInTurn(() => drawn.push("b"));
    drawHistoryInTurn(() => drawn.push("c"));
    expect(drawn).toEqual(["a"]);
    frame();
    vi.advanceTimersByTime(0);
    expect(drawn).toEqual(["a"]);
    frame();
    vi.advanceTimersByTime(0);
    expect(drawn).toEqual(["a", "b"]);
    frame();
    frame();
    vi.advanceTimersByTime(0);
    expect(drawn).toEqual(["a", "b", "c"]);
  });

  it("a cancelled turn draws nothing and the next one takes its place", () => {
    const drawn: string[] = [];
    drawHistoryInTurn(() => drawn.push("a"));
    const cancel = drawHistoryInTurn(() => drawn.push("b"));
    drawHistoryInTurn(() => drawn.push("c"));
    cancel();
    frame();
    frame();
    vi.advanceTimersByTime(0);
    expect(drawn).toEqual(["a", "c"]);
  });

  it("with no frames (a hidden window) the queue still moves", () => {
    const drawn: string[] = [];
    drawHistoryInTurn(() => drawn.push("a"));
    drawHistoryInTurn(() => drawn.push("b"));
    vi.advanceTimersByTime(400);
    expect(drawn).toEqual(["a", "b"]);
  });

  it("once the queue is empty, a later resume draws at once", () => {
    const drawn: string[] = [];
    drawHistoryInTurn(() => drawn.push("a"));
    frame();
    frame();
    vi.advanceTimersByTime(0);
    drawHistoryInTurn(() => drawn.push("b"));
    expect(drawn).toEqual(["a", "b"]);
  });

  it("a turn waits for a pause in his typing", () => {
    const drawn: string[] = [];
    window.dispatchEvent(new Event("input"));
    drawHistoryInTurn(() => drawn.push("a"));
    expect(drawn).toEqual([]);
    vi.advanceTimersByTime(QUIET_MS / 2);
    window.dispatchEvent(new Event("input"));
    vi.advanceTimersByTime(QUIET_MS - 10);
    expect(drawn).toEqual([]);
    vi.advanceTimersByTime(20);
    expect(drawn).toEqual(["a"]);
  });

  it("typing that never pauses holds a turn no longer than MAX_WAIT_MS", () => {
    const drawn: string[] = [];
    window.dispatchEvent(new Event("input"));
    drawHistoryInTurn(() => drawn.push("a"));
    for (let t = 0; t < MAX_WAIT_MS - 100; t += 80) {
      vi.advanceTimersByTime(80);
      window.dispatchEvent(new Event("input"));
    }
    expect(drawn).toEqual([]);
    for (let t = 0; t < 300; t += 80) {
      vi.advanceTimersByTime(80);
      window.dispatchEvent(new Event("input"));
    }
    expect(drawn).toEqual(["a"]);
  });
});

// B640 part 3 (2): a pane's list mounts in a later turn, behind its first paint
const LATER_MAX_WAIT_MS = 8000;

describe("E11 B640 part 3: a list mounts after every first paint", () => {
  it("a later turn waits until no first paint is queued", () => {
    const drawn: string[] = [];
    drawHistoryInTurn(() => drawn.push("a"));
    drawHistoryInTurn(() => drawn.push("list a"), { later: true });
    drawHistoryInTurn(() => drawn.push("b"));
    for (let i = 0; i < 4; i++) {
      frame();
      frame();
      vi.advanceTimersByTime(0);
    }
    expect(drawn).toEqual(["a", "b", "list a"]);
  });

  it("a later turn waits through typing longer than a first paint, then draws", () => {
    const drawn: string[] = [];
    window.dispatchEvent(new Event("input"));
    drawHistoryInTurn(() => drawn.push("list"), { later: true });
    for (let t = 0; t < MAX_WAIT_MS + 500; t += 80) {
      vi.advanceTimersByTime(80);
      window.dispatchEvent(new Event("input"));
    }
    expect(drawn).toEqual([]);
    for (let t = 0; t < LATER_MAX_WAIT_MS; t += 80) {
      vi.advanceTimersByTime(80);
      window.dispatchEvent(new Event("input"));
    }
    expect(drawn).toEqual(["list"]);
  });

  it("a cancelled later turn (the pane mounted its list on his reach) draws nothing", () => {
    const drawn: string[] = [];
    const cancel = drawHistoryInTurn(() => drawn.push("list"), { later: true });
    expect(drawn).toEqual(["list"]); // nothing else queued, no typing: at once
    cancel();
    window.dispatchEvent(new Event("input"));
    const cancel2 = drawHistoryInTurn(() => drawn.push("list 2"), { later: true });
    cancel2();
    vi.advanceTimersByTime(LATER_MAX_WAIT_MS);
    expect(drawn).toEqual(["list"]);
  });
});
