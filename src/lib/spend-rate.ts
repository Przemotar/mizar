// B398 Stage 1 (docs/redesign/b398/SPEC.md): the spend rate, as numbers. Pure; the store
// (`stores/spendRateStore.ts`) holds the state and feeds it.
//
// The source is Claude Code's own `cost.total_cost_usd` from each session's statusline reading
// (B297): a cumulative list-price figure CC computes per API call from that call's tokens and model
// (the same price table the capabilities manifest is extracted from), and it counts the session's
// subagents too, which no per-transcript token sum the frontend holds does. Spend is the step
// between two readings of one session, spread over the minutes between them.
//
// `usdOfUsage` prices raw token usage the same way, for a session that carries no statusline shim
// (attach, background): tokens x the model's tier from the manifest (`priceFor`).

import { catalogPrice } from "@/generated/cc-capabilities";
import { priceFor } from "./statusline-bridge";

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A step between two readings is spread over the whole gap, up to this long before the later one.
 *  The parent's statusline may not redraw for 40 minutes while a subagent works (no
 *  `refreshInterval`), and squeezing that gap's spend into 15 minutes read as a false spike. */
export const SPREAD_CAP_MS = 60 * MINUTE_MS;
/** A step over a gap longer than this feeds the rate and the sparkline but never the alert: when
 *  inside the gap the money went is not known. */
export const LONG_STEP_MS = 15 * MINUTE_MS;
/** A lower total is a reset only near zero or below this share of the mark; a small drop is a
 *  reading that raced another shim of the same session (`at` is stamped after stdin is read). */
export const RESET_NEAR_ZERO_USD = 0.05;
export const RESET_FRACTION = 0.5;
/** The minute buckets kept: the 60-minute sparkline plus room. */
export const MINUTES_KEPT_MS = 75 * MINUTE_MS;
/** The rate the row prints. */
export const RATE_WINDOW_MS = 15 * MINUTE_MS;
/** The sparkline: 60 minutes, one point per 2 minutes. */
export const SPARK_SPAN_MS = 60 * MINUTE_MS;
export const SPARK_STEP_MS = 2 * MINUTE_MS;
/** The hourly history kept locally. */
export const HOURS_KEPT_MS = 14 * DAY_MS;
/** Days with spend at this hour of day before their median replaces the last-24 h median. */
export const MIN_DAYS_FOR_HOUR = 3;
/** A usual pace below this is not a pace (one quiet hour); the multiple divides by at least this. */
export const MIN_USUAL_USD_PER_H = 0.5;
/** Colours: amber from 2x, red from 3x. */
export const AMBER_MULTIPLE = 2;
export const RED_MULTIPLE = 3;
/** Alert: held at or above 3x for 5 minutes, once per episode; the episode ends below 2x. */
const ALERT_MULTIPLE = RED_MULTIPLE;
export const ALERT_HOLD_MS = 5 * MINUTE_MS;
const ALERT_REARM_MULTIPLE = AMBER_MULTIPLE;

/** The last cumulative cost seen for one session. */
export interface CostMark {
  atMs: number;
  usd: number;
}

export interface CostStep {
  /** The mark to keep for the next reading. */
  mark: CostMark;
  /** Spend between the two readings (0 for a first sight, a reset or an old reading). */
  usd: number;
  /** Where the spend starts (the previous reading, at most `SPREAD_CAP_MS` back). */
  fromMs: number;
  /** The gap between the readings was longer than `LONG_STEP_MS`: not alert-eligible. */
  long: boolean;
}

/**
 * The spend between a session's previous cumulative cost and a new one. A first sight is a baseline
 * (a resumed session carries its old total; at Mizar's start every file carries one): no spend.
 * A reading not newer than the mark is a late or repeated one: ignored. A slightly lower figure is
 * a stale reading that raced a newer one: ignored, the mark kept (taking it as a reset made the next
 * reading count the difference twice). A figure near zero or under half the mark is a reset: a new
 * baseline, no spend (what the reset session spent before its first reading is lost, never
 * invented).
 */
export function costStep(prev: CostMark | undefined, next: CostMark): CostStep {
  if (!prev) return { mark: next, usd: 0, fromMs: next.atMs, long: false };
  if (next.atMs <= prev.atMs) return { mark: prev, usd: 0, fromMs: prev.atMs, long: false };
  if (next.usd < prev.usd) {
    const reset = next.usd <= RESET_NEAR_ZERO_USD || next.usd < prev.usd * RESET_FRACTION;
    return { mark: reset ? next : prev, usd: 0, fromMs: next.atMs, long: false };
  }
  return {
    mark: next,
    usd: next.usd - prev.usd,
    fromMs: Math.max(prev.atMs, next.atMs - SPREAD_CAP_MS),
    long: next.atMs - prev.atMs > LONG_STEP_MS,
  };
}

export function minuteOf(ms: number): number {
  return ms - (((ms % MINUTE_MS) + MINUTE_MS) % MINUTE_MS);
}

export function hourOf(ms: number): number {
  return ms - (((ms % HOUR_MS) + HOUR_MS) % HOUR_MS);
}

/** `usd` spread over [fromMs, toMs] by each minute's share of the span; an empty span lands whole in
 *  the minute of `toMs`. Oldest minute first; minutes with no share are left out. */
export function spreadOverMinutes(usd: number, fromMs: number, toMs: number): Array<{ minuteMs: number; usd: number }> {
  if (!(usd > 0)) return [];
  if (toMs <= fromMs) return [{ minuteMs: minuteOf(toMs), usd }];
  const span = toMs - fromMs;
  const out: Array<{ minuteMs: number; usd: number }> = [];
  for (let m = minuteOf(fromMs); m < toMs; m += MINUTE_MS) {
    const overlap = Math.min(toMs, m + MINUTE_MS) - Math.max(fromMs, m);
    if (overlap > 0) out.push({ minuteMs: m, usd: (usd * overlap) / span });
  }
  return out;
}

/** Spend per minute (ms epoch of the minute's start) per session uuid. */
export type MinuteBuckets = Record<number, Record<string, number>>;

/** Pure: the buckets after one session's spend lands, trimmed to `MINUTES_KEPT_MS` before `nowMs`. */
export function addToMinutes(
  buckets: MinuteBuckets,
  sessionUuid: string,
  parts: ReadonlyArray<{ minuteMs: number; usd: number }>,
  nowMs: number,
): MinuteBuckets {
  const floor = minuteOf(nowMs) - MINUTES_KEPT_MS;
  const next: MinuteBuckets = {};
  for (const [k, v] of Object.entries(buckets)) {
    if (Number(k) > floor) next[Number(k)] = v;
  }
  for (const p of parts) {
    if (p.minuteMs <= floor) continue;
    const row = { ...(next[p.minuteMs] ?? {}) };
    row[sessionUuid] = (row[sessionUuid] ?? 0) + p.usd;
    next[p.minuteMs] = row;
  }
  return next;
}

/** Spend per session over the minutes inside (nowMs - windowMs, nowMs], the current minute included. */
export function spendBySession(buckets: MinuteBuckets, nowMs: number, windowMs: number): Record<string, number> {
  const from = nowMs - windowMs;
  const now = minuteOf(nowMs);
  const out: Record<string, number> = {};
  for (const [k, row] of Object.entries(buckets)) {
    const m = Number(k);
    if (m <= from || m > now) continue;
    for (const [uuid, usd] of Object.entries(row)) out[uuid] = (out[uuid] ?? 0) + usd;
  }
  return out;
}

/** USD per hour over the last `windowMs` (15 minutes by default). */
export function ratePerHour(buckets: MinuteBuckets, nowMs: number, windowMs: number = RATE_WINDOW_MS): number {
  const total = Object.values(spendBySession(buckets, nowMs, windowMs)).reduce((a, b) => a + b, 0);
  return (total * HOUR_MS) / windowMs;
}

/** The sparkline: one USD-per-hour figure per `stepMs` over the last `spanMs`, oldest first; the last
 *  point is the step that holds the current minute. */
export function sparkline(
  buckets: MinuteBuckets,
  nowMs: number,
  spanMs: number = SPARK_SPAN_MS,
  stepMs: number = SPARK_STEP_MS,
): number[] {
  const n = Math.max(1, Math.round(spanMs / stepMs));
  const end = minuteOf(nowMs) + MINUTE_MS;
  const start = end - n * stepMs;
  const sums = new Array<number>(n).fill(0);
  for (const [k, row] of Object.entries(buckets)) {
    const m = Number(k);
    if (m < start || m >= end) continue;
    const i = Math.floor((m - start) / stepMs);
    for (const usd of Object.values(row)) sums[i]! += usd;
  }
  return sums.map((s) => (s * HOUR_MS) / stepMs);
}

export interface SessionShare {
  sessionUuid: string;
  usd: number;
  /** 0..1 of the window's spend. */
  share: number;
}

/** The sessions that spent in the window, biggest first, at most `limit`. */
export function topSessions(
  buckets: MinuteBuckets,
  nowMs: number,
  windowMs: number = RATE_WINDOW_MS,
  limit = 3,
): SessionShare[] {
  const by = spendBySession(buckets, nowMs, windowMs);
  const total = Object.values(by).reduce((a, b) => a + b, 0);
  if (!(total > 0)) return [];
  return Object.entries(by)
    .filter(([, usd]) => usd > 0)
    .map(([sessionUuid, usd]) => ({ sessionUuid, usd, share: usd / total }))
    .sort((a, b) => b.usd - a.usd || a.sessionUuid.localeCompare(b.sessionUuid))
    .slice(0, limit);
}

/** One hour of spend (the hour's start, ms epoch), and in how many of its minutes money went. */
export interface HourEntry {
  hourMs: number;
  usd: number;
  /** Minutes of the hour that had spend (0-60): the usual pace is per ACTIVE hour, like the rate. */
  activeMinutes: number;
}

/**
 * B452: the hourly history with the given minute buckets taken back out (their spend and one active
 * minute each), when the rate changes its source and re-lands the same window from the new one.
 */
export function removeFromHours(history: readonly HourEntry[], buckets: MinuteBuckets): HourEntry[] {
  const out = history.map((h) => ({ ...h }));
  for (const [k, row] of Object.entries(buckets)) {
    const minuteMs = Number(k);
    const h = out.find((e) => minuteMs >= e.hourMs && minuteMs < e.hourMs + HOUR_MS);
    if (!h) continue;
    const usd = Object.values(row).reduce((a, b) => a + b, 0);
    h.usd = Math.max(0, h.usd - usd);
    h.activeMinutes = Math.max(0, h.activeMinutes - 1);
  }
  return out.filter((h) => h.usd > 0 || h.activeMinutes > 0);
}

/**
 * Pure: the hourly history after minute parts land, oldest first, trimmed to `HOURS_KEPT_MS`.
 * `newActiveMinutes` are the minutes (starts, ms epoch) that had no spend before these parts; each
 * adds one active minute to its hour.
 */
export function addToHours(
  history: readonly HourEntry[],
  parts: ReadonlyArray<{ minuteMs: number; usd: number }>,
  nowMs: number,
  newActiveMinutes: readonly number[] = [],
): HourEntry[] {
  const floor = hourOf(nowMs) - HOURS_KEPT_MS;
  const by = new Map<number, { usd: number; activeMinutes: number }>();
  const row = (h: number) => {
    let r = by.get(h);
    if (!r) by.set(h, (r = { usd: 0, activeMinutes: 0 }));
    return r;
  };
  for (const h of history) {
    if (h.hourMs <= floor) continue;
    const r = row(h.hourMs);
    r.usd += h.usd;
    r.activeMinutes += h.activeMinutes;
  }
  for (const p of parts) {
    const h = hourOf(p.minuteMs);
    if (h > floor) row(h).usd += p.usd;
  }
  for (const m of newActiveMinutes) {
    const h = hourOf(m);
    if (h > floor) row(h).activeMinutes += 1;
  }
  return [...by.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([hourMs, r]) => ({ hourMs, usd: r.usd, activeMinutes: Math.min(60, r.activeMinutes) }));
}

/** Pure: a stored history as read back - malformed rows dropped, trimmed, oldest first. */
export function sanitizeHours(raw: unknown, nowMs: number): HourEntry[] {
  if (!Array.isArray(raw)) return [];
  const rows: HourEntry[] = [];
  for (const r of raw) {
    const o = r as Partial<HourEntry> | null;
    if (!o || typeof o.hourMs !== "number" || typeof o.usd !== "number" || typeof o.activeMinutes !== "number") continue;
    if (!Number.isFinite(o.hourMs) || !Number.isFinite(o.usd) || o.usd < 0) continue;
    if (!Number.isFinite(o.activeMinutes) || o.activeMinutes < 0) continue;
    rows.push({ hourMs: hourOf(o.hourMs), usd: o.usd, activeMinutes: Math.round(o.activeMinutes) });
  }
  return addToHours(rows, [], nowMs);
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** An hour with fewer active minutes than this says too little about a pace to count. */
export const MIN_ACTIVE_MINUTES = 5;

export interface UsualPace {
  /** USD per ACTIVE hour, or null while no finished hour with enough activity exists. */
  usdPerHour: number | null;
  /** "hour-of-day": the median of this hour of day over the recent days; "last-24h": too few such
   *  days yet, the median of the finished hours of the last 24 h; "none": nothing to go on. */
  basis: "hour-of-day" | "last-24h" | "none";
  /** How many hours the median is of. */
  n: number;
}

/** Local hour of day (0-23); injected in tests. */
export function localHourOfDay(ms: number): number {
  return new Date(ms).getHours();
}

/** One hour's active rate: its dollars over the time money was going out. */
function activeRate(h: HourEntry): number {
  return (h.usd * 60) / h.activeMinutes;
}

/**
 * The usual pace at `nowMs`: the median ACTIVE rate (USD per hour of minutes with spend) of this hour
 * of day over the kept days, once at least `MIN_DAYS_FOR_HOUR` such hours exist; until then the
 * median of the last 24 h. Per active hour, because the rate it is compared with is a 15-minute
 * rate of work: a whole-hour total with its idle minutes made ordinary work read 3x. Only finished
 * hours with `MIN_ACTIVE_MINUTES` count: an hour Mizar was closed or he was away is not a pace.
 * The hour of day is the CURRENT BUCKET's label, the same function every stored bucket is labelled
 * with (now's own hour differs from its bucket's in a half-hour time zone).
 */
export function usualPace(
  history: readonly HourEntry[],
  nowMs: number,
  hourOfDay: (ms: number) => number = localHourOfDay,
): UsualPace {
  const current = hourOf(nowMs);
  const done = history.filter((h) => h.hourMs < current && h.usd > 0 && h.activeMinutes >= MIN_ACTIVE_MINUTES);
  const want = hourOfDay(current);
  const same = done.filter((h) => hourOfDay(h.hourMs) === want).map(activeRate);
  if (same.length >= MIN_DAYS_FOR_HOUR) return { usdPerHour: median(same), basis: "hour-of-day", n: same.length };
  const recent = done.filter((h) => h.hourMs >= current - DAY_MS).map(activeRate);
  const m = median(recent);
  return m === null ? { usdPerHour: null, basis: "none", n: 0 } : { usdPerHour: m, basis: "last-24h", n: recent.length };
}

/** The rate as a multiple of the usual pace (the pace floored at `MIN_USUAL_USD_PER_H`); null without
 *  a usual pace. */
export function paceMultiple(ratePerH: number, usualPerH: number | null): number | null {
  if (usualPerH === null || !Number.isFinite(usualPerH)) return null;
  return ratePerH / Math.max(usualPerH, MIN_USUAL_USD_PER_H);
}

/** The row's tone: muted in normal work, amber from 2x, red from 3x. */
export function rateTone(multiple: number | null): "muted" | "amber" | "red" {
  if (multiple === null) return "muted";
  if (multiple >= RED_MULTIPLE) return "red";
  if (multiple >= AMBER_MULTIPLE) return "amber";
  return "muted";
}

export interface AlertState {
  /** When the multiple last rose to `ALERT_MULTIPLE` or above without dropping since; null = below. */
  aboveSinceMs: number | null;
  /** This episode's alert has fired; cleared once the multiple drops below `ALERT_REARM_MULTIPLE`. */
  fired: boolean;
}

export const ALERT_IDLE: AlertState = { aboveSinceMs: null, fired: false };

/**
 * One evaluation of the alert. Fires once when the multiple has held at or above 3x for 5 minutes;
 * the episode lasts until it drops below 2x, so a rate wavering around 3x fires once, not each time
 * it crosses. No multiple (no usual pace yet) holds nothing and ends nothing.
 */
export function alertStep(state: AlertState, multiple: number | null, nowMs: number): { state: AlertState; fire: boolean } {
  if (multiple === null) return { state: { ...state, aboveSinceMs: null }, fire: false };
  if (multiple >= ALERT_MULTIPLE) {
    const since = state.aboveSinceMs ?? nowMs;
    const fire = !state.fired && nowMs - since >= ALERT_HOLD_MS;
    return { state: { aboveSinceMs: since, fired: state.fired || fire }, fire };
  }
  return { state: { aboveSinceMs: null, fired: multiple < ALERT_REARM_MULTIPLE ? false : state.fired }, fire: false };
}

/** Token usage as CC's `usage` block carries it. */
export interface TokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  /** All cache writes; priced at the 5-minute rate unless the split below says otherwise. */
  cache_creation_tokens?: number;
  cache_creation_1h?: number;
}

/** Cache writes cost 1.25x the input rate (5-minute TTL) or 2x (1 hour); reads 0.1x unless the tier
 *  names its own. */
const CACHE_WRITE_5M = 1.25;
const CACHE_WRITE_1H = 2;
const CACHE_READ = 0.1;

/** USD of one API call's usage at the model's list price (the long-prompt rate above its line). */
export function usdOfUsage(usage: TokenUsage, modelId: string): number {
  const prompt = (usage.input_tokens ?? 0) + (usage.cache_read_tokens ?? 0) + (usage.cache_creation_tokens ?? 0);
  const base = priceFor(modelId);
  const long = base.longPrompt && prompt > base.longPrompt.aboveTokens ? base.longPrompt : null;
  const p = long ?? base;
  // The tier's own read rate only when the price came from the catalog (an override names none).
  const tier = base.source === "catalog" ? catalogPrice(modelId) : null;
  const tierRead = long ? tier?.longPrompt?.cacheRead : tier?.cacheRead;
  const readRate = typeof tierRead === "number" ? tierRead : p.input * CACHE_READ;
  const writes = usage.cache_creation_tokens ?? 0;
  const writes1h = Math.min(writes, usage.cache_creation_1h ?? 0);
  const perTok =
    (usage.input_tokens ?? 0) * p.input +
    (writes - writes1h) * p.input * CACHE_WRITE_5M +
    writes1h * p.input * CACHE_WRITE_1H +
    (usage.cache_read_tokens ?? 0) * readRate +
    (usage.output_tokens ?? 0) * p.output;
  return perTok / 1_000_000;
}
