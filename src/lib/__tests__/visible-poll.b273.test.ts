// @vitest-environment jsdom
//
// B273: a pane's poll rests while the window is hidden and catches up the moment it shows.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { pollWhileVisible } from "../visible-poll";
import { setWindowMinimized } from "../app-hidden";

let state: "visible" | "hidden" = "visible";
beforeEach(() => {
  vi.useFakeTimers();
  state = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
});
afterEach(() => vi.useRealTimers());

const setVisibility = (s: "visible" | "hidden") => {
  state = s;
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("pollWhileVisible", () => {
  it("runs at once and on every tick while visible", () => {
    const fn = vi.fn();
    const stop = pollWhileVisible(fn, 1000);
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3000);
    expect(fn).toHaveBeenCalledTimes(4);
    stop();
  });

  it("THE CASE: a hidden window skips the ticks, and showing it runs the poll at once", () => {
    const fn = vi.fn();
    const stop = pollWhileVisible(fn, 1000);
    setVisibility("hidden");
    vi.advanceTimersByTime(10_000);
    expect(fn).toHaveBeenCalledTimes(1);
    setVisibility("visible");
    expect(fn).toHaveBeenCalledTimes(2);
    stop();
  });

  it("I0048: a minimized window (its page never hides on WebView2) rests the poll too, and restoring it reads at once", () => {
    const fn = vi.fn();
    const stop = pollWhileVisible(fn, 1000);
    setWindowMinimized(true);
    vi.advanceTimersByTime(10_000);
    expect(fn).toHaveBeenCalledTimes(1);
    setWindowMinimized(false);
    expect(fn).toHaveBeenCalledTimes(2);
    stop();
  });

  it("stop ends the ticks and the visibility listener", () => {
    const fn = vi.fn();
    const stop = pollWhileVisible(fn, 1000);
    stop();
    vi.advanceTimersByTime(5000);
    setVisibility("hidden");
    setVisibility("visible");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
