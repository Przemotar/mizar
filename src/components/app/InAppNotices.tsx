// B629 (his pick 2026-11-24, variant 2, b): Mizar in front, a session he cannot see (its pane
// minimized, or another pane soloed) finished or asks - a small notice in the window's corner for
// 5 s with Open and Dismiss, instead of a system notification. A pane in the grid gets none: its
// dot changes where he is looking.

import { useEffect } from "react";
import { X } from "lucide-react";
import { focusSession } from "@/components/sidebar/SidebarSessions";
import { useTabsStore } from "@/stores/tabsStore";
import { useInAppNoticeStore, type InAppNotice } from "@/stores/inAppNoticeStore";
import { StallNotice } from "@/components/app/StallNotice";
import "./in-app-notices.css";

/** How long a notice stays. */
const NOTICE_MS = 5000;

function Notice({ n }: { n: InAppNotice }) {
  const dismiss = useInAppNoticeStore((s) => s.dismiss);
  const hasPane = useTabsStore((s) => s.tabs.some((t) => t.tabId === n.tabId));
  useEffect(() => {
    const t = setTimeout(() => dismiss(n.id), NOTICE_MS);
    return () => clearTimeout(t);
  }, [n.id, dismiss]);
  const open = () => {
    const tab = useTabsStore.getState().tabs.find((t) => t.tabId === n.tabId);
    if (tab) focusSession(tab);
    dismiss(n.id);
  };
  return (
    <div className="lc-inapp-notice" role="status" data-testid="in-app-notice">
      <div className="lc-inapp-notice-text">
        <div className="t">{n.title}</div>
        <div className="b">{n.body}</div>
        {n.sub && <div className="s">{n.sub}</div>}
      </div>
      <div className="lc-inapp-notice-acts">
        {n.action && (
          <button
            type="button"
            className="btn-ghost"
            data-testid="in-app-notice-action"
            onClick={() => {
              n.action!.run();
              dismiss(n.id);
            }}
          >
            {n.action.label}
          </button>
        )}
        {hasPane && !n.action && (
          <button type="button" className="btn-ghost" data-testid="in-app-notice-open" onClick={open}>
            Open
          </button>
        )}
        <button type="button" className="lc-icon-btn is-sm" aria-label="Dismiss" title="Dismiss" onClick={() => dismiss(n.id)}>
          <X size={13} aria-hidden />
        </button>
      </div>
      <span className="lc-inapp-notice-drain" style={{ animationDuration: `${NOTICE_MS}ms` }} aria-hidden />
    </div>
  );
}

export function InAppNotices() {
  const notices = useInAppNoticeStore((s) => s.notices);
  return (
    <div className="lc-inapp-notices" data-testid="in-app-notices">
      <StallNotice />
      {notices.map((n) => (
        <Notice key={n.id} n={n} />
      ))}
    </div>
  );
}
