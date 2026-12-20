// B138 - what the launcher tells other local apps about its sessions (`status_api.rs` serves it at
// `/api/v1/*`; `mizar://focus/<slot>` brings a pane forward). Pure: the hook in
// `app-shell/use-status-api.ts` feeds it the stores and pushes the result to Rust.

import { isAwaitingUser } from "@/lib/attention";
import { asksDecision, busyOrSending, type PaneActivity } from "@/stores/paneActivityStore";
import { isSessionTab, type Tab } from "@/stores/tabsStore";

/** Calm to urgent, so a client that only reads thresholds can colour it. */
export type StatusState =
  | "idle"
  | "ended"
  | "starting"
  | "working"
  | "background"
  | "waiting"
  | "asking"
  | "error";

export const STATUS_LEVEL: Record<StatusState, number> = {
  idle: 0,
  ended: 0,
  starting: 1,
  working: 1,
  background: 2,
  waiting: 3,
  asking: 4,
  error: 4,
};

export interface StatusSlot {
  slot: number;
  level: number;
  state: StatusState;
  name: string;
  agent: string;
  sessionId: string | null;
  active: boolean;
  minimized: boolean;
}

/** One pane's state. The same rules as the title's `● N` and the attention chip (`attention.ts`). */
export function paneStatus(
  tab: Tab,
  activity: PaneActivity | undefined,
  menuOpen: boolean,
  now: number,
): StatusState {
  if (tab.status === "spawning") return "starting";
  if (tab.status === "error") return "error";
  if (tab.status === "ended") return "ended";
  if (menuOpen) return "asking";
  if (busyOrSending(tab.status, activity, now)) return "working"; // B853: a send in flight too
  if ((activity?.backgroundRunning ?? 0) > 0) return "background";
  if (isAwaitingUser(tab.status, activity)) return "waiting";
  return "idle";
}

/** Session panes in the order the grid shows them (slot 1 = first), then the minimized ones -
 *  so a slot number names the pane the user sees in that place. Terminal tiles are not sessions. */
export function orderedSessionTabs(tabs: Tab[]): Tab[] {
  const sessions = tabs.filter(isSessionTab);
  return [
    ...sessions.filter((t) => !t.minimized),
    ...sessions.filter((t) => t.minimized),
  ];
}

export function statusSlots(
  tabs: Tab[],
  byTab: Record<string, PaneActivity>,
  menuOpenByTab: Record<string, boolean>,
  activeTabId: string | null,
  now: number,
  /** B323: a read-only report (/usage) on screen is no "asking". */
  reportOnlyByTab: Record<string, boolean> = {},
): StatusSlot[] {
  return orderedSessionTabs(tabs).map((t, i) => {
    const state = paneStatus(
      t,
      byTab[t.tabId],
      asksDecision({ menuOpenByTab, reportOnlyByTab }, t.tabId),
      now,
    );
    return {
      slot: i + 1,
      level: STATUS_LEVEL[state],
      state,
      name: t.sessionTitle ?? t.label,
      agent: t.agentId,
      sessionId: t.session?.session_id ?? null,
      active: t.tabId === activeTabId,
      minimized: t.minimized === true,
    };
  });
}

/** `mizar://focus/<target>`: a number is a slot, anything else a session id. Null = no such pane. */
export function focusTargetTab(tabs: Tab[], target: string): string | null {
  const ordered = orderedSessionTabs(tabs);
  if (/^\d+$/.test(target)) return ordered[Number(target) - 1]?.tabId ?? null;
  return ordered.find((t) => t.session?.session_id === target)?.tabId ?? null;
}
