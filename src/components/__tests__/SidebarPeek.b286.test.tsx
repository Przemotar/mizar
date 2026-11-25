// @vitest-environment jsdom
//
// B286 (owner 2026-10-22: "it does not disappear at once when the pointer leaves"): the hover overlay
// closed 300 ms after the pointer left. Now 120 ms - still enough to cross from the toggle into the
// overlay, whose pointer-enter cancels the close; a menu or a field inside still holds it open, and
// pinning from it closes the overlay in the same render the column appears (lib/animate-layout.ts
// keeps the column in place, animate-layout.b286.test.tsx).
//
// FAILS BEFORE: the first case - the overlay was still open 130 ms after the pointer left.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useSidebarPin, PEEK_OPEN_MS } from "@/components/shell/useSidebarPin";
import { useTabsStore } from "@/stores/tabsStore";

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(window, "innerWidth", { value: 1600, configurable: true });
  useTabsStore.setState({ sidebarCollapsed: true } as never);
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function openOverlay() {
  const hook = renderHook(() => useSidebarPin(1600));
  act(() => hook.result.current.peekStart());
  act(() => void vi.advanceTimersByTime(PEEK_OPEN_MS + 10));
  expect(hook.result.current.peek).toBe(true);
  return hook;
}

describe("B286 - the hover overlay's close and the pin from it", () => {
  it("closes about 120 ms after the pointer leaves the overlay, not 300", () => {
    const { result } = openOverlay();
    act(() => result.current.overlayLeave());
    act(() => void vi.advanceTimersByTime(100));
    expect(result.current.peek).toBe(true);
    act(() => void vi.advanceTimersByTime(30));
    expect(result.current.peek).toBe(false);
  });

  it("leaving the toggle into the overlay: the overlay's pointer-enter cancels the close", () => {
    const { result } = openOverlay();
    act(() => result.current.peekCancel()); // the pointer left the toggle
    act(() => void vi.advanceTimersByTime(40));
    act(() => result.current.overlayEnter()); // ... onto the overlay underneath
    act(() => void vi.advanceTimersByTime(500));
    expect(result.current.peek).toBe(true);
  });

  it("a field focused inside holds it open past the delay; it closes once the field lets go", () => {
    const { result } = openOverlay();
    const root = document.createElement("div");
    const input = document.createElement("input");
    root.appendChild(input);
    document.body.appendChild(root);
    result.current.peekRef.current = root;
    input.focus();
    act(() => result.current.overlayLeave());
    act(() => void vi.advanceTimersByTime(400));
    expect(result.current.peek).toBe(true);
    input.blur();
    act(() => void vi.advanceTimersByTime(130));
    expect(result.current.peek).toBe(false);
  });

  it("the toggle pins it: the overlay goes in the same render the column comes, and the hover stays quiet", () => {
    const { result } = openOverlay();
    act(() => result.current.toggle());
    expect(result.current.pinned).toBe(true);
    expect(result.current.peek).toBe(false);
    // B175: the pointer still rests on the toggle; once hidden again its hover must not slide it back
    act(() => result.current.toggle());
    act(() => result.current.peekStart());
    act(() => void vi.advanceTimersByTime(PEEK_OPEN_MS + 50));
    expect(result.current.peek).toBe(false);
  });
});
