// B88/B98: when he last looked at each pane, and the prompt-cache TTL each pane's session last wrote.

import { create } from "zustand";
import { EMPTY_TRACK, type WarmTrack } from "@/lib/pane-warmth";

/** B98: when he last looked at each pane (ms). Not React state - it changes every tick while a pane
 *  is active, and the readers (PaneShell, dock, top bar) re-render on their own clocks anyway. */
const seenAtByTab = new Map<string, number>();
/** B241: a gap this long between two marks makes the next one a new pick-up, which re-renders. */
export const SEEN_PICKUP_GAP_MS = 1000;
export function noteSeen(tabId: string, at: number = Date.now()): void {
  const prev = seenAtByTab.get(tabId) ?? 0;
  if (prev >= at) return;
  seenAtByTab.set(tabId, at);
  // B241: a pick-up (a scroll, press or key) shows at once, not on the clock's next tick (up to
  // 750 ms later) - but a continuous scroll marks on every wheel event, so only the first mark after
  // a quiet second wakes the readers (the pane, the sidebar rows, the dock).
  if (at - prev > SEEN_PICKUP_GAP_MS) useSeenVersionStore.setState((s) => ({ v: { ...s.v, [tabId]: (s.v[tabId] ?? 0) + 1 } }));
}
/**
 * B371 (report 2026-10-26-0914; delegated pick 2026-10-27, docs/redesign/b371/SPEC.md): "mark as
 * unread" - the pane counts as not seen since its last reply, so a finished session lights up again
 * ("your turn", the warm row) until he picks it up the usual way (a scroll, press or key in it).
 */
export function markUnread(tabId: string): void {
  seenAtByTab.set(tabId, 0);
  useSeenVersionStore.setState((s) => ({ v: { ...s.v, [tabId]: (s.v[tabId] ?? 0) + 1 } }));
}
/** B241: bumped on a pick-up, so the readers of seenAt re-render at once. */
export const useSeenVersionStore = create<{ v: Record<string, number> }>(() => ({ v: {} }));
export function seenAt(tabId: string): number {
  return seenAtByTab.get(tabId) ?? 0;
}

/** B102: when Claude last replied in each pane (an assistant record arrived live), ms. */
const replyAtByTab = new Map<string, number>();
export function noteReply(tabId: string, at: number = Date.now()): void {
  replyAtByTab.set(tabId, at);
}
export function lastReplyAt(tabId: string): number {
  return replyAtByTab.get(tabId) ?? 0;
}

/** B217: each pane's warmth track (the working stretch, the wait, the last arrival; lib/pane-warmth).
 *  Not React state, like the seen times: it survives re-renders and remounts, not restarts. */
const warmTrackByTab = new Map<string, WarmTrack>();
export function warmTrack(tabId: string): WarmTrack {
  return warmTrackByTab.get(tabId) ?? EMPTY_TRACK;
}
export function setWarmTrack(tabId: string, t: WarmTrack): void {
  warmTrackByTab.set(tabId, t);
}

/** B220: a closed (or moved-out) tab's per-tab entries go with it - the seen and reply times, the
 *  warmth track and the cache TTL - so the maps follow the live tabs. */
export function forgetPaneSignals(tabId: string): void {
  seenAtByTab.delete(tabId);
  replyAtByTab.delete(tabId);
  warmTrackByTab.delete(tabId);
  if (tabId in usePaneSignalStore.getState().cacheTtlByTab) {
    usePaneSignalStore.setState((s) => {
      const { [tabId]: _gone, ...rest } = s.cacheTtlByTab;
      return { cacheTtlByTab: rest };
    });
  }
}

/** Test seam: how many tabs the module maps hold. */
export function __paneSignalMapSizes(): { seen: number; reply: number; warm: number } {
  return { seen: seenAtByTab.size, reply: replyAtByTab.size, warm: warmTrackByTab.size };
}

/**
 * B102 / B241 (owner 2026-10-19: "scroll, click or key"): document-level listeners mark a pane seen
 * on a press inside it, a wheel scroll over it and a key typed while focus is in it, read by the
 * pane's `data-pane-tab` - capture phase, so no inner handler can swallow it. Focus entering a pane
 * does not count: the app moves focus by itself (B241). Installed once.
 */
let seenListenersInstalled = false;
export function installSeenListeners(): void {
  if (seenListenersInstalled || typeof document === "undefined") return;
  seenListenersInstalled = true;
  const mark = (e: Event) => {
    const el = e.target instanceof Element ? e.target.closest("[data-pane-tab]") : null;
    const tabId = el?.getAttribute("data-pane-tab");
    if (tabId) noteSeen(tabId);
  };
  document.addEventListener("pointerdown", mark, true);
  document.addEventListener("wheel", mark, { capture: true, passive: true });
  document.addEventListener("keydown", mark, true);
}

interface PaneSignalState {
  /** tabId -> the TTL (ms) the session's last cache write used. */
  cacheTtlByTab: Record<string, number>;
  noteCacheTtl: (tabId: string, ttlMs: number) => void;
}

export const usePaneSignalStore = create<PaneSignalState>((set, get) => ({
  cacheTtlByTab: {},
  noteCacheTtl: (tabId, ttlMs) => {
    if (get().cacheTtlByTab[tabId] === ttlMs) return;
    set((s) => ({ cacheTtlByTab: { ...s.cacheTtlByTab, [tabId]: ttlMs } }));
  },
}));
