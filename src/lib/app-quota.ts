// The app bar's 5h / 7d gauges. T1749 / T1775 / s835: sources are Claude Code's own statusline
// rate_limits (teed by the shim) and the launcher's usage-API reader (`quota.rs`); earlier sources
// (a harness state file, a parse of the operator's statusline script) existed on one machine only.
// Rules: unknown is `?` (never 0 %, never a vanished field); every figure carries its provenance and
// age into the tooltip; a partial answer covers the window it has and says `?` for the other.

import { colorForPct } from "./statusline-bridge";
import { clockLabel, paceSentence, paceTone, type FiveHourPace } from "./limits-pace";
import { compactAge } from "./relative-time";
import {
  cycleDayNumber,
  cycleElapsedFraction,
  dailyTarget,
  formatResetIn,
  formatResetDay,
  paceGlyph,
  paceVerdict,
  projectedCyclePct,
  todayAllowancePct,
  type PaceVerdict,
} from "./quota-target";

/** T1749: localStorage key for the "show quota gauge" switch, shared by Settings and the app bar. */
export const QUOTA_GAUGE_FLAG = "cl-quota-gauge-v1";

/** T1749: the Anthropic OAuth usage endpoint - the source the statusline uses. */
export interface UsageQuotaState {
  available: boolean;
  reason: string | null;
  five_hour_pct: number | null;
  five_hour_resets_at: string | null;
  seven_day_pct: number | null;
  seven_day_resets_at: string | null;
  age_seconds: number | null;
  /** L12 point 7: these are the LAST reading and the newest fetch failed to refresh them; `reason` says why. */
  stale?: boolean;
  /** B381: the signed-in account when the answer was given (absent / null = not known). */
  account_id?: string | null;
}

// T1775: `cc-rate-limits` (Claude Code's own statusline figures) outranks `usage-api`, which was
// measured to disagree on this account (69 % vs 46 % in the same minute), so an endpoint figure is
// marked on screen. `cc-rate-limits-stale` = the last figures of a session that has closed: shown,
// marked `~` with their age, never as the current reading.
export type QuotaSource = "cc-rate-limits" | "cc-rate-limits-stale" | "usage-api" | "unknown";

export interface QuotaGauge {
  /** The number to render, or null when the honest answer is "we do not know". */
  pct: number | null;
  /** What the gauge prints: `"7%"` or `"?"`. Never `"0%"` standing in for unknown. */
  label: string;
  /** Colour bucket, reusing the statusline's own classes. Unknown has its own. */
  tone: "green" | "yellow" | "red" | "unknown";
  /** Meter fill 0..100. Zero when unknown — and then the meter is not rendered at all. */
  fill: number;
  source: QuotaSource;
  /** Full tooltip: what this number is, where it came from, and why it is missing when it is. */
  title: string;
}

export interface AppQuota {
  fiveHour: QuotaGauge & {
    /** `→0:52` (time REMAINING) when a source supplied one. */
    resetIn: string | null;
    /** B297: `100% at 14:30` when the pace reaches the limit before the reset; else null. */
    projection: string | null;
  };
  sevenDay: QuotaGauge & {
    /** The pace target: CC's `/57%` figure. */
    expectedPct: number | null;
    /** s837 point 11: where the week ENDS at the current pace. A prediction; shown only in `title`. */
    projectedPct: number | null;
    /** s837 point 31: the statusline's own `<used>%/<target>% ✓` - what BOTH surfaces render. */
    budget: SevenDayBudget;
    /** B434: the 7-day window's reset (RFC 3339), for the rate card's week forecast; null = unknown. */
    resetsAt: string | null;
  };
  /**
   * s837 point 11: the percent of the WEEK that can still be used in this cycle-day and stay on the
   * straight line down to the 7-day reset.
   */
  today: {
    pct: number | null;
    label: string;
    title: string;
  };
  /** B155 (A4): is the reading behind the meters old? Stale DIMS the bars; the tooltip says when it was read. */
  reading: ReadingFreshness;
}

/** B155: how fresh the figures on the meters are. */
export interface ReadingFreshness {
  stale: boolean;
  /** Seconds since the figures were read; null = just now / unknown. */
  ageSeconds: number | null;
  /** The tooltip line: when it was read, and why it may be old. Null when fresh. */
  note: string | null;
}

/** A reading older than this is stale even when no refresh has failed yet (the poller's cap is 5 min). */
export const STALE_READING_S = 6 * 60;

/**
 * B155 (A4): stale = the last refresh FAILED (previous figures shown), or the session that wrote Claude
 * Code's figures has ended, or the figures are older than STALE_READING_S. Fresh CC figures never are.
 */
export function readingFreshness(
  api: Pick<UsageQuotaState, "stale" | "age_seconds" | "reason"> | null,
  source: QuotaSource,
): ReadingFreshness {
  if (!api || source === "unknown" || source === "cc-rate-limits") return { stale: false, ageSeconds: null, note: null };
  const age = api.age_seconds ?? null;
  const old = age !== null && age > STALE_READING_S;
  const failed = Boolean(api.stale);
  if (!failed && !old) return { stale: false, ageSeconds: age, note: null };
  const when = formatAge(age);
  const reason = source === "cc-rate-limits-stale"
    ? "the session that reported them has ended"
    : failed
      ? (api.reason ?? "the last refresh failed")
      : "no refresh since";
  return {
    stale: true,
    ageSeconds: age,
    note: `Read ${when ? `${when} ago` : "a while ago"} - ${reason}. The figures may be out of date.`,
  };
}

/** Age for a tooltip, in the app's one relative-time format (B236 F26): `"45s"`, `"43m"`, `"6h"`,
 *  `"5d"` (`compactAge`). Null when the age is unknown. */
export function formatAge(seconds: number | null | undefined): string | null {
  if (seconds == null || !Number.isFinite(seconds)) return null;
  return compactAge(seconds * 1000);
}

/** T1857: the few words the stale badge can carry about WHY the refresh fails. */
export function shortFailure(reason: string | null | undefined): string | null {
  if (!reason) return null;
  // L004 finding 18: the badge said a bare "429"; the reason is kept (T1857), in words.
  const code = /answered (\d{3})/.exec(reason);
  if (code) {
    const n = Number(code[1]);
    if (n === 429) return "rate-limited";
    if (n >= 500) return "server error";
    return `HTTP ${n}`;
  }
  if (/401\/403|sign in again/i.test(reason)) return "signed out";
  if (/credentials/i.test(reason)) return "no credentials";
  if (/could not run curl|request failed|resolve host|timed out/i.test(reason)) return "network";
  if (/did not answer/i.test(reason)) return "no answer";
  return "error";
}

/**
 * s837 point 31: the 7-day figure in the SAME form as the statusline: `<used>%/<daily target>%` plus
 * `✓`/`✗` and the cycle day (not a week-end prediction, which disagreed with the terminal). The math
 * is `quota-target.ts`; this is the one place that turns it into text, so both surfaces agree.
 */
export interface SevenDayBudget {
  /** `59%/43%`, or `?` when there is no reading at all. */
  label: string;
  /** `✓` / `✗`, or `""` when the cycle day is unknown (no target to judge against). */
  glyph: string;
  /** `day 3/7`, or null when the reset instant does not say which day this is. */
  dayLabel: string | null;
  verdict: PaceVerdict | null;
  targetPct: number | null;
  dayNumber: number | null;
}

export function sevenDayBudget(
  usedPct: number | null,
  resetsAt: string | null | undefined,
  now: number,
): SevenDayBudget {
  const dayNumber = cycleDayNumber(resetsAt, now);
  const targetPct = dailyTarget(dayNumber);
  if (usedPct == null) {
    return { label: "?", glyph: "", dayLabel: null, verdict: null, targetPct, dayNumber };
  }
  const used = Math.round(usedPct);
  if (targetPct == null) {
    return { label: `${used}%`, glyph: "", dayLabel: null, verdict: null, targetPct: null, dayNumber: null };
  }
  const verdict = paceVerdict(usedPct, targetPct);
  return {
    label: `${used}%/${targetPct}%`,
    glyph: paceGlyph(verdict),
    dayLabel: `day ${dayNumber}/7`,
    verdict,
    targetPct,
    dayNumber,
  };
}

const UNKNOWN_HEAD = "No figure to show. ";

/**
 * D7: the 7-day gauge must not be GREEN next to its own red pace badge (`colorForPct` cannot see the
 * pace target). Absolute buckets still hold; being over the expected pace by the badge's own 5 pp
 * threshold merely forbids green. Same threshold as the badge, deliberately.
 */
export const PACE_WARN_PP = 5;

export function sevenDayTone(pct: number, expectedPct: number | null | undefined): "green" | "yellow" | "red" {
  const base = colorForPct(pct) as "green" | "yellow" | "red";
  if (base !== "green" || expectedPct == null) return base;
  return pct - expectedPct >= PACE_WARN_PP ? "yellow" : base;
}

/**
 * Resolve both gauges. Pure: the Rust side did the age arithmetic, and `now` is injected for the
 * time-derived 7-day target, so every state is a one-line test.
 */
export function resolveAppQuota(input: {
  /** T1749: the usage API's answer, or null before the first read resolves. */
  usage?: UsageQuotaState | null;
  /** T1775: what Claude Code told its own statusline, teed by the shim. Outranks the endpoint. */
  rateLimits?: CcRateLimits | null;
  /** B297: the 5-hour pace projection from the readings' history; null = nothing to say. */
  pace?: FiveHourPace | null;
  /** Clock, injected so the time-derived 7-day target is testable on fixed timestamps. */
  now?: number;
}): AppQuota {
  const now = input.now ?? Date.now();

  // T1775: Claude Code's own figures first; the endpoint fills the gaps and is marked.
  const api = mergeCcRateLimits(input.usage ?? null, input.rateLimits ?? null);
  const five = api?.available ? buildUsageFive(api, now, input.pace ?? null) : null;
  const seven = api?.available ? buildUsageSeven(api, now) : null;
  // The freshness of what the bars show: the 7-day window's source, else the 5-hour one's.
  const shownSource: QuotaSource = api ? (api.sevenSource !== "unknown" ? api.sevenSource : api.fiveSource) : "unknown";
  return {
    fiveHour: five ?? unknown5(UNKNOWN_HEAD + apiExcuse(api)),
    sevenDay: seven ?? unknown7(UNKNOWN_HEAD + apiExcuse(api)),
    today: seven ? buildToday(api!, seven, now) : unknownToday(UNKNOWN_HEAD + apiExcuse(api)),
    reading: readingFreshness(api, shownSource),
  };
}

/** The third fact of the row: what is left for TODAY on the straight line to the 7-day reset. */
function buildToday(api: MergedQuota, seven: AppQuota["sevenDay"], now: number): AppQuota["today"] {
  const day = cycleDayNumber(api.seven_day_resets_at, now);
  const allowance = seven.pct == null ? null : todayAllowancePct(seven.pct, day);
  if (allowance == null) {
    return unknownToday(
      UNKNOWN_HEAD + "The 7-day reset instant does not say which day of the cycle this is.",
    );
  }
  const target = dailyTarget(day);
  return {
    pct: allowance,
    label: `${allowance}%`,
    title:
      `${allowance}% of the 7-day window may still be used today and stay on the straight line ` +
      `to the reset. Formula: day ${day} of 7 → cumulative target ${target}% minus ` +
      `${Math.round(seven.pct!)}% already used.`,
  };
}

/** Why there is no figure — always the reason, never a silent `?`. */
function staleNote(api: MergedQuota | null, source?: QuotaSource): string {
  // s847 review: this is about the ENDPOINT's failed refresh; a stale CC reading is a closed session.
  if (source === "cc-rate-limits-stale") return "";
  if (!api?.stale) return "";
  return ` The last refresh FAILED, so this is the previous reading${
    api.reason ? ` (${api.reason})` : ""
  } — its age is printed next to the figure.`;
}

function apiExcuse(api: UsageQuotaState | null): string {
  if (!api) return "The usage API has not answered yet.";
  if (!api.available) {
    return api.reason
      ? `The usage API could not be read: ${api.reason}`
      : "The usage API could not be read.";
  }
  return "The usage API answered, but carried no figure for this window.";
}

/** "12s ago" / "3m ago" — the tooltip must always say how old an API figure is. */
function apiAge(seconds: number | null): string {
  const age = formatAge(seconds);
  return age ? `${age} ago` : "just now";
}

/** T1775 — one reading of Claude Code's own `rate_limits`, as the shim teed it. */
export interface CcRateLimits {
  at: string;
  /** How old the shim FILE is, in seconds (the Rust reader stamps it). */
  age_seconds?: number | null;
  /** Past 3 min of silence no pane is feeding this file - shown, but marked and aged. */
  stale?: boolean;
  five_hour_pct: number | null;
  five_hour_resets_at: string | null;
  seven_day_pct: number | null;
  seven_day_resets_at: string | null;
}

/** The two windows, each tagged with the source that actually supplied it. */
type MergedQuota = UsageQuotaState & {
  fiveSource: QuotaSource;
  sevenSource: QuotaSource;
  /** B210: the figure the source that LOST had for the window, when both had one (else null). */
  fiveOther?: number | null;
  sevenOther?: number | null;
};

/**
 * T1775 - one number on screen, one named source. Merged per WINDOW: CC may carry the 5-hour figure
 * and not the 7-day one; what it lacks falls back to the endpoint (marked). Unknown to both = unknown.
 */
export function mergeCcRateLimits(
  api: UsageQuotaState | null,
  cc: CcRateLimits | null,
): MergedQuota | null {
  const apiFive = api?.available ? api.five_hour_pct : null;
  const apiSeven = api?.available ? api.seven_day_pct : null;
  // s847 review: a CC reading outranks the endpoint only while a pane feeds it. A closed session's
  // shim file drops BELOW the endpoint and is still shown, marked, when nothing else is.
  const ccFresh = cc && !cc.stale ? cc : null;
  const ccStale = cc?.stale ? cc : null;
  const five = ccFresh?.five_hour_pct ?? apiFive ?? ccStale?.five_hour_pct ?? null;
  const seven = ccFresh?.seven_day_pct ?? apiSeven ?? ccStale?.seven_day_pct ?? null;
  if (five == null && seven == null) {
    return api ? { ...api, fiveSource: "unknown", sevenSource: "unknown" } : null;
  }
  // B210: the losing source's figure, so a tooltip can say when the two disagree
  const fiveOther = ccFresh?.five_hour_pct != null ? apiFive : null;
  const sevenOther = ccFresh?.seven_day_pct != null ? apiSeven : null;
  const fiveFromCc = ccFresh?.five_hour_pct != null;
  const sevenFromCc = ccFresh?.seven_day_pct != null;
  const fiveFromStaleCc = !fiveFromCc && apiFive == null && ccStale?.five_hour_pct != null;
  const sevenFromStaleCc = !sevenFromCc && apiSeven == null && ccStale?.seven_day_pct != null;
  const anyFromCc = fiveFromCc || sevenFromCc;
  const anyFromStaleCc = fiveFromStaleCc || sevenFromStaleCc;
  const ccResets = (from: boolean, fromStale: boolean, key: "five_hour_resets_at" | "seven_day_resets_at") =>
    from ? ccFresh?.[key] ?? null : fromStale ? ccStale?.[key] ?? null : null;
  return {
    available: true,
    reason: api?.reason ?? null,
    five_hour_pct: five,
    five_hour_resets_at:
      ccResets(fiveFromCc, fiveFromStaleCc, "five_hour_resets_at") ?? api?.five_hour_resets_at ?? null,
    seven_day_pct: seven,
    seven_day_resets_at:
      ccResets(sevenFromCc, sevenFromStaleCc, "seven_day_resets_at") ?? api?.seven_day_resets_at ?? null,
    // A FRESH CC reading is written on every statusline draw (no age); a stale one carries its file's
    // age, an endpoint figure the endpoint cache's.
    age_seconds: anyFromCc ? null : anyFromStaleCc ? cc?.age_seconds ?? null : api?.age_seconds ?? null,
    stale: anyFromCc ? false : anyFromStaleCc ? true : api?.stale ?? false,
    fiveOther,
    sevenOther,
    fiveSource: fiveFromCc
      ? "cc-rate-limits"
      : fiveFromStaleCc
        ? "cc-rate-limits-stale"
        : five != null
          ? "usage-api"
          : "unknown",
    sevenSource: sevenFromCc
      ? "cc-rate-limits"
      : sevenFromStaleCc
        ? "cc-rate-limits-stale"
        : seven != null
          ? "usage-api"
          : "unknown",
  };
}

/** The mark a figure wears when it is not this minute's reading from a live session. */
const DERIVED_MARK = "~";

function gaugeLabel(pct: number, source: QuotaSource): string {
  return `${source === "cc-rate-limits" ? "" : DERIVED_MARK}${Math.round(pct)}%`;
}

function sourceSentence(source: QuotaSource, api: UsageQuotaState): string {
  if (source === "cc-rate-limits") {
    return "Claude Code's own statusline figures for this session (the terminal prints the same number).";
  }
  if (source === "cc-rate-limits-stale") {
    return `the last statusline reading Claude Code wrote · ${apiAge(api.age_seconds)}. Marked \`${DERIVED_MARK}\`: no launcher-hosted session has reported since, and the OAuth endpoint has no figure for this window either.`;
  }
  return `the OAuth usage endpoint · ${apiAge(api.age_seconds)}. Marked \`${DERIVED_MARK}\`: Claude Code has not reported this window in a live launcher-hosted session, and the endpoint has been measured to disagree with it on this account.`;
}

/** The 5-hour gauge. Null when neither source reported a figure for that window. */
function buildUsageFive(api: MergedQuota, now: number, pace: FiveHourPace | null): AppQuota["fiveHour"] | null {
  const pct = api.five_hour_pct;
  if (pct == null) return null;
  const resetIn = formatResetIn(api.five_hour_resets_at, now);
  // B297 § 7: a projection that reaches 100 % before the reset forbids green (yellow), and turns
  // the gauge red within 30 minutes of it; a pace from Claude Code's own readings only.
  const forced = api.fiveSource === "cc-rate-limits" ? paceTone(pace) : null;
  const base = colorForPct(pct);
  const tone = forced === "red" ? "red" : forced === "yellow" && base === "green" ? "yellow" : base;
  return {
    pct,
    label: gaugeLabel(pct, api.fiveSource),
    tone,
    fill: clamp(pct),
    source: api.fiveSource,
    resetIn,
    projection: forced && pace?.hitsAtMs ? `100% at ${clockLabel(pace.hitsAtMs)}` : null,
    title:
      `${Math.round(pct)}% of the 5-hour window used — ${sourceSentence(api.fiveSource, api)}` +
      (resetIn ? ` Resets in ${resetIn}.` : "") +
      (forced ? paceSentence(pace) : "") +
      staleNote(api, api.fiveSource) +
      disagreement(pct, api.fiveOther),
  };
}

/** The 7-day gauge, its pace target computed as the statusline does (`quota-target.ts`). */
function buildUsageSeven(api: MergedQuota, now: number): AppQuota["sevenDay"] | null {
  const pct = api.seven_day_pct;
  if (pct == null) return null;
  const target = dailyTarget(cycleDayNumber(api.seven_day_resets_at, now));
  const resetDay = formatResetDay(api.seven_day_resets_at);
  const verdict = target == null ? null : paceVerdict(pct, target);
  // s837 point 11: where this pace lands by the reset; marked as a prediction.
  const projectedPct = projectedCyclePct(pct, cycleElapsedFraction(api.seven_day_resets_at, now));
  return {
    pct,
    label: gaugeLabel(pct, api.sevenSource),
    tone: sevenDayTone(pct, target),
    fill: clamp(pct),
    source: api.sevenSource,
    expectedPct: target,
    projectedPct,
    budget: sevenDayBudget(pct, api.seven_day_resets_at, now),
    resetsAt: api.seven_day_resets_at ?? null,
    title:
      `${Math.round(pct)}% of the 7-day window used — ${sourceSentence(api.sevenSource, api)}` +
      (target != null
        ? ` Today's cumulative target is ${target}% (${verdict === "ok" ? "within budget" : "over budget"}).`
        : "") +
      (projectedPct != null
        ? ` At this pace the week ends at ~${projectedPct}% (a prediction from used ÷ elapsed, not a reading).`
        : " Too early in the cycle to predict where the week ends.") +
      (resetDay ? ` Resets ${resetDay}.` : "") +
      staleNote(api, api.sevenSource) +
      disagreement(pct, api.sevenOther),
  };
}

/** B210 (owner report 2026-10-15: the 7d bar sat at 5 % while claude.ai said 15 %): when Claude
 *  Code's figure and the usage API's differ by more than 3 points, the tooltip shows both, so the
 *  next time the two disagree the bar itself says so. Which one stalled is not known yet. */
export const DISAGREE_PP = 3;
const DISAGREE_TAIL = "the two sources disagree.";

/** B434: the foot line of the card the 5h row opens (its native tooltip would draw over the card):
 *  the gauge's own sentence when it has no figure (why) or its two sources disagree, plus a stale
 *  reading's note; null when there is nothing the card does not already say. */
export function fiveHourCardFoot(five: Pick<QuotaGauge, "pct" | "title">, staleNote: string | null): string | null {
  const why = five.pct === null || five.title.includes(DISAGREE_TAIL) ? five.title : null;
  return [why, staleNote].filter(Boolean).join(" ") || null;
}

function disagreement(shown: number, other: number | null | undefined): string {
  if (other == null || Math.abs(other - shown) <= DISAGREE_PP) return "";
  return ` The usage API says ${Math.round(other)}% for this window - ${DISAGREE_TAIL}`;
}

function clamp(pct: number): number {
  return Math.min(100, Math.max(0, pct));
}

function unknown5(title: string): AppQuota["fiveHour"] {
  return { pct: null, label: "?", tone: "unknown", fill: 0, source: "unknown", resetIn: null, projection: null, title };
}

function unknown7(title: string): AppQuota["sevenDay"] {
  return {
    pct: null,
    label: "?",
    tone: "unknown",
    fill: 0,
    source: "unknown",
    expectedPct: null,
    projectedPct: null,
    budget: { label: "?", glyph: "", dayLabel: null, verdict: null, targetPct: null, dayNumber: null },
    resetsAt: null,
    title,
  };
}

function unknownToday(title: string): AppQuota["today"] {
  return { pct: null, label: "?", title };
}
