// B635 (T3 plan K8, his variant; his pick 2026-11-24: V3, no blocking): a big session whose prompt
// cache is gone re-reads all of it at full price on the next message. The pane opens at once and
// nothing is asked until he sends: the first Enter on a session over the threshold with a cold
// cache shows one line above the field (the re-read and its cost); a second Enter sends, Esc takes
// the line down and keeps the draft. Under the threshold, or with the cache warm, it sends straight
// on. No "compact first" action (his words: a compact after the cache is gone re-reads the whole
// session anyway); Claude Code's own idle compaction (B186, 400k, set by Mizar at spawn) is the
// compact-while-warm part.

import { create } from "zustand";
import { sessionCache } from "@/lib/session-cache";
import { DEFAULT_CACHE_TTL_MS, compactDuration } from "@/lib/pane-signal";
import { usePaneSignalStore } from "@/stores/paneSignalStore";
import { useStatuslineFeedStore } from "@/stores/statuslineFeedStore";
import { useResumeCtxStore } from "@/stores/resumeCtxStore";
import { lastRequestAt, useLastRequestStore } from "@/stores/lastRequestStore";
import { readLocalJson, writeLocalJson } from "@/lib/local-store";
import type { SessionCache } from "@/lib/session-cache";
import { calcCredits, formatCredits, formatTokensCompact } from "@/lib/statusline-bridge";

/** The choices of the Settings row; 0 = off (never asks). */
export const COLD_SEND_THRESHOLDS = [0, 100_000, 200_000, 300_000, 500_000] as const;
export const COLD_SEND_DEFAULT = 200_000;
const KEY = "lc-cold-send-v1";

/** Ask before the send? Only over the threshold, with the context size known and the cache cold. */
function coldSendAsks(i: { tokens: number | null; threshold: number; cache: SessionCache | null }): boolean {
  return i.threshold > 0 && i.tokens !== null && i.tokens >= i.threshold && i.cache?.kind === "cold";
}

export interface ColdSendLine {
  /** "3h 20m" since the last message, when longer than the cache lasts; null = cold by Claude Code's report */
  idle: string | null;
  tokens: string;
  /** "≈ 55K cr" on the status line's scale */
  credits: string;
  /** "≈ $2.06" at the model's API input price */
  usd: string;
  /** the draft and the session it was shown for: its next Enter sends only that one */
  draft?: string;
  sessionId?: string;
}

/** What the line says: how long it has been cold, the tokens re-read, their cost. */
function coldSendLine(i: { tokens: number; model: string; cache: SessionCache | null; now: number; ttlMs: number }): ColdSendLine {
  // the idle time only when it explains the cold cache (longer than its TTL); else Claude Code's report
  const since = i.cache?.lastMs != null && i.now - i.cache.lastMs >= i.ttlMs ? i.cache.lastMs : null;
  // one rate for both figures: the model's rate for a prompt this size (a long prompt costs more,
  // B91), credits on the Max scale (2/15 of USD per MTok), so the dollars are credits x 7.5 / 1e6
  const credits = calcCredits({ cache_creation_input_tokens: i.tokens }, i.model);
  const usd = (credits * 7.5) / 1_000_000;
  return {
    idle: since === null ? null : compactDuration(i.now - since),
    tokens: formatTokensCompact(i.tokens),
    credits: `≈ ${formatCredits(Math.round(credits))} cr`,
    usd: `≈ $${usd.toFixed(2)}`,
  };
}

interface Store {
  threshold: number;
  /** the context size and model each pane's status line shows (PaneStatusline publishes them) */
  ctx: Record<string, { tokens: number | null; model: string | null } | undefined>;
  setCtx: (tabId: string, tokens: number | null, model: string | null) => void;
  /** the line shown per pane (the first Enter); its next Enter sends */
  shown: Record<string, ColdSendLine | undefined>;
  /** a pane's session that sent through the line stays quiet until then (`tabId:sessionId`) */
  quietUntil: Record<string, number | undefined>;
  setThreshold: (n: number) => void;
  show: (tabId: string, line: ColdSendLine) => void;
  dismiss: (tabId: string) => void;
  /** the line's Enter went through: quiet for that pane's session until `until` */
  passed: (tabId: string, quietKey: string, until: number) => void;
}

const loadThreshold = (): number => {
  const v = readLocalJson<{ threshold?: number }>(KEY, {}).threshold;
  return typeof v === "number" && (COLD_SEND_THRESHOLDS as readonly number[]).includes(v) ? v : COLD_SEND_DEFAULT;
};

export const useColdSendStore = create<Store>((set, get) => ({
  threshold: loadThreshold(),
  ctx: {},
  setCtx: (tabId, tokens, model) => {
    const cur = get().ctx[tabId];
    if (cur && cur.tokens === tokens && cur.model === model) return;
    set({ ctx: { ...get().ctx, [tabId]: { tokens, model } } });
  },
  shown: {},
  quietUntil: {},
  setThreshold: (n) => {
    set({ threshold: n });
    writeLocalJson(KEY, { threshold: n });
  },
  show: (tabId, line) => set({ shown: { ...get().shown, [tabId]: line } }),
  dismiss: (tabId) => {
    if (!get().shown[tabId]) return;
    const { [tabId]: _gone, ...rest } = get().shown;
    set({ shown: rest });
  },
  passed: (tabId, quietKey, until) => {
    const { [tabId]: _gone, ...rest } = get().shown;
    set({ shown: rest, quietUntil: { ...get().quietUntil, [quietKey]: until } });
  },
}));

export interface ColdSendInputs {
  tabId: string;
  sessionId: string;
  /** the message about to go */
  draft: string;
  tokens: number | null;
  model: string;
  cache: SessionCache | null;
  ttlMs: number;
  now: number;
}

/**
 * The composer's gate for one typed send: "send" (go on), or "hold" (the line is now shown; nothing
 * is sent). The line's own next Enter sends, and the pane stays quiet for a cache's lifetime after.
 */
export function coldSendGate(i: ColdSendInputs): "send" | "hold" {
  const st = useColdSendStore.getState();
  const quietKey = `${i.tabId}:${i.sessionId}`;
  const shown = st.shown[i.tabId];
  // the line's next Enter sends - the same words to the same session only (a changed draft, a new
  // session in the pane is asked about afresh)
  if (shown && shown.draft === i.draft && shown.sessionId === i.sessionId) {
    st.passed(i.tabId, quietKey, i.now + i.ttlMs);
    return "send";
  }
  if ((st.quietUntil[quietKey] ?? 0) > i.now || !coldSendAsks({ tokens: i.tokens, threshold: st.threshold, cache: i.cache })) {
    st.dismiss(i.tabId);
    return "send";
  }
  st.show(i.tabId, { ...coldSendLine({ tokens: i.tokens!, model: i.model, cache: i.cache, now: i.now, ttlMs: i.ttlMs }), draft: i.draft, sessionId: i.sessionId });
  return "hold";
}

/** The gate's inputs for a pane, from what its status line and the sidebar already read: the context
 *  size and model, the cache (Claude Code's own report, else the last turn's end plus the TTL). */
export function coldSendInputsFor(tab: { tabId: string; session: { session_id: string } | null }, draft: string, now = Date.now()): ColdSendInputs {
  const sid = tab.session?.session_id ?? "";
  const ctx = useColdSendStore.getState().ctx[tab.tabId];
  const seed = useResumeCtxStore.getState().byTab[tab.tabId];
  const ttlMs = usePaneSignalStore.getState().cacheTtlByTab[tab.tabId] ?? DEFAULT_CACHE_TTL_MS;
  // the last request that kept the cache warm: a turn's end, the resumed transcript's last message,
  // Not the pane's screen activity: a resume repaints the screen and sends no request (QA C51). A
  // send into a running turn never reaches this gate (send-message.ts: midTurn).
  // B683: and every model call inside a long turn - all of it the one last-request clock (I0043).
  const lastEnd = lastRequestAt(useLastRequestStore.getState().byKey, tab.tabId, sid);
  const reading = sid ? useStatuslineFeedStore.getState().bySession[sid] : null;
  return {
    tabId: tab.tabId,
    sessionId: sid,
    draft,
    tokens: ctx?.tokens ?? seed?.tokens ?? null,
    model: ctx?.model ?? seed?.model ?? reading?.model.id ?? "opus",
    cache: sessionCache({ reading, lastEndTurnTs: lastEnd, ttlMs, now }),
    ttlMs,
    now,
  };
}
