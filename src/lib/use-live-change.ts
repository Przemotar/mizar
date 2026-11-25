// B183 (batch 3): "live, not mounted" - the one question every finish moment asks.
//
// A finish effect (a check that pops, a count that cross-fades) plays only when the state changed
// WHILE this view was showing it. A mount, a remount (a virtualized row, a pane back from the dock)
// or a resumed history renders the end state with no motion. So the change is noticed during render
// (React's "adjust state while rendering", as `usePresence`): the first render only records the
// value, and a later value the predicate accepts bumps `stamp` and turns `live` on for `ms`.
//
// Callers key the animated element by `stamp` (so a second change replays it) and attach the
// animation class only while `live`. Under Motion Off or reduced motion nothing is ever live.

import { useEffect, useState } from "react";
import { motionEnabled } from "@/lib/motion";

/** How long a change stays live: past the longest one-shot (240 ms), with room for a gate to catch
 *  the motion part-way. The class only marks a mounted element, so a long window replays nothing. */
export const LIVE_MS = 1000;

export interface LiveChange {
  /** Bumped on every accepted live change; 0 before the first. A React key for the animated part. */
  stamp: number;
  /** True for `ms` after an accepted live change, while motion is on. */
  live: boolean;
}

export function useLiveChange<T>(
  value: T,
  accept: (prev: T, next: T) => boolean = (a, b) => !Object.is(a, b),
  ms = LIVE_MS,
): LiveChange {
  const [prev, setPrev] = useState(value);
  const [stamp, setStamp] = useState(0);
  const [live, setLive] = useState(false);
  if (!Object.is(prev, value)) {
    setPrev(value);
    if (accept(prev, value) && motionEnabled()) {
      setStamp((s) => s + 1);
      setLive(true);
    }
  }
  useEffect(() => {
    if (!live) return;
    const t = window.setTimeout(() => setLive(false), ms);
    return () => window.clearTimeout(t);
  }, [live, stamp, ms]);
  return { stamp, live };
}

/**
 * The class that plays a live count's cross-fade on the SAME element each time `change` bumps.
 * A keyed remount (`key={stamp}`) replays a CSS animation too, but a count that changes with every
 * tool row (the group summary, "Ran 12 scripts · ...") then rebuilds its element and a fresh
 * compositor layer per row: B263 measured it at ~15 ms of main-thread work per row with four panes
 * streaming (fade on: 778 ms/s, off: 583). Two identical keyframe sets (`lc-fade` / `lc-fade-b`)
 * alternate by the stamp's parity, which restarts the animation with a class swap and nothing else.
 * Not live: no class (Motion Off and a mount play nothing, as before).
 */
export function liveFadeClass(change: LiveChange, base = "lc-b183-fade"): string | undefined {
  if (!change.live) return undefined;
  return change.stamp % 2 === 0 ? `${base}-b` : base;
}

/**
 * True once `value` has changed at least once since it was first painted (the meters glide only
 * after that). `null` means "nothing painted": the first non-null value is the baseline, and a
 * return to `null` (the surface went away) starts over.
 */
export function useChangedSinceMount<T>(value: T | null): boolean {
  const [base, setBase] = useState<T | null>(value);
  const [changed, setChanged] = useState(false);
  if (value === null) {
    if (base !== null) setBase(null);
    if (changed) setChanged(false);
  } else if (base === null) {
    setBase(value);
  } else if (!changed && !Object.is(base, value)) {
    setChanged(true);
  }
  return changed && value !== null;
}
