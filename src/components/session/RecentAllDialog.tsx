// B155 (A4): "All N ›" under the sidebar's Recent - every saved session of every project, newest
// first, in the same list the sidebar used to show in full (resume, the takeover question, "busy
// elsewhere"). A dialog, because the sidebar keeps only three rows now. B367: a "Project" picker
// narrows it to one agent's sessions.

import { useEffect } from "react";
import { useTabsStore } from "@/stores/tabsStore";
import { Dialog } from "../ui/Dialog";
import { DialogHeader } from "../ui/DialogHeader";
import { ResumeList } from "./ResumeList";

export function RecentAllDialog({ onClose }: { onClose: () => void }) {
  // a picked session opens (or comes to the front) under the dialog, which has done its work: it closes
  useEffect(
    () => useTabsStore.subscribe((now, was) => {
      if (now.tabs.length > was.tabs.length || now.activeTabId !== was.activeTabId) onClose();
    }),
    [onClose],
  );
  return (
    <Dialog
      onClose={onClose}
      ariaLabel="Recent sessions"
      panelTestId="recent-all-dialog"
      panelStyle={{ width: 520, maxWidth: "94vw", height: 640, maxHeight: "80vh" }}
    >
      <DialogHeader title="Recent sessions" onClose={onClose} />
      <div className="lc-recent-all">
        <ResumeList maxItems={500} projectFilter />
      </div>
    </Dialog>
  );
}
