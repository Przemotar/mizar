// T1828 (owner s849) — the dock strip under the grid: one chip per minimized session.
//
// Rendered only while at least one pane is minimized. The panes themselves stay mounted in the
// grid (parked off-screen, `GridLayout`), so nothing here owns a session — a chip is a view of a
// pane's state plus two actions: click = restore to its slot, the ✕ (or a middle click) = close
// through the usual close guard. No auto-restore: a chip that turns amber never moves his layout.
//
// B4: a chip is short (dot + agent + state word) so many fit side by side; the session title and
// the state's age live in the tooltip. When they still do not fit, the strip wraps to another row
// (never scrolls chips out of view) and a long agent name ends in an ellipsis.

import { useSharedNow } from "@/lib/shared-clock";
import { X } from "lucide-react";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneActivityStore, asksDecision } from "@/stores/paneActivityStore";
import { useCcStatusStore } from "@/stores/ccStatusStore";
import { useLoginStore } from "@/stores/loginStore";
import { closeTabWithConfirm } from "@/lib/close-guard";
import { restoreFromDock } from "@/lib/dock-flight";
import { DOCK_STATE_LABEL, dockChipState, dockStateSince } from "@/lib/pane-dock";
import { lastReplyAt, seenAt, usePaneSignalStore } from "@/stores/paneSignalStore";
import { cacheLine, isUnseen, paneSignal, compactDuration } from "@/lib/pane-signal";
import { attentionState } from "@/lib/attention-state";
import { usePaneWarmthStore } from "@/stores/paneWarmthStore";
import { activityLine } from "@/lib/activity-line";
import { useActivityLineStore } from "@/stores/activityLineStore";
import { ActivityLineText } from "@/components/sidebar/ActivityLineText";

export function PaneDock({ sidebarHidden }: { sidebarHidden?: boolean } = {}) {
  const tabs = useTabsStore((s) => s.tabs);
  const byTab = usePaneActivityStore((s) => s.byTab);
  const menuOpenByTab = usePaneActivityStore((s) => s.menuOpenByTab);
  // B323: a read-only report (/usage) holds the screen but asks nothing.
  const reportOnlyByTab = usePaneActivityStore((s) => s.reportOnlyByTab);
  const ccBySession = useCcStatusStore((s) => s.bySession);
  const signedOutByTab = useLoginStore((s) => s.signedOutByTab); // B517
  const cacheTtlByTab = usePaneSignalStore((s) => s.cacheTtlByTab);
  // B217 review: a chip is warm exactly when its pane draws warm (paneWarmthStore)
  const levelByTab = usePaneWarmthStore((s) => s.levelByTab);
  // B437: the same activity line as the session's sidebar row
  const linesByTab = useActivityLineStore((s) => s.byTab);
  const minimized = tabs.filter((t) => t.minimized);
  // B155: the shell's EFFECTIVE state (the maintainer's choice, or unpinned below 1200 px) - not only the stored one.
  const storedHidden = useTabsStore((s) => s.sidebarCollapsed);
  const sidebarCollapsed = sidebarHidden ?? storedHidden;
  // B220: the shared clock (lib/shared-clock), ticking only while something is minimized.
  const now = useSharedNow(minimized.length > 0);

  // B129: an open left panel lists the minimized sessions itself; the strip is for a hidden panel.
  if (minimized.length === 0 || !sidebarCollapsed) return null;
  return (
    <div className="lc-dock" role="toolbar" aria-label="Minimized sessions" data-testid="pane-dock">
      <span className="lc-dock-label">Minimized</span>
      {minimized.map((tab) => {
        const activity = byTab[tab.tabId];
        const sid = tab.session?.session_id;
        const atLimit = Boolean(sid && ccBySession[sid]?.usageLimit);
        const asks = asksDecision({ menuOpenByTab, reportOnlyByTab }, tab.tabId);
        const state = dockChipState(tab, activity, asks, atLimit, now);
        const since = dockStateSince(state, activity);
        const title = tab.sessionTitle ?? tab.label;
        // B88 (his screenshot: this chip): how long it has waited, red in the cache's last stretch.
        const signal = paneSignal(tab.status, activity, asks, now, cacheTtlByTab[tab.tabId]);
        const waitAge = state === "waiting" && (signal.kind === "waiting" || signal.kind === "decision") ? signal.ageMs : null;
        // B98: a wait that began after he last looked is NEW - the chip says so with a filled dot.
        const unseen = state === "waiting" && isUnseen(signal, seenAt(tab.tabId), lastReplyAt(tab.tabId));
        // B217 (SPEC § 5): the header's words and no amber; the wait's age keeps its own span (B88)
        const attention = attentionState({
          status: tab.status,
          activity,
          menuOpen: asks,
          asksPermission: linesByTab[tab.tabId]?.ask?.kind === "allow",
          atLimit,
          signedOut: Boolean(signedOutByTab[tab.tabId]),
          seenAt: seenAt(tab.tabId),
          lastReplyAt: lastReplyAt(tab.tabId),
          now,
          ttlMs: cacheTtlByTab[tab.tabId],
        });
        const showAge = waitAge !== null && Boolean(attention.why) && attention.label.includes(" · ");
        // B713: "your turn · 55m" and "working 0:42" already carry their age; the tooltip adds the
        // state's age only to a bare word ("idle", "question"), never a second time.
        const labelHasAge = /\d/.test(attention.label);
        const word = showAge ? attention.label.replace(/ · .*$/, "") : attention.label;
        const warm = (levelByTab[tab.tabId] ?? 0) > 0;
        const act = activityLine(attention, activity, linesByTab[tab.tabId]);
        return (
          <span
            key={tab.tabId}
            className={`lc-chip lc-dock-chip is-${state}`}
            data-testid="dock-chip"
            data-dock-tab={tab.tabId}
            data-state={state}
            data-tone={waitAge !== null ? signal.tone : undefined}
            data-new={unseen ? "1" : undefined}
            data-warm={warm ? "1" : undefined}
          >
            <button
              type="button"
              className="lc-dock-chip-main"
              onClick={() => restoreFromDock(tab.tabId)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  closeTabWithConfirm(tab.tabId);
                }
              }}
              title={`${title}
${attention.label || DOCK_STATE_LABEL[state]}${since && !labelHasAge ? ` ${compactDuration(now - since)}` : ""}${waitAge !== null ? `
${cacheLine(waitAge, signal.ttlMs)}` : ""}
Click to restore to the grid (middle click closes it)`}
            >
              <span className={`lc-dot lc-dot--${state}`} aria-hidden />
              <span className="lc-dock-chip-agent">{tab.agentId}</span>
              {word && <span className="lc-dock-chip-state">{word}</span>}
              {showAge && waitAge !== null && <span className="lc-dock-chip-age" data-testid="dock-chip-age">{compactDuration(waitAge)}</span>}
              {act && <span className="lc-dock-chip-div" aria-hidden />}
              {act && <ActivityLineText line={act} className="lc-dock-chip-act" testId="dock-chip-act" />}
            </button>
            <button
              type="button"
              className="lc-dock-chip-close"
              onClick={() => closeTabWithConfirm(tab.tabId)}
              aria-label={`Close ${title}`}
              title="Close this session"
            >
              <X size={12} aria-hidden />
            </button>
          </span>
        );
      })}
    </div>
  );
}
