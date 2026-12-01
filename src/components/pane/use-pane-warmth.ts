// B654 (3), from PaneShell: a pane's warmth (B217 SPEC § 3) - warm = something new waits for him.
// The track (working stretch, the wait, the last arrival) steps on this pane's clock and lives per
// tab outside React; the pane root draws it (data-warm / data-warm-kind / --warm-settle, shell.css),
// with the arrival's moments and the taskbar / Dock count.
import { useEffect, useLayoutEffect, useState } from "react";
import { setWarmTrack, warmTrack } from "@/stores/paneSignalStore";
import { stepWarmTrack, warmAttrs, warmth } from "@/lib/pane-warmth";
import { usePaneWarmthStore } from "@/stores/paneWarmthStore";
import { motionEnabled } from "@/lib/motion";
import type { attentionState } from "@/lib/attention-state";
import type { Tab } from "@/stores/tabsStore";
import { usePaneMoments } from "./use-pane-moments";

export function usePaneWarmth({ tab, attention, isActive, windowFocused, now }: {
  tab: Tab;
  attention: ReturnType<typeof attentionState>;
  isActive: boolean;
  windowFocused: boolean;
  now: number;
}) {
  // B217 (SPEC § 3): warm = something new waits for him. The track (working stretch, the wait, the
  // last arrival) advances on this pane's clock and lives per tab outside React; the result goes on
  // the pane root as data-warm / data-warm-kind / --warm-settle for shell.css.
  const track = stepWarmTrack(warmTrack(tab.tabId), {
    attention,
    active: isActive,
    windowFocused,
    motion: motionEnabled(),
    now,
  });
  // B234: the step is computed from the stored track during render (pure: a render React throws
  // away, or StrictMode's second one, steps from the same point), and stored only once committed.
  useLayoutEffect(() => {
    setWarmTrack(tab.tabId, track);
  });
  const warmNow = warmth({ attention, active: isActive, windowFocused, arrivalAt: track.arrivalAt, arrivalMs: track.arrivalMs, now });
  const warm = warmAttrs(warmNow);
  // B183 batch 1: the landing light, the turn end's cross-fade, the glow's melt on a pick-up
  const moments = usePaneMoments({ tabId: tab.tabId, sessionId: tab.session?.session_id, attnKind: attention.kind, warm: warmNow, active: isActive, windowFocused, now });
  // B220: the arrival CONTINUES across a remount (a move between windows, a re-keyed grid): the CSS
  // animation starts when the element first carries data-warm="arrive", so it gets a negative delay
  // of the time already played - fixed per arrival from the moment this element first saw it
  // (changing it later would shift a running animation). A new arrival starts at ~0.
  const arriveKey = warmNow.phase === "arrive" ? track.arrivalAt : 0;
  const [arriveSeen, setArriveSeen] = useState(() => ({ key: arriveKey, at: now }));
  if (arriveSeen.key !== arriveKey) setArriveSeen({ key: arriveKey, at: now });
  const arriveDelayMs = arriveKey > 0 ? Math.max(0, (arriveSeen.key === arriveKey ? arriveSeen.at : now) - arriveKey) : 0;
  // B217 review: the taskbar / Dock count reads what this pane draws (paneWarmthStore)
  useEffect(() => {
    usePaneWarmthStore.getState().setLevel(tab.tabId, warmNow.level);
  }, [tab.tabId, warmNow.level]);
  useEffect(() => () => usePaneWarmthStore.getState().clear(tab.tabId), [tab.tabId]);
  return { warmNow, warm, moments, arriveDelayMs };
}
