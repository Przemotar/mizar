// B724 (report 2026-11-30-1841): drafts an earlier run of Mizar left under tab ids no restore will
// carry are dropped once at start. Called from the main window only: a detached window shares the
// storage and must never prune the live panes' drafts.
import { filesInUse, persistQueues, pruneStaleDrafts } from "@/lib/draft-store";
import { pruneLeftFiles } from "@/lib/ipc/files";
import { useTabsStore } from "@/stores/tabsStore";

function pruneDraftsAtStart(): void {
  const { readRecoverySnapshot, tabs } = useTabsStore.getState();
  const restored = readRecoverySnapshot().flatMap((s) => (s.tabId ? [s.tabId] : []));
  pruneStaleDrafts(new Set([...restored, ...tabs.map((t) => t.tabId)]));
}

/** B724 + B810: at start, a previous run's leftovers go and every pane's queue is kept on disk from
 *  now on; returns the stop. Main window only, like the prune. */
export function startDraftKeeping(): () => void {
  pruneDraftsAtStart();
  void pruneLeftFiles(filesInUse()).catch(() => {}); // B903: files a week old that no message names
  return persistQueues();
}
