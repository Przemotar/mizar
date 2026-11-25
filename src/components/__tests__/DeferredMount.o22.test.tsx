// @vitest-environment jsdom
//
// O22 (T1761's cost): Virtuoso unmounts a row that leaves its window, so a tool body the operator had
// already seen came back as a flat 80 px placeholder - and everything under it moved (a restored
// scrollTop landed +202 px off on the perf-harness survival probe). DeferredMount now remembers the
// height a keyed body drew and reserves exactly that the next time.
// FAILS BEFORE: the second placeholder reserved the flat minHeight.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { DeferredMount, rememberedHeight } from "../claude/tools/DeferredMount";

let intersect: ((v: boolean) => void) | null = null;
class FakeIO {
  constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {
    intersect = (v) => this.cb([{ isIntersecting: v }]);
  }
  observe() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", FakeIO);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.textContent === "body" ? 312 : 0;
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  intersect = null;
});

describe("O22: a deferred body reserves the height it drew last time", () => {
  it("remembers the drawn height and reserves it when the row comes back", () => {
    const first = render(
      <DeferredMount minHeight={80} heightKey="tu_1">
        <div>body</div>
      </DeferredMount>,
    );
    expect(screen.getByTestId("diff-deferred").style.minHeight).toBe("80px");
    act(() => intersect!(true));
    expect(screen.getByText("body")).toBeTruthy();
    expect(rememberedHeight("tu_1")).toBe(312);
    first.unmount();

    // Virtuoso mounts the row again, off screen: the placeholder is the body's own height.
    render(
      <DeferredMount minHeight={80} heightKey="tu_1">
        <div>body</div>
      </DeferredMount>,
    );
    expect(screen.getByTestId("diff-deferred").style.minHeight).toBe("312px");
  });

  it("without a key it keeps the estimate and adds no wrapper", () => {
    const { container } = render(
      <DeferredMount minHeight={120}>
        <p>plain</p>
      </DeferredMount>,
    );
    expect(screen.getByTestId("diff-deferred").style.minHeight).toBe("120px");
    act(() => intersect!(true));
    expect(container.firstElementChild?.tagName).toBe("P");
  });
});
