// @vitest-environment jsdom
//
// The night of 31.12: an old conversation opened again kept a Stop button and "Add something for later" for good,
// its header and Claude Code idle. The box asked "does a turn run?" only when the session gave a sign; that answer
// also turns with time alone (a resumed pane quiet for a few seconds, a turn silent past its cap).

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTurnRuns } from "@/components/pane-input/use-turn-runs";
import { usePaneActivityStore } from "@/stores/paneActivityStore";

describe("useTurnRuns", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => {
    usePaneActivityStore.setState({ byTab: {} });
    vi.useRealTimers();
  });

  const activity = (over: object) => ({ byTab: { t1: { lastActivityTs: 1_000_000, lastEndTurnTs: 0, lastUserInputTs: 0, ...over } } });

  it("turns false when a resumed pane goes quiet, with no further sign from the session", () => {
    usePaneActivityStore.setState(activity({ resumeUnconfirmed: true }));
    let draws = 0;
    const h = renderHook(() => {
      draws++;
      return useTurnRuns("t1", "ready");
    });
    expect(h.result.current).toBe(true);
    act(() => void vi.advanceTimersByTime(30_000));
    expect(h.result.current).toBe(false);
    expect(draws).toBeLessThanOrEqual(3); // drawn when it turns, not at each tick
  });

  it("follows the session's signs at once, and a running turn stays running in silence", () => {
    const h = renderHook(() => useTurnRuns("t1", "ready"));
    expect(h.result.current).toBe(false);
    act(() => usePaneActivityStore.setState(activity({})));
    expect(h.result.current).toBe(true);
    act(() => void vi.advanceTimersByTime(30_000));
    expect(h.result.current).toBe(true);
    act(() => usePaneActivityStore.setState(activity({ lastEndTurnTs: 1_000_000 })));
    expect(h.result.current).toBe(false);
  });
});
