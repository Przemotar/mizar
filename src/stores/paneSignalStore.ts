// B88/B98: when he last looked at each session, and the prompt-cache TTL each pane's session last wrote.

import { create } from "zustand";
import { EMPTY_TRACK, type WarmTrack } from "@/lib/pane-warmth";
import { paneSessionIds } from "@/lib/background-sessions";
import { readLocalJson, writeLocalJson } from "@/lib/local-store";
import type { Tab } from "@/stores/tabsStore";

/**
 * B98 / O0120 (his pick 27.11: per session, persisted): when he last looked at each SESSION (ms), the
 * one store for pane rows and detached rows, kept across restarts. Callers pass a pane's tab id or a
 * session uuid; a tab resolves to the session it holds (a pane with none yet stays in memory under
 * its tab id). Not React state - it changes every tick while a pane is active.
 */
const SEEN_KEY = "cl-seen-v1";
let seenAtByKey: Map<string, number> | null = null;
const unbound = new Set<string>();
let tabsOf: () => readonly Tab[] = () => [];
/** tabsStore hands over its tabs once, so a tab id resolves to its session without an import cycle. */
export const bindSeenToTabs = (get: () => readonly Tab[]) => void (tabsOf = get);
function seenKey(id: string): string {
  const tab = tabsOf().find((t) => t.tabId === id);
  const uuid = tab ? paneSessionIds([tab])[0] : id;
  if (!uuid) {
    unbound.add(id);
    return id;
  }
  // B761: a pane looked at before its session id came keeps that time under the session
  if (uuid !== id && unbound.delete(id)) {
    const m = seenMap();
    const early = m.get(id);
    m.delete(id);
    if (early !== undefined && early > (m.get(uuid) ?? 0)) m.set(uuid, early);
  }
  return uuid;
}
function seenMap(): Map<string, number> {
  seenAtByKey ??= new Map(Object.entries(readLocalJson<Record<string, number>>(SEEN_KEY, readLocalJson("cl-detached-seen-v1", {}))));
  return seenAtByKey;
}
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function setSeen(id: string, at: number): void {
  seenMap().set(seenKey(id), at);
  saveTimer ??= setTimeout(() => {
    saveTimer = null;
    // the newest 200 sessions; a private window keeps them for this run only
    const keep = [...seenMap()].filter(([k]) => !unbound.has(k)).sort((x, y) => y[1] - x[1]).slice(0, 200);
    writeLocalJson(SEEN_KEY, Object.fromEntries(keep));
  }, 1000);
}
const bump = (id: string) => useSeenVersionStore.setState((s) => ({ v: { ...s.v, [id]: (s.v[id] ?? 0) + 1 } }));
/** B241: a gap this long between two marks makes the next one a new pick-up, which re-renders. */
export const SEEN_PICKUP_GAP_MS = 1000;
export function noteSeen(id: string, at: number = Date.now()): void {
  const prev = seenAt(id);
  if (prev >= at) return;
  setSeen(id, at);
  // B241: a pick-up (a scroll, press or key) shows at once, not on the clock's next tick (up to
  // 750 ms later) - but a continuous scroll marks on every wheel event, so only the first mark after
  // a quiet second wakes the readers (the pane, the sidebar rows, the dock).
  if (at - prev > SEEN_PICKUP_GAP_MS) bump(id);
}
/**
 * B371 (report 2026-10-26-0914; delegated pick 2026-10-27, docs/redesign/b371/SPEC.md): "mark as
 * unread" - the session counts as not seen since its last reply, so a finished session lights up again
 * ("your turn", the warm row) until he picks it up the usual way (a scroll, press or key in it).
 * B628: an Undo puts a seen time back as it was (`restoreSeen`).
 */
export function restoreSeen(id: string, at: number): void {
  setSeen(id, at);
  bump(id);
}
export const markUnread = (id: string) => restoreSeen(id, 0);
/** B241: bumped on a pick-up, so the readers of seenAt re-render at once. */
export const useSeenVersionStore = create<{ v: Record<string, number> }>(() => ({ v: {} }));
export function seenAt(id: string): number {
  return seenMap().get(seenKey(id)) ?? 0;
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

/** B220: a closed (or moved-out) tab's per-tab entries go with it - the reply time, the warmth track,
 *  the cache TTL and a seen time it held under its own id - so the maps follow the live tabs. The
 *  session's seen time stays (O0120). */
export function forgetPaneSignals(tabId: string): void {
  unbound.delete(tabId);
  seenAtByKey?.delete(tabId);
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
  return { seen: seenAtByKey?.size ?? 0, reply: replyAtByTab.size, warm: warmTrackByTab.size };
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
