// B928 (D0096): closing sessions from the list. A close from the list ENDS the session (its
// conversation stays, Recent opens it again): the row and its pane go at once, the end itself waits
// for the 5 s Undo. A session that works, or holds words of his, asks first.

import { BACKGROUND_CHANGED_EVENT, endingDone, markEnding, paneSessionIds } from "@/lib/background-sessions";
import { closeVerdict, endTabWithConfirm } from "@/lib/close-guard";
import { endBackgroundSession } from "@/lib/tauri";
import { confirmInApp } from "@/stores/confirmStore";
import { useInAppNoticeStore } from "@/stores/inAppNoticeStore";
import { useInboxStore } from "@/stores/inboxStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

/** A session the list can close: with a pane (`tab`) or without one. */
export interface Closable {
  uuid: string;
  name: string;
  tab?: Tab;
}

/** The session a pane's row stands for (an asleep pane has let its process go). */
export const sessionOf = (tab: Tab): string | undefined => tab.session?.session_id ?? (tab.asleep ? tab.overrides.resume_uuid : undefined);

/** The pane that shows this session now, or is opening it. */
const paneOf = (uuid: string): Tab | undefined => useTabsStore.getState().tabs.find((t) => paneSessionIds([t]).includes(uuid));

async function end({ uuid, name, tab }: Closable): Promise<void> {
  // he opened it again meanwhile (the pane's own Undo, Recent): it is his, not the close's
  if (paneOf(uuid)) return useInboxStore.getState().setClosing([uuid], false);
  markEnding(uuid);
  try {
    // whatever it answers, the list is read again: a session still running has its row back
    await endBackgroundSession(uuid);
    if (tab) void import("@/lib/worktree-setup").then((m) => m.cleanupAfterEnd(tab.agentId, tab.label, tab.session?.working_dir));
  } catch (e) {
    console.warn(`[list-close] ending ${uuid} failed; its row comes back`, e);
    useInAppNoticeStore.getState().push({ tabId: `end-${uuid}`, title: `Could not close ${name}`, sub: null, body: "The session may still be running." });
  } finally {
    endingDone(uuid);
    useInboxStore.getState().setClosing([uuid], false);
    window.dispatchEvent(new Event(BACKGROUND_CHANGED_EVENT));
  }
}

/** The X of a row whose session works in the background, where no pane says so: it asks first. */
export function closeRow(item: Closable, state: string | null): void {
  if (state !== "working") return closeFromList([item]);
  void confirmInApp(`Close "${item.name}"? The session is WORKING (turn in progress) - closing ends it.`, { danger: true }).then((ok) => ok && closeFromList([item]));
}

/** Close these sessions, with one Undo for them all. */
export function closeFromList(items: readonly Closable[]): void {
  const tabs = useTabsStore.getState();
  // A pane whose session cannot run without it, or that would lose work, closes the pane's own way.
  const soft = items.filter(({ tab }) => {
    if (!tab || tab.asleep) return true;
    const kept = tab.session?.keepable && tab.status === "ready";
    if (kept && !closeVerdict(tab.tabId)?.needsConfirm) return true;
    endTabWithConfirm(tab.tabId);
    return false;
  });
  if (soft.length === 0) return;
  const places = soft.map((s) => (s.tab ? tabs.tabs.findIndex((t) => t.tabId === s.tab!.tabId) : -1));
  const closed = Promise.all(soft.map((s) => s.tab && tabs.closeTab(s.tab.tabId, { keep: true })));
  useInboxStore.getState().offerClose(
    soft.length === 1 ? soft[0]!.name : `${soft.length} sessions`,
    soft.map((s) => s.uuid),
    // the old pane's close first: it would let go of the new one's process
    () => void closed.then(async () => {
      for (const [i, { tab, uuid }] of soft.entries()) if (tab) await reopen(tab, uuid, places[i]!);
    }),
    () => soft.forEach((s) => void end(s)),
  );
}

/** The pane as it was: in its slot, or asleep among the minimized ones. One session never gets two panes. */
export async function reopen(tab: Tab, uuid: string, at: number): Promise<void> {
  const store = useTabsStore.getState();
  const held = paneOf(uuid);
  if (held) return store.landOn(held.tabId);
  const dir = tab.session?.working_dir ?? tab.overrides.working_dir_override;
  const overrides = { ...tab.overrides, resume_uuid: uuid, ...(dir ? { working_dir_override: dir } : {}) };
  const opened = store.openTab(tab.agentId, tab.label, overrides, undefined, {
    title: tab.sessionTitle ?? null,
    ...(at >= 0 ? { at } : {}),
    ...(tab.minimized ? { asleep: true } : {}),
  });
  const now = paneOf(uuid);
  if (now && tab.titleIsUserSet && tab.sessionTitle) store.renameTab(now.tabId, tab.sessionTitle);
  await opened;
}
