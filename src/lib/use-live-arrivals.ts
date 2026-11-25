// B183: which items of a small live list (the mid-turn tray, the composer's attachment chips) have
// just ARRIVED, so each can play its enter once.
//
// "Live, not mounted": the items present when the surface mounted are not arrivals (a pane back
// from the dock, a remount, a restored draft), and an item counts only for FRESH_MS after it first
// appeared - a re-render after that leaves it still. `skip` lets the caller say that this render's
// new items are not live either (a draft put back in one go). Motion Off / reduced motion: nothing
// is ever an arrival.
import { useRef } from "react";
import { motionEnabled } from "@/lib/motion";
import { FRESH_MS } from "@/lib/fresh-rows";

export function useLiveArrivals(keys: readonly string[], skip = false): (key: string) => boolean {
  const known = useRef<Set<string> | null>(null);
  const arrived = useRef(new Map<string, number>());
  if (known.current === null) known.current = new Set(keys);
  const now = Date.now();
  const live = !skip && motionEnabled();
  for (const k of keys) {
    if (known.current.has(k)) continue;
    known.current.add(k);
    if (live) arrived.current.set(k, now);
  }
  for (const [k, t] of arrived.current) if (now - t > FRESH_MS) arrived.current.delete(k);
  return (key) => {
    const t = arrived.current.get(key);
    return t !== undefined && now - t <= FRESH_MS;
  };
}
