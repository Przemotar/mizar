// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useThrottledText } from "../use-throttled-text";

afterEach(() => vi.useRealTimers());

describe("useThrottledText — correctness (no text loss)", () => {
  it("returns the initial text immediately", () => {
    const { result } = renderHook(() => useThrottledText("init", 100));
    expect(result.current).toBe("init");
  });

  it("trailing edge shows the LATEST text after a burst, not a stale value", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ t }: { t: string }) => useThrottledText(t, 100),
      { initialProps: { t: "a" } },
    );
    // Burst of updates inside the throttle window — only a trailing timer is scheduled.
    act(() => rerender({ t: "ab" }));
    act(() => rerender({ t: "abc" }));
    // Fire the trailing timer: must reveal the most recent text ("abc"), no loss.
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(result.current).toBe("abc");
  });

  it("updates immediately when an update arrives after a full idle interval", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ t }: { t: string }) => useThrottledText(t, 100),
      { initialProps: { t: "x" } },
    );
    // Let the mount's trailing timer fire, then stay idle a full interval, so the
    // next update sees elapsed >= interval and applies on the leading edge.
    act(() => {
      vi.advanceTimersByTime(250);
    });
    act(() => rerender({ t: "y" }));
    expect(result.current).toBe("y");
  });

  it("eventually converges to the final text (no permanent staleness)", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ t }: { t: string }) => useThrottledText(t, 100),
      { initialProps: { t: "1" } },
    );
    act(() => rerender({ t: "12" }));
    act(() => rerender({ t: "123" }));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current).toBe("123");
  });
});
