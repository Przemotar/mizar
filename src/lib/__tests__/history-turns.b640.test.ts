// @vitest-environment jsdom
//
// E11 / B640: restored panes draw their histories one at a time, a frame apart, and not under his
// typing; a lone resume draws at once; a pane closed before its turn draws nothing and does not hold
// the queue.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { drawHistoryInTurn } from "@/lib/history-turns";

// the module's own numbers: a 300 ms pause in his typing lets a history draw; a turn waits at most 2 s
const QUIET_MS = 300;
const MAX_WAIT_MS = 2000;

let frames: Array<() => void> = [];
const frame = () => {
  const run = frames;
  frames = [];
  run.forEach((f) => f());
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
  // no key from an earlier test counts as recent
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
