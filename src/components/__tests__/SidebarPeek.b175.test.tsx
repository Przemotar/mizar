// @vitest-environment jsdom
//
// B175 (owner 2026-10-13): hovering the hidden sidebar's toggle slides the sidebar in. Found by the
// release gate: a CLICK on the toggle that hides the sidebar leaves the pointer on the toggle, and
// its hover slid the sidebar straight back. After a toggle, the hover is ignored until the pointer
// has been somewhere else.
//
// FAILS BEFORE: the first case opened the overlay 120 ms after the click.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useSidebarPin, PEEK_OPEN_MS } from "@/components/shell/useSidebarPin";
import { useTabsStore } from "@/stores/tabsStore";

beforeEach(() => {
  vi.useFakeTimers();
  // a wide window: below 1200 px the toggle pins by hand instead of hiding (lib/sidebar-pin.ts)
  Object.defineProperty(window, "innerWidth", { value: 1600, configurable: true });
  useTabsStore.setState({ sidebarCollapsed: false } as never);
});
afterEach(() => vi.useRealTimers());

describe("B175 - the hidden sidebar's hover", () => {
  it("a click that hides the sidebar does not slide it back while the pointer stays on the toggle", () => {
    const { result } = renderHook(() => useSidebarPin(1600));
    act(() => result.current.toggle());
    expect(result.current.pinned).toBe(false);
    act(() => result.current.peekStart());
    act(() => void vi.advanceTimersByTime(PEEK_OPEN_MS + 50));
    expect(result.current.peek).toBe(false);
  });

  it("once the pointer has moved elsewhere, hovering the toggle opens it", () => {
    const { result } = renderHook(() => useSidebarPin(1600));
    act(() => result.current.toggle());
    act(() => void document.body.dispatchEvent(new PointerEvent("pointermove", { bubbles: true })));
    act(() => result.current.peekStart());
    act(() => void vi.advanceTimersByTime(PEEK_OPEN_MS + 50));
    expect(result.current.peek).toBe(true);
  });

  it("Esc closes the overlay, and the hover does not reopen it while the pointer stays on the toggle", () => {
    const { result } = renderHook(() => useSidebarPin(1600));
    act(() => result.current.toggle());
    act(() => void document.body.dispatchEvent(new PointerEvent("pointermove", { bubbles: true })));
    act(() => result.current.peekStart());
    act(() => void vi.advanceTimersByTime(PEEK_OPEN_MS + 50));
    expect(result.current.peek).toBe(true);
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(result.current.peek).toBe(false);
    act(() => result.current.peekStart());
    act(() => void vi.advanceTimersByTime(PEEK_OPEN_MS + 50));
    expect(result.current.peek).toBe(false);
  });
});
