// B183 batch 1 (SPEC items 1-3): the pane root's one-shot moments - the landing light, the turn-end
// cross-fade and the warm glow's melt. The decisions are lib/pane-moments.ts; this hook keeps the
// short-lived state between renders. Each moment starts from a change seen DURING a render (the
// "derived state" pattern: React re-renders before committing), so the first committed DOM already
// carries it - no frame without it, which would end a CSS transition before it began - and a mount
// starts none.

import { useEffect, useState } from "react";
import type { AttentionKind } from "@/lib/attention-state";
import type { Warmth } from "@/lib/pane-warmth";
import { inPane } from "@/lib/pane-warmth";
import { motionEnabled } from "@/lib/motion";
import {
  LAND_MS,
  MELT_MS,
  TURN_END_FADE_MS,
  interruptedAt,
  landingFace,
  meltOnPickUp,
  noteInterrupt,
  turnEndFades,
  type Melt,
} from "@/lib/pane-moments";
import { useTabsStore } from "@/stores/tabsStore";

// a little past each length, so the layer is gone only after its fade has finished
const TAIL_MS = 40;

export interface PaneMoments {
  /** `data-attn-end`: the working loops are fading out. */
  attnEnd: boolean;
  /** The warmth a melting pane keeps drawing (`data-warm="leave"`), or null. */
  melt: Melt | null;
  /** `data-land`: the landing light's face, or none. */
  land: "a" | "b" | undefined;
}

export function usePaneMoments({
  tabId,
  sessionId,
  attnKind,
  warm,
  active,
  windowFocused,
  now,
}: {
  tabId: string;
  sessionId: string | undefined;
  attnKind: AttentionKind;
  warm: Warmth;
  active: boolean;
  windowFocused: boolean;
  now: number;
}): PaneMoments {
  const motion = motionEnabled();

  // an Esc to this session: the turn it ends is cut, not faded
  useEffect(() => {
    if (!sessionId) return;
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ sessionId?: string }>).detail;
      if (d?.sessionId === sessionId) noteInterrupt(sessionId, Date.now());
    };
    window.addEventListener("lc-interrupt-sent", on);
    return () => window.removeEventListener("lc-interrupt-sent", on);
  }, [sessionId]);

  // 2. turn end
  const [prevKind, setPrevKind] = useState(attnKind);
  const [endSeq, setEndSeq] = useState(0);
  if (prevKind !== attnKind) {
    setPrevKind(attnKind);
    if (turnEndFades(prevKind, attnKind, interruptedAt(sessionId), now, motion)) setEndSeq((n) => (n > 0 ? n + 1 : 1));
    else if (endSeq !== 0) setEndSeq(0);
  }
  useEffect(() => {
    if (endSeq === 0) return;
    const t = window.setTimeout(() => setEndSeq(0), TURN_END_FADE_MS + TAIL_MS);
    return () => window.clearTimeout(t);
  }, [endSeq]);

  // 3. melt
  const [prevWarm, setPrevWarm] = useState(warm);
  const [melt, setMelt] = useState<(Melt & { seq: number }) | null>(null);
  if (prevWarm.phase !== warm.phase || prevWarm.kind !== warm.kind) {
    setPrevWarm(warm);
    const m = meltOnPickUp(prevWarm, warm, inPane(active, windowFocused), motion);
    if (m) setMelt({ ...m, seq: (melt?.seq ?? 0) + 1 });
    else if (melt) setMelt(null);
  }
  const meltSeq = melt?.seq ?? 0;
  useEffect(() => {
    if (meltSeq === 0) return;
    const t = window.setTimeout(() => setMelt(null), MELT_MS + TAIL_MS);
    return () => window.clearTimeout(t);
  }, [meltSeq]);

  // 1. landing light (tabsStore marks the pane; it is cleared after the light)
  const arrived = useTabsStore((s) => s.arrivedTabId === tabId);
  // only the pane that arrived follows the counter: a jump re-renders it, not all 9-15 panes
  const seq = useTabsStore((s) => (s.arrivedTabId === tabId ? s.arrivedSeq : 0));
  useEffect(() => {
    if (!arrived) return;
    const t = window.setTimeout(() => useTabsStore.getState().clearArrived(tabId), LAND_MS + TAIL_MS);
    return () => window.clearTimeout(t);
  }, [arrived, seq, tabId]);
  const land = landingFace(arrived, seq, Boolean(warm.phase) || melt !== null, motion);

  return { attnEnd: endSeq > 0, melt, land };
}
