// B337: a resumed pane's title. A live pane takes Claude Code's generated title from the `ai-title`
// records the transcript tailer forwards; a resumed pane tails from the file's END (T1368 F1: its
// history is the replay's), so the records already in the transcript never reach it and the header
// read "new session" while the Recent row showed the title. The pane is seeded with the title its
// transcript already has, unless it has one (his rename, a live `ai-title`, or the title the opening
// row passed to `openTab`).
// B343: the title comes with the resume state (`read_resume_state`'s `ai_title`: the newest
// `/rename`, else the newest `ai-title`), read once per resumed pane anyway - no project-wide
// `list_resumable_sessions` scan per pane (a restart restoring 6-12 panes ran 6-12 of them at once).

import { useTabsStore } from "@/stores/tabsStore";

export function seedResumeTitle(tabId: string, title: string | null | undefined): void {
  if (!title) return;
  useTabsStore.getState().applyAiTitle(tabId, title, { ifUntitled: true });
}
