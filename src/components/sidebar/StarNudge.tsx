// B631 (his pick 2026-11-24, variant 2): one quiet sidebar line above the footer's meters that asks
// once for a star on GitHub - the rules are in lib/star-nudge.ts. No motion (it joins the list like a
// new project row), no amber (amber means "needs you"); the star is in the secondary ink.

import { useEffect } from "react";
import { Star, X } from "lucide-react";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { usePtyAgentsStore } from "@/stores/ptyAgentsStore";
import { usePaneWarmthStore, warmTabIds } from "@/stores/paneWarmthStore";
import { workingPanes } from "@/lib/update-busy";
import { msSinceInput } from "@/lib/last-input";
import { pollWhileVisible } from "@/lib/visible-poll";
import { PUBLIC_REPO_PAGE } from "@/lib/report-github";
import { openUrl } from "@/lib/tauri";
import { PRODUCT } from "@/lib/product";
import { markStarDone, markStarShown, starNudgeNow, starNudgeVisible, STAR_AFTER_PROMPTS, useStarNudgeState } from "@/lib/star-nudge";

function quietMoment() {
  const { tabs } = useTabsStore.getState();
  const open = new Set(tabs.map((t) => t.tabId));
  return {
    workingPanes: workingPanes(tabs, usePaneActivityStore.getState().byTab, usePtyAgentsStore.getState().bySession).length,
    waitingPanes: warmTabIds(usePaneWarmthStore.getState().levelByTab).filter((id) => open.has(id)).length,
    msSinceInput: msSinceInput(),
  };
}

export function StarNudge() {
  const s = useStarNudgeState();
  // none while the public repository has no name: then nothing is asked
  const url = PUBLIC_REPO_PAGE;
  const waiting = !!url && !s.done && !s.shown && s.sent >= STAR_AFTER_PROMPTS;
  // past the count, a look every 5 s for the quiet moment; it stops once the line is shown
  useEffect(() => {
    if (!waiting) return;
    return pollWhileVisible(() => {
      if (starNudgeVisible(starNudgeNow(), quietMoment())) markStarShown();
    }, 5000);
  }, [waiting]);
  if (!url || !s.shown || s.done) return null;
  const open = () => {
    markStarDone();
    void openUrl(url).catch(() => {});
  };
  return (
    <div className="lc-star-line" data-testid="star-nudge">
      <button type="button" className="lc-star-line-main" onClick={open} title={`${PRODUCT} is free and open source. A star helps others find it.`}>
        <Star size={14} aria-hidden className="lc-star-line-star" />
        <span className="lc-star-line-label is-long">
          Star {PRODUCT} on GitHub <em>· open source</em>
        </span>
        <span className="lc-star-line-label is-short">Star on GitHub</span>
      </button>
      <button type="button" className="lc-star-line-x" onClick={markStarDone} title="Don't show this again" aria-label="Don't show this again">
        <X size={12} aria-hidden />
      </button>
    </div>
  );
}
