// s835 — ONE poll of the usage API, however many gauges are on screen.
//
// The 5h / 7d gauge used to exist only in the sidebar footer, and owned its polling privately
// inside `AppBar`. The owner asked for the same gauge in the TOP BAR as well (so it survives a
// collapsed sidebar), and a second component with a second `useEffect` would have meant a second
// request per minute for a number that moves in hours — and two readers that can disagree.
//
// So the poll lives here, once, refcounted: the first subscriber starts it, the last one stops it.
// The cadence: on mount, on window focus, on visibilitychange, every 60 s while the reads succeed,
// backing off to at most 5 min while they fail or the window is hidden (T1857, `usage-poller.ts`); the
// reader itself widens the gap between requests after a 429 and serves its cache meanwhile (B379, quota.rs);
// never while the gauge switch is off.

import { useEffect, useMemo, useState } from "react";
import {
  onStatuslineReading,
  readCcStatuslineReadings,
  readUsageQuota,
  type RateLimitsPayload,
  type StatuslineReading,
} from "@/lib/tauri";
import { useStatuslineFeedStore, accountLimits } from "@/stores/statuslineFeedStore";
import { useSpendRateStore } from "@/stores/spendRateStore";
import { fiveHourPace, type FiveHourPace } from "@/lib/limits-pace";
import { QUOTA_GAUGE_FLAG, usageApiEnabled, type UsageQuotaState } from "@/lib/app-quota";
import { createUsagePoller } from "@/lib/usage-poller";
import { PRODUCT } from "@/lib/product";

type Listener = (u: UsageQuotaState | null) => void;
type RateLimitsListener = (r: RateLimitsPayload | null) => void;

const listeners = new Set<Listener>();
let latest: UsageQuotaState | null = null;
// T1775: Claude Code's OWN 5h / 7d figures, teed by the statusline shim. Polled on the same tick
// as the endpoint — it is a file read, so the cadence costs nothing and the two sources stay
// comparable in the same minute.
const rateLimitListeners = new Set<RateLimitsListener>();
let latestRateLimits: RateLimitsPayload | null = null;
let started = false;

function gaugeEnabled(): boolean {
  try {
    return window.localStorage?.getItem(QUOTA_GAUGE_FLAG) !== "false";
  } catch {
    return true;
  }
}

/** T1857: when the last GOOD reading was taken (ms), so a failed call can still state its age. */
let lastGoodAt: number | null = null;

function publish(u: UsageQuotaState | null): void {
  latest = u;
  listeners.forEach((l) => l(latest));
}

/** T1857: the call to the reader itself failed - keep the last figures, say they are stale and why. */
export function staleAfterError(prev: UsageQuotaState | null, reason: string, ageSeconds: number | null): UsageQuotaState {
  const why = `${PRODUCT}'s usage reader failed (${reason})`;
  if (prev && prev.available) return { ...prev, stale: true, reason: why, age_seconds: ageSeconds ?? prev.age_seconds };
  return {
    available: false,
    reason: why,
    five_hour_pct: null,
    five_hour_resets_at: null,
    seven_day_pct: null,
    seven_day_resets_at: null,
    age_seconds: null,
  };
}

// T1857: the poll (see `usage-poller.ts` for why it replaced the fixed interval).
const poller = createUsagePoller<UsageQuotaState | null>({
  fetch: () => {
    refreshReadings();
    // B598 / I0037: the user's switch goes to Rust, which reads the token only when it is on; off is
    // an answer, not a failure.
    return readUsageQuota(usageApiEnabled());
  },
  isFailure: (u) => !u || (!u.available && !u.off) || !!u.stale,
  onValue: (u) => {
    // B381: an account switch is noticed here (the reader names the signed-in account)
    if (u?.account_id) {
      const before = useStatuslineFeedStore.getState().accountId;
      useStatuslineFeedStore.getState().noteAccount(u.account_id);
      if (before && before !== u.account_id) publishRateLimits(currentAccountLimits());
    }
    if (u && u.available && !u.stale) lastGoodAt = Date.now() - (u.age_seconds ?? 0) * 1000;
    publish(u ?? null);
  },
  onError: (reason) => {
    const age = lastGoodAt === null ? null : Math.round((Date.now() - lastGoodAt) / 1000);
    publish(staleAfterError(latest, reason, age));
  },
  isHidden: () => typeof document !== "undefined" && document.hidden,
  enabled: gaugeEnabled,
  now: () => Date.now(),
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (id) => window.clearTimeout(id as number),
});

/** The account's limits, in the shape the gauges have read since T1775. B370: always derived from
 *  the whole store (`accountLimits`), which already refuses a session's older reading (a late poll
 *  result), so no `at` guard here: it would freeze the gauge when an ended window drops out. */
/** B370 / B381: the account's limits from every session's reading, minus those from before a switch. */
function currentAccountLimits(): RateLimitsPayload | null {
  const s = useStatuslineFeedStore.getState();
  return accountLimits(s.bySession, Date.now(), s.switchSnapshot);
}

function publishRateLimits(r: RateLimitsPayload | null): void {
  latestRateLimits = r;
  rateLimitListeners.forEach((l) => l(latestRateLimits));
}

/** B297: a reading pushed by the Rust watcher: into the store, and onto the gauges as the account's
 *  limits across every session's reading (B370: not simply the newest file's). */
export function ingestPushedReading(r: StatuslineReading): void {
  useStatuslineFeedStore.getState().ingest(r);
  // B398: each reading carries its session's cumulative cost; the spend rate is its steps.
  useSpendRateStore.getState().ingestReadings([r]);
  const account = currentAccountLimits();
  if (account) publishRateLimits(account);
}

/**
 * B297: every session's whole reading, for the pane bars, the pace history and the gauges. One
 * folder walk on the Rust side (B299 (5): the gauges' figures come from the readings in the
 * store, not a second walk). The push (`lc-statusline`) is the primary path, this is its
 * initial load and fallback. A missing folder is "no reading", never a zero.
 */
function refreshReadings(): void {
  readCcStatuslineReadings()
    .then((rs) => {
      if (rs.length > 0) {
        useStatuslineFeedStore.getState().ingestAll(rs);
        useSpendRateStore.getState().ingestReadings(rs);
      }
      publishRateLimits(currentAccountLimits());
    })
    .catch(() => {});
}

let unlistenPush: (() => void) | null = null;
/** B299 (4): which `start()` a pending `listen()` belongs to; a stale one unlistens at once. */
let generation = 0;
const onWake = () => poller.pollNow();
/** B598: the usage-request switch flipped in Settings - ask (or stop asking) at once. */
const onPref = (e: Event) => {
  if ((e as CustomEvent<{ key?: string }>).detail?.key === "usage-api") poller.pollNow();
};

function start(): void {
  if (started) return;
  started = true;
  const gen = ++generation;
  window.addEventListener("focus", onWake);
  window.addEventListener("lc-pref-changed", onPref);
  document.addEventListener("visibilitychange", onWake);
  poller.start();
  // B299 (2): the poll never fetches while the gauge switch is off, but the pane bars still need
  // the readings on screen at start.
  if (!gaugeEnabled()) refreshReadings();
  try {
    onStatuslineReading(ingestPushedReading)
      .then((un) => {
        if (started && gen === generation) unlistenPush = un;
        else un();
      })
      .catch(() => {
        /* no event plugin (a test, the gate's mock without it): the poll tick carries on */
      });
  } catch {
    /* a test's partial mock of the IPC barrel has no listener: the poll tick carries on */
  }
}

function stop(): void {
  if (!started) return;
  started = false;
  poller.stop();
  window.removeEventListener("focus", onWake);
  window.removeEventListener("lc-pref-changed", onPref);
  document.removeEventListener("visibilitychange", onWake);
  if (unlistenPush) {
    unlistenPush();
    unlistenPush = null;
  }
}

/**
 * B297 § 7: the 5-hour pace projection from the readings' history, judged against the window's
 * reset on the gauges. Recomputed on every store change and once a minute (the clock moves).
 */
export function useFiveHourPace(): FiveHourPace | null {
  const history = useStatuslineFeedStore((s) => s.limitsHistory);
  const rl = useCcRateLimits();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const resetsAt = rl?.five_hour_resets_at ?? null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => fiveHourPace(history, resetsAt, Date.now()), [history, resetsAt, tick]);
}

/** The last answer from the usage API, shared by every gauge. `null` = not answered (or refused). */
export function useUsageQuota(): UsageQuotaState | null {
  const [usage, setUsage] = useState<UsageQuotaState | null>(latest);
  useEffect(() => {
    listeners.add(setUsage);
    start();
    return () => {
      listeners.delete(setUsage);
      if (listeners.size === 0 && rateLimitListeners.size === 0) stop();
    };
  }, []);
  return usage;
}

/**
 * T1775 — the newest figures Claude Code's own statusline reported, or null when no launcher-hosted
 * session has drawn one yet. Shares the poll above; subscribing here starts it like any other.
 */
export function useCcRateLimits(): RateLimitsPayload | null {
  const [rl, setRl] = useState<RateLimitsPayload | null>(latestRateLimits);
  useEffect(() => {
    rateLimitListeners.add(setRl);
    start();
    return () => {
      rateLimitListeners.delete(setRl);
      if (listeners.size === 0 && rateLimitListeners.size === 0) stop();
    };
  }, []);
  return rl;
}

/** B206: ask again now (after a sign-in to another account, whose figures differ). */
export function refreshUsageNow(): void {
  poller.pollNow();
}

/** Test seam: forget the shared state between cases. */
export function __resetUsageQuotaForTests(): void {
  listeners.clear();
  rateLimitListeners.clear();
  stop();
  latest = null;
  latestRateLimits = null;
  lastGoodAt = null;
}
