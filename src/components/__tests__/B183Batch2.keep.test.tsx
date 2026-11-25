// @vitest-environment jsdom
//
// B183 (13, SPEC item 13 - "collapse keeps your place"): measured first (gate b183-13-keep): the
// pane's "Collapse all" folded the groups above the line he read and the text jumped 37 px up - B27's
// anchor follows the pane's size only. Now the reading row is put back in the same commit; pinned to
// the end, nothing is touched. The group's summary count cross-fades only when it changes live.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act, renderHook } from "@testing-library/react";
import { NewActionGroup } from "@/components/conversation/NewConversation";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import { keepPlace, readReadingRow, __scrollParts } from "@/components/claude/messages/transcript-scroll";
import { usePaneExpandStore } from "@/stores/paneExpandStore";
import type { GroupItem } from "@/lib/action-grouping";

beforeEach(() => {
  document.documentElement.removeAttribute("data-motion");
  usePaneExpandStore.setState({ bySession: {} });
});
afterEach(() => cleanup());

/** A fake scroller: rows of 100 px, the first `fold` px above row `foldAbove` can vanish (a group folding). */
function scroller() {
  const el = document.createElement("div");
  const st = { top: 950, fold: 0, foldAbove: 10 };
  Object.defineProperty(el, "scrollTop", { get: () => st.top, set: (v: number) => void (st.top = v), configurable: true });
  Object.defineProperty(el, "scrollHeight", { get: () => 4000 - st.fold, configurable: true });
  Object.defineProperty(el, "clientHeight", { get: () => 600, configurable: true });
  el.getBoundingClientRect = () => ({ top: 0, bottom: 600 }) as DOMRect;
  for (let i = 0; i < 40; i++) {
    const row = document.createElement("div");
    row.setAttribute("data-index", String(i));
    row.getBoundingClientRect = () => {
      const top = i * 100 - (i >= st.foldAbove ? st.fold : 0) - st.top;
      return { top, bottom: top + 100 } as DOMRect;
    };
    el.appendChild(row);
  }
  document.body.appendChild(el);
  return { el, st };
}

describe("B183 (13): a fold above the line he reads keeps that line still", () => {
  it("the reading row is the first one that starts in view, not the one cut by the top edge", () => {
    const { el } = scroller();
    expect(readReadingRow(el)).toEqual({ kind: "row", index: "10", offset: 50 });
  });

  it("THE MEASUREMENT: a group above folds 37 px - the row is put back at once", () => {
    const { el, st } = scroller();
    const a = readReadingRow(el);
    st.fold = 37;
    const stop = keepPlace(el, a);
    stop();
    expect(st.top).toBe(950 - 37);
    expect(readReadingRow(el)).toEqual(a);
  });

  it("REVIEW: the correction keeps checking a few frames, but his own wheel (or press, or key) ends it", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let id = 0;
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => (frames.set(++id, cb), id));
    const caf = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((n) => void frames.delete(n));
    const run = () => {
      const due = [...frames.values()];
      frames.clear();
      due.forEach((cb) => cb(0));
    };
    try {
      // without him: a later re-measure (Virtuoso) is corrected on the next frame
      const one = scroller();
      const a = readReadingRow(one.el);
      const stopOne = keepPlace(one.el, a);
      one.st.fold = 20;
      run();
      expect(one.st.top).toBe(950 - 20);
      stopOne();
      one.el.remove();
      // he wheels ~70 ms in: the next frame leaves his scroll alone
      const two = scroller();
      keepPlace(two.el, readReadingRow(two.el));
      two.el.dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));
      two.st.top += 120;
      run();
      expect(two.st.top).toBe(950 + 120);
      expect(frames.size).toBe(0); // the loop is over
    } finally {
      raf.mockRestore();
      caf.mockRestore();
    }
  });

  it("through the pane's command: the row read before it is the row after it; pinned to the end, nothing moves", () => {
    const { el, st } = scroller();
    const follow = { current: false };
    renderHook(() => __scrollParts.useKeepPlaceOnExpandAll(el, "s-keep", follow));
    // the groups fold when the command lands (a listener after the hook's own)
    const unsub = usePaneExpandStore.subscribe(() => void (st.fold += 37));
    act(() => usePaneExpandStore.getState().setAll("s-keep", false));
    expect(st.top).toBe(950 - 37);
    // another pane's command does nothing here
    act(() => usePaneExpandStore.getState().setAll("s-other", false));
    expect(st.top).toBe(950 - 37); // its fold is not this pane's: no correction
    unsub();
    follow.current = true;
    const at = st.top;
    act(() => usePaneExpandStore.getState().setAll("s-keep", true));
    expect(st.top).toBe(at);
  });
});

describe("B183 (13): the group's count cross-fades on a live change only", () => {
  const S = "s-b183-13";
  const tool = (id: string): GroupItem =>
    ({ kind: "tool", msgId: "a1", block: { type: "tool_use", toolUseId: id, toolName: "Read", input: { file_path: `/mock/alpha/${id}.ts` }, result: { content: "ok", isError: false } } }) as GroupItem;
  const group = (n: number) => (
    <PaneSessionContext.Provider value={S}>
      <NewActionGroup items={Array.from({ length: n }, (_, i) => tool(`t${i}`))} />
    </PaneSessionContext.Provider>
  );
  // B395: the fade plays on the wrapper around the phrases (and their gloss), not on the phrases
  const summary = (c: HTMLElement) => c.querySelector("[data-testid='nc-group-fade']")!;

  it("a group that mounts with its count is still; a file read joining it now fades the count in (Read 2 files -> Read 3 files)", () => {
    const { container, rerender } = render(group(2));
    expect(summary(container).className).not.toContain("lc-b183-fade");
    const first = summary(container);
    rerender(group(3));
    expect(summary(container).className).toBe("lc-nc-ghfade lc-b183-fade");
    // B263: the SAME element plays it (no keyed remount: the summary changes with every tool row of
    // a streaming group); the next change restarts the fade by swapping to the twin class
    expect(summary(container)).toBe(first);
    rerender(group(3));
    expect(summary(container).className).toBe("lc-nc-ghfade lc-b183-fade"); // a re-render does not replay it
    rerender(group(4));
    expect(summary(container)).toBe(first);
    expect(summary(container).className).toBe("lc-nc-ghfade lc-b183-fade-b");
    rerender(group(5));
    expect(summary(container).className).toBe("lc-nc-ghfade lc-b183-fade");
  });

  it("Motion Off: the count changes with no fade", () => {
    document.documentElement.setAttribute("data-motion", "off");
    const { container, rerender } = render(group(2));
    rerender(group(3));
    expect(summary(container).className).not.toContain("lc-b183-fade");
  });
});
