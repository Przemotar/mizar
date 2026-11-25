// s836 point I (owner) — what the update button must ask before it quits the app.
//
// A rebuild ends with the app replacing itself and restarting, which kills every PTY it hosts. Done
// while a turn is running (or while subagents are working) that is the s836 point-13 class of harm
// one level up: hours of work stopped by a button that looked like a refresh icon.
//
// The count is POSITIVE evidence, from the two sources the app already holds: a pane whose derived
// state is `busy` (a turn is in progress), and the rows Claude Code's own TUI footer publishes per
// session (`ptyAgentsStore`). Nothing busy -> no dialog at all; the button keeps its one-click
// feel on the common path.
//
// T1818 (owner s849): the same count now guards the window close button too, names the sessions,
// and backs the "wait until they finish" choice (`idleWaitStore`).

import { derivePaneState, usePaneActivityStore, type PaneActivity } from "@/stores/paneActivityStore";
import type { PtyAgentsStrip } from "@/lib/pty-agents";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { usePtyAgentsStore } from "@/stores/ptyAgentsStore";
import { PRODUCT } from "@/lib/product";

export interface BusyCount {
  sessions: number;
  subagents: number;
}

type PaneTab = Pick<Tab, "tabId" | "status" | "session" | "label" | "sessionTitle">;

/** One pane an update or a window close would interrupt. */
export interface WorkingPane {
  tabId: string;
  label: string;
  /** A turn is in progress (derived `busy`). */
  turn: boolean;
  /** Subagents its TUI footer reports as live. */
  subagents: number;
}

/** Every pane with a running turn or a live subagent, in tab order. */
export function workingPanes(
  tabs: PaneTab[],
  activity: Record<string, PaneActivity>,
  agents: Record<string, PtyAgentsStrip>,
  now: number = Date.now(),
): WorkingPane[] {
  const out: WorkingPane[] = [];
  for (const tab of tabs) {
    // A pane whose process is gone has nothing left to interrupt (a stale agents strip included).
    if (tab.status === "ended" || tab.status === "error") continue;
    const turn = derivePaneState(tab.status, activity[tab.tabId], now) === "busy";
    const sid = tab.session?.session_id;
    const strip = sid ? agents[sid] : undefined;
    // `doneOnly` is the TUI saying "agents ran, none is live" - it must not be counted as running.
    const subagents = strip && !strip.doneOnly ? strip.rows.length : 0;
    if (turn || subagents > 0) {
      out.push({ tabId: tab.tabId, label: tab.sessionTitle ?? tab.label, turn, subagents });
    }
  }
  return out;
}

/** How many panes are mid-turn, and how many subagents their TUIs report as live. */
export function countBusy(
  tabs: PaneTab[],
  activity: Record<string, PaneActivity>,
  agents: Record<string, PtyAgentsStrip>,
  now: number = Date.now(),
): BusyCount {
  const panes = workingPanes(tabs, activity, agents, now);
  return {
    sessions: panes.filter((p) => p.turn).length,
    subagents: panes.reduce((n, p) => n + p.subagents, 0),
  };
}

/** The same list, read from the live stores. */
export function liveWorkingPanes(now: number = Date.now()): WorkingPane[] {
  return workingPanes(
    useTabsStore.getState().tabs,
    usePaneActivityStore.getState().byTab,
    usePtyAgentsStore.getState().bySession,
    now,
  );
}

/** T1818 banner action (s849): `restart` = the restart that turns the session host on. */
export type InterruptKind = "update" | "close" | "restart";

/** How many names the prompt spells out before it says "+N more". */
const NAMED = 3;

/** The dialog text, or null when there is nothing to interrupt (no dialog is shown then). */
export function interruptPrompt(kind: InterruptKind, panes: WorkingPane[]): string | null {
  if (panes.length === 0) return null;
  const n = panes.length;
  const subagents = panes.reduce((acc, p) => acc + p.subagents, 0);
  const names = panes.slice(0, NAMED).map((p) => `"${p.label}"`);
  if (n > NAMED) names.push(`+${n - NAMED} more`);
  const who = `${n} session${n === 1 ? " is" : "s are"} working (${names.join(", ")})`;
  const agents = subagents > 0 ? `, with ${subagents} subagent${subagents === 1 ? "" : "s"} running` : "";
  const what =
    kind === "update"
      ? `updating restarts ${PRODUCT} and interrupts them`
      : kind === "restart"
        ? `restarting ${PRODUCT} interrupts them`
        : "closing the window interrupts them";
  return `${who}${agents}: ${what}.`;
}
