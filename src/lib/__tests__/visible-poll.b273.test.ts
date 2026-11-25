// @vitest-environment jsdom
//
// B273: a pane's poll rests while the window is hidden and catches up the moment it shows; panes
// asking the same question at once share one answer.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { pollWhileVisible, sharedByKey, __resetSharedByKeyForTests } from "../visible-poll";

let state: "visible" | "hidden" = "visible";
beforeEach(() => {
  vi.useFakeTimers();
  state = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  __resetSharedByKeyForTests();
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

describe("sharedByKey", () => {
  it("four panes asking about one folder at once start one call", async () => {
    const call = vi.fn(() => Promise.resolve("main"));
    const answers = await Promise.all([1, 2, 3, 4].map(() => sharedByKey("git:/mock/repo", 2000, call)));
    expect(call).toHaveBeenCalledTimes(1);
    expect(answers).toEqual(["main", "main", "main", "main"]);
  });

  it("a later tick asks again, and another folder is its own call", async () => {
    const call = vi.fn(() => Promise.resolve("x"));
    await sharedByKey("git:/mock/a", 2000, call);
    await sharedByKey("git:/mock/b", 2000, call);
    vi.advanceTimersByTime(2500);
    await sharedByKey("git:/mock/a", 2000, call);
    expect(call).toHaveBeenCalledTimes(3);
  });

  it("a failed call is not shared with the next caller", async () => {
    const bad = vi.fn(() => Promise.reject(new Error("no git")));
    await expect(sharedByKey("git:/mock/c", 2000, bad)).rejects.toThrow();
    const good = vi.fn(() => Promise.resolve("ok"));
    await expect(sharedByKey("git:/mock/c", 2000, good)).resolves.toBe("ok");
  });
});
