// B629 (his pick 2026-11-24, variant 2: every turn end, gated; the picked mockup): Settings >
// Attention > Notifications - when Mizar also tells him, beside the look in the app that always
// changes. Split out of sections.tsx.

import { useEffect, useState } from "react";
import { ScopeBadge, Section, Segmented, ToggleRow } from "./primitives";
import type { AttentionSettings } from "@/lib/attention";
import { GRACE_OPTIONS_MS, type NotifyOn } from "@/lib/notify-rules";
import { bannerPermission, openBannerSettings } from "@/lib/ipc/sessions";
import { isMacPlatform } from "@/lib/platform-keys";
import "./notify-settings.css";

/** macOS keeps its own switch: off there, nothing below shows a notification, and only macOS can turn it on. */
function BannersOff() {
  const [off, setOff] = useState(false);
  useEffect(() => {
    const read = () => void bannerPermission().then((p) => setOff(p === "off"), () => {});
    read();
    // back from System Settings
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);
  if (!off) return null;
  return (
    <div className="lc-notify-off" role="status" data-testid="notify-macos-off">
      <span>macOS shows no notifications from Mizar. Turn them on in System Settings.</span>
      <button type="button" className="btn-ghost" onClick={() => void openBannerSettings().catch(() => {})}>
        Open System Settings
      </button>
    </div>
  );
}

export function NotificationsSection({ prefs, update }: { prefs: AttentionSettings; update: (patch: Partial<AttentionSettings>) => void }) {
  // the rows of the picked mockup's Settings
  return (
    <Section
      title="Notifications"
      badge={<ScopeBadge scope="app" />}
      hint="The look in the app (the dot, the sidebar, the title count) always changes; this decides when Mizar also tells you."
    >
      <div data-testid="settings-notifications">
        <BannersOff />
        <ToggleRow
          // "Toast", not the other word: `cc-literals-gate` treats that word as a Claude Code hook
          // event name, and it is right to — this is UI copy, not an enum, so the copy moves.
          // B342: on a Mac the window's attention request bounces the Dock icon; Windows flashes the
          // taskbar button. The copy names what this machine does.
          label={isMacPlatform() ? "Toast + Dock bounce" : "Toast + taskbar flash"}
          description={`While the window is in the background: a toast saying which session finished or asks, and ${isMacPlatform() ? "a bounce of the Dock icon" : "a taskbar flash"}. A click on the toast opens that pane.`}
          on={prefs.desktop}
          onToggle={() => update({ desktop: !prefs.desktop })}
        />
        <div className="lc-set-sub" data-testid="notify-on">
          <div className="lc-set-label">Notify me when</div>
          {NOTIFY_ON_ROWS.map((r) => (
            <label key={r.key} className="lc-set-check">
              <input
                type="checkbox"
                checked={prefs.notifyOn[r.key]}
                disabled={!prefs.desktop}
                onChange={() => update({ notifyOn: { ...prefs.notifyOn, [r.key]: !prefs.notifyOn[r.key] } })}
              />
              <span>{r.label}</span>
            </label>
          ))}
        </div>
        <div className="lc-set-sub">
          <div className="lc-set-label">Wait before calling a turn done</div>
          <div className="lc-set-desc">A subagent or a background job often wakes the session again for a moment; Mizar waits this long for the turn to go on.</div>
          <Segmented
            ariaLabel="Wait before calling a turn done"
            testId="notify-grace"
            options={GRACE_OPTIONS_MS.map((ms) => ({ value: String(ms), label: `${ms / 1000} s` }))}
            value={String(prefs.graceMs)}
            onChange={(v) => update({ graceMs: Number(v) })}
          />
        </div>
        <ToggleRow
          label="Skip sessions seen for the first time"
          description="At the app's start and on a take over, a session that already finished does not notify."
          on={prefs.skipFirstSighting}
          onToggle={() => update({ skipFirstSighting: !prefs.skipFirstSighting })}
        />
        <ToggleRow
          label="Group by project"
          description="One group per project in the notification center."
          on={prefs.groupByProject}
          onToggle={() => update({ groupByProject: !prefs.groupByProject })}
        />
        <ToggleRow
          label="Clear once I open the pane"
          description="A pane's notifications leave the notification center when you open that pane in Mizar."
          on={prefs.clearOnOpen}
          onToggle={() => update({ clearOnOpen: !prefs.clearOnOpen })}
        />
        <ToggleRow
          label="In the app, for sessions not on screen"
          description="While Mizar is in front: a small notice in the corner for a session whose pane is minimized or hidden behind a solo pane."
          on={prefs.inAppNotice}
          onToggle={() => update({ inAppNotice: !prefs.inAppNotice })}
        />
        <ToggleRow
          label="Keep “needs you” on screen until answered"
          description={
            isMacPlatform()
              ? "On a Mac this is macOS's choice for all of Mizar's notifications: System Settings > Notifications > Mizar > Persistent."
              : "A question or a permission stays on screen until you act; finished turns leave after a few seconds."
          }
          on={prefs.keepNeedsYou}
          onToggle={() => update({ keepNeedsYou: !prefs.keepNeedsYou })}
        />
        {/* B433 (the maintainer's pick 2026-11-02): the toast carries the question / the call; off for a screen others see. */}
        <ToggleRow
          label="Show what it asks"
          description="Off: the notification names the project and what happened, not the words (a locked screen shows them)."
          on={prefs.toastWords !== false}
          onToggle={() => update({ toastWords: prefs.toastWords === false })}
        />
        <p className="lc-set-hint">Per project: the project&apos;s menu &gt; Notifications (All · Only when it asks · Silent), and a toast&apos;s “Quiet for 1 h”.</p>
      </div>
    </Section>
  );
}

/** B629: the "Notify me when" rows, in the mockup's order; a subagent's report is off by default
 *  (its parent's turn picks it up). */
const NOTIFY_ON_ROWS: ReadonlyArray<{ key: keyof NotifyOn; label: string }> = [
  { key: "decision", label: "A session needs you" },
  { key: "turn_done", label: "A turn finishes" },
  { key: "error", label: "A session stops with an error" },
  { key: "worker_done", label: "A subagent reports back" },
];

