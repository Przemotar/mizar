// B183 (15): which checklist rows ticked done WHILE the list was showing.
//
// A row that turns `completed` from any other state, between two renders of a mounted list, is
// live for `LIVE_MS` (its check pops, its strike draws in). The first render only records the
// statuses, so a resumed checklist - every row already done - plays nothing; a row that arrives
// already done (it was never seen open) plays nothing either. Motion Off: nothing is ever live.

import { useEffect, useState } from "react";
import { motionEnabled } from "@/lib/motion";
import { LIVE_MS } from "@/lib/use-live-change";

export interface Tickable {
  id: string | null;
  status: string;
}

const signature = (rows: Tickable[]) => rows.map((r) => `${r.id ?? ""}=${r.status}`).join("\n");

/** The ids that just ticked done, and a stamp that changes with each new tick (a React key). */
export function useLiveTicks(rows: Tickable[], ms = LIVE_MS): { ticked: ReadonlySet<string>; stamp: number } {
  const sig = signature(rows);
  const [prev, setPrev] = useState(sig);
  const [ticked, setTicked] = useState<{ ids: ReadonlySet<string>; stamp: number }>({ ids: new Set(), stamp: 0 });
  if (prev !== sig) {
    setPrev(sig);
    if (motionEnabled()) {
      const before = new Map(prev.split("\n").filter(Boolean).map((l) => l.split("=") as [string, string]));
      const ids = rows
        .filter((r) => r.id && r.status === "completed" && before.has(r.id) && before.get(r.id) !== "completed")
        .map((r) => r.id!);
      if (ids.length > 0) setTicked((t) => ({ ids: new Set([...t.ids, ...ids]), stamp: t.stamp + 1 }));
    }
  }
  useEffect(() => {
    if (ticked.ids.size === 0) return;
    const t = window.setTimeout(() => setTicked((cur) => ({ ids: new Set(), stamp: cur.stamp })), ms);
    return () => window.clearTimeout(t);
  }, [ticked.stamp, ticked.ids.size, ms]);
  return { ticked: ticked.ids, stamp: ticked.stamp };
}
