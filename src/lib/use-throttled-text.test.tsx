// @vitest-environment jsdom
//
// Test-net for useThrottledText (s122 Bug E) — throttles streaming text to ~10 updates/sec so heavy
// Markdown re-renders don't thrash. Pins the leading edge (first change applies immediately) and the
// trailing edge (rapid changes coalesce, then the LATEST value fires after the interval — not a stale one).

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useThrottledText } from "./use-throttled-text";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useThrottledText", () => {
  it("returns the initial text right away", () => {
    const { result } = renderHook(({ t }) => useThrottledText(t, 100), { initialProps: { t: "hello" } });
    expect(result.current).toBe("hello");
  });

  it("coalesces rapid updates and fires the LATEST value on the trailing edge", () => {
    const { result, rerender } = renderHook(({ t }) => useThrottledText(t, 100), { initialProps: { t: "a" } });
    expect(result.current).toBe("a");

    // rapid updates within the interval → throttled value should NOT jump per-change
    act(() => { rerender({ t: "ab" }); });
    act(() => { rerender({ t: "abc" }); });
    // still within the interval — the trailing timer hasn't fired yet
    expect(result.current).toBe("a");

    // advance past the interval → the trailing edge applies the LATEST captured text
    act(() => { vi.advanceTimersByTime(120); });
    expect(result.current).toBe("abc");
  });

  it("applies a change immediately once the interval has elapsed (leading edge)", () => {
    const { result, rerender } = renderHook(({ t }) => useThrottledText(t, 100), { initialProps: { t: "x" } });
    act(() => { vi.advanceTimersByTime(200); }); // let the interval fully elapse
    act(() => { rerender({ t: "y" }); });
    expect(result.current).toBe("y"); // enough time passed → immediate
  });
});
