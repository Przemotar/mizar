// @vitest-environment jsdom
//
// B183 batch 3: `useLiveChange` is live, not mounted - a mount (or a remount) with a finished state
// plays nothing; a change the predicate accepts plays once per change; Motion Off plays nothing.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { liveFadeClass, useChangedSinceMount, useLiveChange } from "../use-live-change";

function Probe({ v, accept }: { v: number; accept?: (a: number, b: number) => boolean }) {
  const { stamp, live } = useLiveChange(v, accept);
  const changed = useChangedSinceMount(v);
  return <span data-testid="p" data-stamp={stamp} data-live={live ? "1" : "0"} data-changed={changed ? "1" : "0"} />;
}

const probe = (c: HTMLElement) => c.querySelector("[data-testid='p']") as HTMLElement;

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-motion");
  vi.useRealTimers();
});

describe("B183 useLiveChange", () => {
  it("a mount with a value is not live; a later change is, once, and ends by itself", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<Probe v={3} />);
    expect(probe(container).dataset.live).toBe("0");
    expect(probe(container).dataset.stamp).toBe("0");
    expect(probe(container).dataset.changed).toBe("0");
    rerender(<Probe v={4} />);
    expect(probe(container).dataset.live).toBe("1");
    expect(probe(container).dataset.stamp).toBe("1");
    expect(probe(container).dataset.changed).toBe("1");
    act(() => vi.advanceTimersByTime(1100));
    expect(probe(container).dataset.live).toBe("0");
    rerender(<Probe v={5} />);
    expect(probe(container).dataset.stamp).toBe("2");
  });

  it("the predicate decides which changes count (here: only a rise)", () => {
    const up = (a: number, b: number) => b > a;
    const { container, rerender } = render(<Probe v={3} accept={up} />);
    rerender(<Probe v={2} accept={up} />);
    expect(probe(container).dataset.live).toBe("0");
    rerender(<Probe v={6} accept={up} />);
    expect(probe(container).dataset.live).toBe("1");
  });

  it("Motion Off: a change is never live", () => {
    document.documentElement.setAttribute("data-motion", "off");
    const { container, rerender } = render(<Probe v={3} />);
    rerender(<Probe v={4} />);
    expect(probe(container).dataset.live).toBe("0");
    expect(probe(container).dataset.stamp).toBe("0");
  });

  it("a remount with the changed value starts quiet again", () => {
    const { container, rerender, unmount } = render(<Probe v={3} />);
    rerender(<Probe v={4} />);
    unmount();
    const again = render(<Probe v={4} />);
    expect(probe(again.container).dataset.live).toBe("0");
    expect(container).toBeTruthy();
  });
});

describe("B263 liveFadeClass: a hot count restarts its fade on the same element", () => {
  it("no class when not live; the twin classes alternate by stamp so each change restarts the animation", () => {
    expect(liveFadeClass({ stamp: 0, live: false })).toBeUndefined();
    expect(liveFadeClass({ stamp: 3, live: false })).toBeUndefined();
    expect(liveFadeClass({ stamp: 1, live: true })).toBe("lc-b183-fade");
    expect(liveFadeClass({ stamp: 2, live: true })).toBe("lc-b183-fade-b");
    expect(liveFadeClass({ stamp: 3, live: true })).toBe("lc-b183-fade");
    expect(liveFadeClass({ stamp: 2, live: true }, "lc-x")).toBe("lc-x-b");
  });
});
