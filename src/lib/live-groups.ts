// B415 (owner's pick 2026-11-01): which action groups belong to the turn that runs. Those stay open
// in the default "Folded when done" mode; every other group folds to its summary line.
//
// Review (2026-11-01) of the first cut, which took the LAST user row as the turn's start:
//   1. a user row that lands mid-turn (a message Claude Code delivers between tool calls, a worker's
//      report) moved the start and folded the turn's earlier groups while it still ran. The groups a
//      turn FOUND when it started are taken once, at the start, and kept for the whole turn; anything
//      that appears after it is the turn's own, whatever rows land in between.
//   2. a turn paused on a question card or a permission prompt is still the same turn - the steps
//      that led to the question are what he reads while he answers - and a brief gap in Claude Code's
//      spinner (a turn armed from the screen closes when the status line goes away) must not fold
//      the groups and open them again. The turn counts as running while a card asks him, and its end
//      is taken only after it has stayed ended for TURN_END_GRACE_MS.

import { useEffect, useState } from "react";
import type { RenderUnit } from "@/lib/action-grouping";

/** How long a turn must stay ended before its groups fold (a spinner gap is shorter). */
export const TURN_END_GRACE_MS = 1500;

/**
 * The groups a turn found when it started: they are earlier turns' and fold. `atMount`: the pane
 * opened on a turn already running (a resume mid-turn) - the groups after the last user row are this
 * turn's. Otherwise a group with a step still running is this turn's too (its record landed in the
 * same moment the turn was seen to start).
 */
export function groupsBeforeTurn(units: readonly RenderUnit[], atMount: boolean): Set<string> {
  let lastUser = -1;
  if (atMount) {
    for (let i = units.length - 1; i >= 0; i--) {
      const u = units[i]!;
      if (u.kind === "message" && u.msg.role === "user") {
        lastUser = i;
        break;
      }
    }
  }
  const out = new Set<string>();
  units.forEach((u, i) => {
    if (u.kind !== "group") return;
    if (atMount && i > lastUser) return;
    if (!atMount && u.items.some((it) => it.kind === "tool" && !it.block.result)) return;
    out.add(u.id);
  });
  return out;
}

/** `running`, with its end held for `graceMs`: true again within the grace, nothing changed. */
export function useHeldRunning(running: boolean, graceMs = TURN_END_GRACE_MS): boolean {
  const [held, setHeld] = useState(running);
  if (running && !held) setHeld(true);
  useEffect(() => {
    if (running || !held) return;
    const t = window.setTimeout(() => setHeld(false), graceMs);
    return () => window.clearTimeout(t);
  }, [running, held, graceMs]);
  return running || held;
}

/**
 * The groups of the running turn's predecessors, or null when no turn runs (every group is then
 * settled). Taken in the render that first sees the turn and kept until it ends.
 */
export function useGroupsBeforeTurn(units: readonly RenderUnit[], live: boolean): Set<string> | null {
  const [before, setBefore] = useState<Set<string> | null>(() => (live ? groupsBeforeTurn(units, true) : null));
  if (live && !before) {
    const next = groupsBeforeTurn(units, false);
    setBefore(next);
    return next;
  }
  if (!live && before) {
    setBefore(null);
    return null;
  }
  return before;
}
