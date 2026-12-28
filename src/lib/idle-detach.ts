// B645 (2026-11-24, measured on the maintainer's PC): every pane holds
// its session through a session host running `claude attach`, ~90-180 MB each, and a session with an
// attach is never "unattached", so Claude Code's own idle stop (~1 h, agent view) never applied to a
// session Mizar holds. A pane DOCKED and idle for IDLE_DETACH_MS lets its session go: the backend's
// keep-running close ends its attach (sessions/close.rs), the session stays in Claude Code's
// background, and Claude Code stops it when it has been idle long enough. Restoring the pane from the
// dock attaches it again, the way every resume of a background session does (B49): a new pane on the
// session's id, in the restored pane's place (the last slot), its draft carried.
// Only docked panes: a pane on screen is one he looks at.

import { readIdlePins } from "@/lib/background-sessions";
import { readDraft } from "@/lib/draft-store";
import { closeSession } from "@/lib/ipc/sessions";
import { seenAt } from "@/stores/paneSignalStore";
import { lastRequestAt, useLastRequestStore } from "@/stores/lastRequestStore";
import { reopenTab } from "@/lib/reopen-tab";
import { subscribeClock } from "@/lib/shared-clock";
import { busyOrSending, waitingForAgents, type PaneActivity } from "@/stores/paneActivityStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useQueueStore } from "@/stores/queueStore";
import { isSessionTab, useTabsStore, type Tab } from "@/stores/tabsStore";

/** How long a pane is docked AND its session idle before it lets go. */
const IDLE_DETACH_MS = 30 * 60_000;
/** How often the docked panes are looked at. */
const CHECK_EVERY_MS = 60_000;
/** B928 (D0096): an asleep pane quiet this long, and not pinned, leaves the list; Recent keeps its conversation. */
const FORGET_MS = 3 * 24 * 3600_000;

/** B928: the asleep pane may leave the list. `f.last` = its last request, or his last look when later;
 *  an unknown one keeps it, and so do a pin and unsent words. */
export function shouldForget(tab: Tab, f: { last: number | null; pinned: boolean; draft: boolean; now: number }): boolean {
  return Boolean(tab.minimized && tab.asleep) && !f.pinned && !f.draft && f.last !== null && f.now - f.last >= FORGET_MS;
}

interface SleepFacts {
  /** when this pane was first seen in the dock (ms) */
  dockedAt: number;
  activity: PaneActivity | undefined;
  /** Claude Code asks him something on this pane (a card, a menu). */
  menuOpen: boolean;
  /** messages wait in the pane's tray */
  queued: number;
  now: number;
}

/** E3 B645: the docked pane may let its session go. */
export function shouldSleep(tab: Tab, f: SleepFacts, after = IDLE_DETACH_MS): boolean {
  if (!isSessionTab(tab) || !tab.minimized || tab.asleep || tab.status !== "ready" || !tab.session) return false;
  // B610 part 2: another window holds it (no attach here to let go); a wake would attach and kick it
  if (tab.sharedSince !== undefined) return false;
  if (f.now - f.dockedAt < after) return false;
  if (f.menuOpen || f.queued > 0) return false;
  const a = f.activity;
  if (waitingForAgents(a) || (a?.backgroundRunning ?? 0) > 0) return false;
  if (busyOrSending(tab.status, a, f.now)) return false;
  const last = Math.max(a?.lastActivityTs ?? 0, a?.lastEndTurnTs ?? 0, a?.lastUserInputTs ?? 0);
  return f.now - last >= after;
}

async function sleep(tab: Tab): Promise<void> {
  useTabsStore.getState().markAsleep(tab.tabId);
  try {
    await closeSession(tab.session!.session_id, true);
    console.info(`[idle-detach] ${tab.tabId} let its session ${tab.session!.session_id} go (docked and idle)`);
  } catch (e) {
    console.warn("[idle-detach] letting the session go failed", e);
  }
}

/** The restored pane attaches its session again (B49: a background session resumes by attach). */
async function wake(tab: Tab): Promise<void> {
  const uuid = tab.session?.session_id ?? tab.overrides.resume_uuid;
  if (!uuid) return useTabsStore.getState().closeTab(tab.tabId, { keep: true });
  await reopenTab(tab, { ...tab.overrides, resume_uuid: uuid }, { keep: true });
}

/** Look at the docked panes once a minute; wake an asleep pane the moment it leaves the dock. */
export function startIdleDetach(): () => void {
  let lastCheck = 0;
  const waking = new Set<string>();
  /** tabId -> when it was first seen docked (a check a minute; a restart's docked panes count anew) */
  const dockedAt = new Map<string, number>();
  const offClock = subscribeClock((now) => {
    if (now - lastCheck < CHECK_EVERY_MS) return;
    lastCheck = now;
    const act = usePaneActivityStore.getState();
    const queue = useQueueStore.getState().byTab;
    const tabs = useTabsStore.getState().tabs;
    for (const id of dockedAt.keys()) if (!tabs.some((t) => t.tabId === id && t.minimized)) dockedAt.delete(id);
    for (const tab of tabs) {
      if (!tab.minimized) continue;
      if (!dockedAt.has(tab.tabId)) dockedAt.set(tab.tabId, now);
      const facts = { dockedAt: dockedAt.get(tab.tabId)!, activity: act.byTab[tab.tabId], menuOpen: Boolean(act.menuOpenByTab[tab.tabId]), queued: queue[tab.tabId]?.length ?? 0, now };
      if (shouldSleep(tab, facts)) void sleep(tab);
      const uuid = tab.session?.session_id ?? tab.overrides?.resume_uuid;
      if (!uuid || !tab.asleep) continue;
      const request = lastRequestAt(useLastRequestStore.getState().byKey, tab.tabId, uuid);
      const last = request === null ? null : Math.max(request, seenAt(uuid), seenAt(tab.tabId));
      const draft = readDraft(tab.tabId).trim().length > 0 || facts.queued > 0;
      if (shouldForget(tab, { last, pinned: readIdlePins().has(uuid), draft, now })) void useTabsStore.getState().closeTab(tab.tabId, { keep: true });
    }
  });
  const offTabs = useTabsStore.subscribe((state) => {
    for (const tab of state.tabs) {
      if (!tab.asleep || tab.minimized || waking.has(tab.tabId)) continue;
      waking.add(tab.tabId);
      void wake(tab)
        .catch((e) => console.error("[idle-detach] attaching the session again failed", e))
        .finally(() => waking.delete(tab.tabId));
    }
  });
  return () => {
    offClock();
    offTabs();
  };
}
