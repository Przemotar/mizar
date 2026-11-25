// s839 (owner: "all of this should stay snappy even with 4 sessions open") — mount the expensive part of a
// card only once it is near the viewport.
//
// Why this exists. The stream is already windowed (react-virtuoso), but the window is deliberately
// generous: `increaseViewportBy={{ top: 3000, bottom: 2000 }}` keeps ~5000px of units mounted so a
// fast scroll lands on drawn content. That is the right call for prose — and the wrong one for a
// diff: MEASURED on the owner's own transcript (tests/perf/stream-render.perf.test.tsx, 165 units,
// one pane), turning "File diffs: Expanded" ON took the pane from 10,482 DOM nodes to 27,725 and
// fired 39 `git_file_diff` IPCs — one git subprocess per mounted Bash row, on rows the operator
// could not see. Four panes multiply both.
//
// So the window stays generous for everything cheap, and the costly bodies get a second, tighter
// gate: an IntersectionObserver with a `rootMargin` of one screen. Off screen the card is a
// placeholder of the height the content will take, which is why nothing jumps when it fills in.
//
// Once shown, a card stays shown — re-deferring a card the operator scrolled past would make
// scrolling BACK a second render, and an unmount would lose the diff's own expand state.
//
// No IntersectionObserver (jsdom in the ordinary test suite, a very old webview): render the
// children. Deferring is an optimisation, never a reason for content to be missing.
//
// O22 (T1761's cost, measured with perf-harness's survival probe): Virtuoso unmounts a row that leaves
// its window, so a body the operator HAD seen comes back as a placeholder - and a placeholder that is
// not the body's height moves everything under it: restoring a scrollTop landed +202 px off with a
// flat reserve. With a `heightKey`, the height a body had once drawn is remembered and reserved
// exactly the next time it is deferred.

import { useEffect, useRef, useState, type ReactNode } from "react";

/** O22: the drawn height of every body seen, by key; bounded, oldest first out. */
const seenHeights = new Map<string, number>();
const SEEN_CAP = 4000;

function rememberHeight(key: string, h: number) {
  if (!(h > 0)) return;
  seenHeights.delete(key);
  seenHeights.set(key, h);
  if (seenHeights.size > SEEN_CAP) seenHeights.delete(seenHeights.keys().next().value!);
}

/** Test seam: the height remembered for a key, if any. */
export function rememberedHeight(key: string): number | undefined {
  return seenHeights.get(key);
}

/** One screen of pre-mount: the body is ready before the operator's scroll reaches it. */
const ROOT_MARGIN = "800px 0px";

export function DeferredMount({
  minHeight,
  heightKey,
  children,
}: {
  /** Height the placeholder reserves — the content's own estimated height, so nothing jumps. */
  minHeight: number;
  /** O22: a stable id of the body (a tool_use id); its drawn height is reserved next time. */
  heightKey?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [shown, setShown] = useState(() => typeof IntersectionObserver === "undefined");

  // O22: once shown, keep the body's drawn height for the next time this row is deferred.
  useEffect(() => {
    if (!shown || !heightKey) return;
    const el = bodyRef.current;
    if (!el) return;
    rememberHeight(heightKey, el.offsetHeight);
    if (typeof ResizeObserver === "undefined") return;
    // B395: the observer's own box, not a read of the element: in a window resize this callback runs
    // after other observers wrote to the DOM, and `offsetHeight` forced a layout for every body.
    const ro = new ResizeObserver((entries) => {
      const box = entries[0]?.borderBoxSize?.[0]?.blockSize;
      rememberHeight(heightKey, box !== undefined ? Math.round(box) : el.offsetHeight);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [shown, heightKey]);

  useEffect(() => {
    if (shown) return;
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setShown(true);
      },
      { rootMargin: ROOT_MARGIN },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [shown]);

  // Once shown the observer is gone and so is the wrapper: a shown card is EXACTLY the DOM it was
  // before this component existed, which is what keeps the surrounding layout (and the tests that
  // read it) honest about the shape they describe. With a heightKey there is one plain block
  // wrapper, the box whose height is remembered.
  if (shown) return heightKey ? <div ref={bodyRef}>{children}</div> : <>{children}</>;
  const reserve = (heightKey && seenHeights.get(heightKey)) || minHeight;
  return (
    <div
      ref={ref}
      data-testid="diff-deferred"
      aria-hidden
      style={{ minHeight: reserve, borderRadius: 4, background: "var(--bg-elevated)", opacity: 0.35 }}
    />
  );
}
