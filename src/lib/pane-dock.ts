// T1828 (owner s849) — what a minimized pane's dock chip says.
//
// His words: minimize the sessions he knows run long, "but they should still show somewhere whether
// they are waiting for me or still working". So the chip's state comes from the SAME sources the
// pane itself uses (derivePaneState, the attention predicate, the decision-menu flag, Claude Code's
// usage-limit row), never from a second heuristic that could disagree with the pane.
//
// Pure, so every state is a unit test.

import { derivePaneState, type PaneActivity } from "@/stores/paneActivityStore";
import { isAwaitingUser } from "@/lib/attention";

export type DockState = "working" | "waiting" | "ready" | "idle" | "limit" | "starting" | "ended" | "error";

/** The state word on the chip (English UI strings, build.md 18). */
export const DOCK_STATE_LABEL: Record<DockState, string> = {
  working: "Working",
  waiting: "Waiting for you",
  ready: "Ready",
  idle: "Idle",
  limit: "Usage limit",
  starting: "Starting",
  ended: "Ended",
  error: "Error",
};

interface DockTab {
  status: "spawning" | "ready" | "ended" | "error";
}

/**
 * Priority, highest first: a dead pane says so; a pane at a usage limit is not "working" whatever
 * its heartbeat; a question or permission menu is the loudest live signal; then a running turn;
 * then a finished turn the operator has not answered.
 */
export function dockChipState(
  tab: DockTab,
  activity: PaneActivity | undefined,
  decisionOpen: boolean,
  atLimit: boolean,
  now: number,
): DockState {
  if (tab.status === "error") return "error";
  if (tab.status === "ended") return "ended";
  if (tab.status === "spawning") return "starting";
  if (atLimit) return "limit";
  if (decisionOpen) return "waiting";
  const pane = derivePaneState(tab.status, activity, now);
  if (pane === "busy") return "working";
  if (isAwaitingUser(tab.status, activity)) return "waiting";
  if (pane === "idle") return "idle";
  return "ready";
}

/** Since when the chip's state holds: a turn counts from the operator's last input, a finished
 *  turn from its end. `null` = nothing to count from (a fresh session). */
export function dockStateSince(state: DockState, activity: PaneActivity | undefined): number | null {
  if (!activity) return null;
  if (state === "working") return activity.lastUserInputTs || activity.lastActivityTs || null;
  if (state === "waiting" || state === "idle" || state === "ready") return activity.lastEndTurnTs || null;
  return null;
}

/** `42s`, `7m`, `2h 05m`. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
