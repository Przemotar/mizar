// B724 (report 2026-11-30-1841): drafts an earlier run of Mizar left under tab ids no restore will
// carry are dropped once at start. Called from the main window only: a detached window shares the
// storage and must never prune the live panes' drafts.
import { pruneStaleDrafts } from "@/lib/draft-store";
import { useTabsStore } from "@/stores/tabsStore";

export function pruneDraftsAtStart(): void {
  const { readRecoverySnapshot, tabs } = useTabsStore.getState();
  const restored = readRecoverySnapshot().flatMap((s) => (s.tabId ? [s.tabId] : []));
  pruneStaleDrafts(new Set([...restored, ...tabs.map((t) => t.tabId)]));
}
