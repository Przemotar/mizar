// @vitest-environment jsdom
// A hidden WebKit window gives the page no animation frames: the start must not wait for them there.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { whenFirstPainted } from "@/lib/first-paint";

let frames: FrameRequestCallback[] = [];
const frame = () => {
  const now = frames;
  frames = [];
  for (const f of now) f(0);
};

describe("whenFirstPainted", () => {
  beforeEach(() => {
    frames = [];
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("a hidden window with no frames is ready once the page is mounted, and not before", () => {
    const root = document.createElement("div");
    const ready = vi.fn();
    whenFirstPainted(root, ready, false);
    vi.advanceTimersByTime(500);
    expect(ready).not.toHaveBeenCalled();
    root.append(document.createElement("main"));
    vi.advanceTimersByTime(20);
    expect(ready).toHaveBeenCalledTimes(1);
    frame();
    frame();
    expect(ready).toHaveBeenCalledTimes(1);
  });

  it("where a hidden window has frames it waits for the second one, mounted or not", () => {
    const root = document.createElement("div");
    root.append(document.createElement("main"));
    const ready = vi.fn();
    whenFirstPainted(root, ready, true);
    vi.advanceTimersByTime(500);
    frame();
    expect(ready).not.toHaveBeenCalled();
    frame();
    expect(ready).toHaveBeenCalledTimes(1);
  });
});
