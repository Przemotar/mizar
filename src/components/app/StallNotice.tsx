// B624: after a freeze of the window (the page's own, or the app's main thread, B506) the app says
// once how long it froze and what it was running, in the crash row's place and look (B609), with
// Report a problem carrying the freeze itself (B742: what froze, when, the slow calls). Nothing
// leaves the machine unless the user sends the report; the freeze is in the view's history either
// way (view-health.ts). A newer freeze replaces the row; dismissed, a
// freeze is not said again.

import { useEffect, useState } from "react";
import { shellFlagRef } from "@/lib/shell-flags";
import { openReport } from "@/lib/report-events";
import { clockOf } from "@/lib/session-changes";
import { VIEW_STALL_EVENT, type ViewStall } from "@/lib/view-health-rules";

/** The row's words for one freeze. */
function stallText(s: ViewStall): string {
  const secs = (s.ms / 1000).toFixed(1);
  const doing = s.doing ? ` while running ${s.doing}` : "";
  const at = clockOf(new Date(s.at).toISOString()) || "just now";
  return `Mizar froze for ${secs} s at ${at}${doing}. Sessions kept running.`;
}

export function StallNotice() {
  const [stall, setStall] = useState<ViewStall | null>(null);
  useEffect(() => {
    const on = (e: Event) => setStall((e as CustomEvent<ViewStall>).detail);
    window.addEventListener(VIEW_STALL_EVENT, on);
    return () => window.removeEventListener(VIEW_STALL_EVENT, on);
  }, []);
  if (!stall) return null;
  const text = stallText(stall);
  return (
    <div className="lc-cc-version-banner" ref={shellFlagRef("data-has-banner")} role="status" data-testid="stall-notice">
      <span>{text}</span>
      <button
        type="button"
        className="lc-app-bar-btn"
        data-testid="stall-notice-report"
        onClick={() => {
          setStall(null);
          // B742: the freeze goes with the report as facts the dialog and the file state themselves
          openReport(null, undefined, stall);
        }}
      >
        Report a problem
      </button>
      <button type="button" className="lc-app-bar-btn" onClick={() => setStall(null)}>
        Dismiss
      </button>
    </div>
  );
}
