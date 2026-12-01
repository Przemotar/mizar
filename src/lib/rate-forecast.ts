// B434 (the maintainer's pick: variant A of docs/redesign/b453, with B453): the one forecast sentence at the foot
// of the rate's card. On a plan without a 5-hour limit, the week's: the money left (what the 7-day
// gauge has not used of his weekly figure) over the current rate, in hours of work, against the
// working hours left to the reset. With no weekly figure in Settings it falls back to the 7-day
// gauge's own "the week ends at ~X%". On 5-hour plans, the 5-hour pace projection (`limits-pace.ts`,
// which only coloured the gauge and filled its tooltip until now), made visible. Pure.

import { paceTone, type FiveHourPace } from "@/lib/limits-pace";
import { clockOf } from "@/lib/session-changes";
import { formatResetDay } from "@/lib/quota-target";
import type { SpendReference } from "@/lib/spend-reference";

export interface Forecast {
  text: string;
  /** "" = the card's quiet text; amber / red only where the limit comes before the reset. */
  tone: "" | "amber" | "red";
}

const DAY_MS = 24 * 3600 * 1000;

/** Pure: hours of work left at `ratePerH` before the 7-day limit, and the working hours left to the
 *  reset (the reset's distance in days x the reference's working hours per calendar day). */
export function weekHours(input: { sevenPct: number; resetsAtMs: number; ratePerH: number; ref: SpendReference; nowMs: number }): {
  hoursLeft: number;
  workHoursToReset: number;
} {
  const { sevenPct, resetsAtMs, ratePerH, ref, nowMs } = input;
  const usdLeft = (ref.weeklyUsd * Math.max(0, 100 - sevenPct)) / 100;
  const hoursLeft = ratePerH > 0 ? usdLeft / ratePerH : Number.POSITIVE_INFINITY;
  const daysToReset = Math.max(0, resetsAtMs - nowMs) / DAY_MS;
  return { hoursLeft, workHoursToReset: (daysToReset * ref.days * ref.hoursPerDay) / 7 };
}

/** Pure: the week's sentence on a plan without a 5-hour limit; null when there is nothing to say. */
export function weekForecast(input: {
  sevenPct: number | null;
  resetsAt: string | null;
  projectedPct: number | null;
  ratePerH: number | null;
  ref: SpendReference | null;
  nowMs: number;
}): Forecast | null {
  const { sevenPct, resetsAt, projectedPct, ratePerH, ref, nowMs } = input;
  const resetsAtMs = resetsAt ? Date.parse(resetsAt) : NaN;
  // a reset already behind us: the figures are last week's, nothing to forecast
  if (Number.isFinite(resetsAtMs) && resetsAtMs <= nowMs) return null;
  if (ref && sevenPct !== null && ratePerH !== null && Number.isFinite(resetsAtMs)) {
    if (sevenPct >= 100) return { text: "The 7-day limit is reached.", tone: "red" };
    const { hoursLeft, workHoursToReset } = weekHours({ sevenPct, resetsAtMs, ratePerH, ref, nowMs });
    if (hoursLeft >= workHoursToReset) {
      const day = formatResetDay(resetsAt);
      return { text: `At this pace the week lasts to the reset${day ? ` (${day})` : ""}.`, tone: "" };
    }
    const h = Math.max(1, Math.round(hoursLeft));
    const days = Math.max(1, Math.round(hoursLeft / ref.hoursPerDay));
    return {
      text: `At this pace the 7d limit comes after ~${h} h of work (~${days} working day${days === 1 ? "" : "s"}).`,
      tone: hoursLeft < ref.hoursPerDay ? "red" : "amber",
    };
  }
  if (projectedPct !== null) return { text: `At this pace the week ends at ~${projectedPct}%.`, tone: "" };
  return null;
}

/** Pure: the 5-hour sentence on a plan with that limit; null while the pace has no fit or once the
 *  window it was fitted on has reset. */
export function fiveHourForecast(pace: FiveHourPace | null, nowMs: number): Forecast | null {
  if (!pace || (pace.resetsAtMs !== null && pace.resetsAtMs <= nowMs)) return null;
  const reset = pace.resetsAtMs !== null ? clockOf(pace.resetsAtMs) : null;
  if (pace.beforeReset && pace.hitsAtMs !== null) {
    return {
      text: `At this pace the 5-hour limit hits at ${clockOf(pace.hitsAtMs)}${reset ? ` (resets ${reset})` : ""}.`,
      tone: paceTone(pace) === "red" ? "red" : "amber",
    };
  }
  return reset ? { text: `At this pace the 5-hour window lasts to its reset (${reset}).`, tone: "" } : null;
}
