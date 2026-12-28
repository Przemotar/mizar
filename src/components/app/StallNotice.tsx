// B624: after a freeze of the window (the page's own, or the app's main thread, B506) the app says
// once how long it froze and what it was running, in a small corner toast gone by itself (B929,
// D0096), with Feedback carrying the freeze itself (B742: what froze, when, the slow calls). Nothing
// leaves the machine unless the user sends the report; the freeze is in the view's history either
// way (view-health.ts). A newer freeze replaces the row; dismissed, a
// freeze is not said again.

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { openReport } from "@/lib/report-events";
import { clockOf } from "@/lib/session-changes";
import { VIEW_STALL_EVENT, type ViewStall } from "@/lib/view-health-rules";

/** How long the toast stays, counted while the pointer and the focus are elsewhere. */
export const STALL_TOAST_MS = 10_000;

/** The toast's words for one freeze. */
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
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!stall || held) return;
    const t = setTimeout(() => setStall(null), STALL_TOAST_MS);
    return () => clearTimeout(t);
  }, [stall, held]);
  const close = () => {
    setHeld(false);
    setStall(null);
  };
  if (!stall) return null;
  const text = stallText(stall);
  return (
    <div
      className="lc-stall-toast"
      role="status"
      data-testid="stall-notice"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span>{text}</span>
      <button
        type="button"
        className="lc-app-bar-btn"
        data-testid="stall-notice-report"
        onClick={() => {
          close();
          // B742: the freeze goes with the report as facts the dialog and the file state themselves
          openReport(null, undefined, stall);
        }}
      >
        Feedback
      </button>
      <button type="button" className="lc-icon-btn is-xs" aria-label="Dismiss" title="Dismiss" onClick={close}>
        <X size={13} aria-hidden />
      </button>
    </div>
  );
}
