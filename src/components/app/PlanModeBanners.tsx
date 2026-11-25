// The "PLAN MODE active" banners across the top, one per pane in plan mode (B83: moved out of
// App.tsx unchanged).
//
// T328 session 119 polish iter 4 (Bug J): /plan banner visual indicator.
//
// s825-fix2 C3 — the banner is DERIVED, never asserted. It used to be switched on by the local
// `lc-plan-mode-on` event the moment `/plan` was typed, i.e. it announced a mode change that
// never happened, and nothing could switch it off: the sweep watched it survive plan exit via
// ExitPlanMode, the session's close and a whole new session. Truth = CC's own footer
// (`⏸ plan mode on`), read from the pane's buffer into `ccStatusStore`, per tab.

import { useEffect, useState } from "react";
import { useTabsStore } from "@/stores/tabsStore";
import { useCcStatusStore } from "@/stores/ccStatusStore";

export function PlanModeBanners() {
  const tabs = useTabsStore((s) => s.tabs);
  const ccBySession = useCcStatusStore((s) => s.bySession);
  const planModeTabIds = tabs
    // B585 review (6): a session Claude Code left is in no mode
    .filter((t) => t.session && t.status !== "ended" && ccBySession[t.session.session_id]?.permissionMode === "plan")
    .map((t) => t.tabId);
  const [dismissedPlanTabIds, setDismissedPlanTabIds] = useState<Set<string>>(new Set());
  const visiblePlanTabIds = planModeTabIds.filter((id) => !dismissedPlanTabIds.has(id));
  const dismissPlanMode = (tabId: string) => {
    setDismissedPlanTabIds((prev) => new Set(prev).add(tabId));
  };
  // A dismissal is for THIS stay in plan mode: once the pane leaves it, the next entry must be
  // announced again.
  const planKey = planModeTabIds.join("|");
  useEffect(() => {
    setDismissedPlanTabIds((prev) => {
      const live = new Set(planKey ? planKey.split("|") : []);
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [planKey]);

  if (visiblePlanTabIds.length === 0) return null;
  // B171: a neutral row (the CC version banner's look), not the old gradient bar - plan mode is a state of
  // the session, not something waiting on him (DESIGN.md 3b).
  return (
    <div className="lc-plan-banners">
      {visiblePlanTabIds.map((tabId) => {
        const t = tabs.find((x) => x.tabId === tabId);
        return (
          <div key={tabId} className="lc-plan-banner" role="status">
            <span>
              ⏸ PLAN MODE active — {t?.label ?? tabId} · Claude is not editing files
              or running commands. Release: Shift+Tab in the session.
            </span>
            <button
              type="button"
              className="lc-app-bar-btn"
              onClick={() => dismissPlanMode(tabId)}
              title="Hide banner (does not turn off plan mode — dismiss only)"
              aria-label="Hide banner"
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
