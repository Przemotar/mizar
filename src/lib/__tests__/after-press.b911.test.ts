// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { afterPress } from "../after-press";

afterEach(() => vi.useRealTimers());

describe("B911 - a view that changes on a blur waits for the click it came with", () => {
  it("runs at once with no button down", () => {
    const run = vi.fn();
    afterPress(run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("during a press it runs once, after the button is up and its click was dispatched", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    window.dispatchEvent(new Event("pointerdown"));
    afterPress(run);
    expect(run).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("pointerup"));
    expect(run).not.toHaveBeenCalled(); // the click comes in the same task
    vi.runAllTimers();
    expect(run).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("pointerup"));
    vi.runAllTimers();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
