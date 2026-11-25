// T1749 (s832) — the 7-day pace target, ported from the statusline's own formula.
//
// WHY A PORT AND NOT A LINK. The launcher must work in a clone that has no `statusline.py`; and the
// figure it draws must be the SAME figure he reads in his terminal every message, or the two
// instruments disagree and he has to decide which one lies. So this is the formula transcribed,
// with the source named (`tools/statusline/statusline.py`, lines ~368-400) and the arithmetic
// pinned by tests on fixed timestamps.
//
//   hours_to_reset  = (seven_day.resets_at - now) / 3600
//   hours_since     = 168 - hours_to_reset            (7 days = 168 h)
//   day_num         = min(int(hours_since // 24) + 1, 7)
//   daily_target    = round(day_num * 100 / 7)
//   verdict         = used <= target ? "ok" : "over"
//
// Everything takes `now` as a parameter: a clock read inside a formula is a formula that cannot be
// tested.

/** A 7-day cycle is 168 hours. Named because the arithmetic below is unreadable without it. */
export const CYCLE_HOURS = 168;

/** Which day of the 7-day cycle we are in, 1..7. Null when the reset instant is unusable. */
export function cycleDayNumber(resetsAt: string | null | undefined, now: number): number | null {
  if (!resetsAt) return null;
  const reset = Date.parse(resetsAt);
  if (Number.isNaN(reset)) return null;
  const hoursToReset = (reset - now) / 3_600_000;
  // A reset in the past (or more than a cycle away) means the payload is not describing the cycle
  // we are in; no day number can be derived from it.
  if (hoursToReset <= 0 || hoursToReset > CYCLE_HOURS) return null;
  const hoursSince = CYCLE_HOURS - hoursToReset;
  if (hoursSince <= 0) return null;
  return Math.min(Math.floor(hoursSince / 24) + 1, 7);
}

/** The cumulative budget for that day, in percent: day 1 -> 14, day 4 -> 57, day 7 -> 100. */
export function dailyTarget(dayNumber: number | null): number | null {
  if (dayNumber === null) return null;
  return Math.round((dayNumber * 100) / 7);
}

/** `→H:MM` until the window resets, the statusline's `fmt_duration`. Null when already past. */
export function formatResetIn(resetsAt: string | null | undefined, now: number): string | null {
  if (!resetsAt) return null;
  const reset = Date.parse(resetsAt);
  if (Number.isNaN(reset)) return null;
  const seconds = (reset - now) / 1000;
  if (seconds <= 0) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}:${String(m).padStart(2, "0")}`;
}

/** The weekday + hour the 7-day window resets, for the tooltip (e.g. "Sat 21:00"). */
export function formatResetDay(resetsAt: string | null | undefined): string | null {
  if (!resetsAt) return null;
  const reset = new Date(resetsAt);
  if (Number.isNaN(reset.getTime())) return null;
  const day = reset.toLocaleDateString("en-US", { weekday: "short" });
  const time = reset.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${day} ${time}`;
}

/**
 * How much of the 7-day cycle has already elapsed, 0..1. Null when the reset instant is unusable.
 * s837 point 11: the projection below divides by it, so it is its own named step.
 */
export function cycleElapsedFraction(resetsAt: string | null | undefined, now: number): number | null {
  if (!resetsAt) return null;
  const reset = Date.parse(resetsAt);
  if (Number.isNaN(reset)) return null;
  const hoursToReset = (reset - now) / 3_600_000;
  if (hoursToReset <= 0 || hoursToReset > CYCLE_HOURS) return null;
  return (CYCLE_HOURS - hoursToReset) / CYCLE_HOURS;
}

/**
 * Where the week ENDS at the current pace: used ÷ elapsed fraction. A PREDICTION, never presented
 * as a reading — and null in the first hours of a cycle, where dividing by a sliver of elapsed time
 * turns one busy morning into "600%" (s837 point 11: unknown is `?`, never an invented percent).
 */
export const MIN_ELAPSED_FOR_PROJECTION = 0.05; // ~8.4 h into the 168 h cycle

export function projectedCyclePct(usedPct: number, elapsed: number | null): number | null {
  if (elapsed == null || elapsed < MIN_ELAPSED_FOR_PROJECTION) return null;
  return Math.round(usedPct / elapsed);
}

/**
 * How much of the week may still be spent TODAY and stay on the straight line to the reset:
 * the day's cumulative target minus what is already used. Zero when already past that target —
 * "nothing left today", which is a fact, not an unknown.
 */
export function todayAllowancePct(usedPct: number, dayNumber: number | null): number | null {
  const target = dailyTarget(dayNumber);
  if (target == null) return null;
  return Math.max(0, Math.round(target - usedPct));
}

export type PaceVerdict = "ok" | "over";

/** `✓` when used is within the day's cumulative budget, `✗` when past it. */
export function paceVerdict(usedPct: number, targetPct: number): PaceVerdict {
  return usedPct <= targetPct ? "ok" : "over";
}

/** The glyph the statusline prints for each verdict — same two characters, so the lines match. */
export function paceGlyph(verdict: PaceVerdict): string {
  return verdict === "ok" ? "✓" : "✗";
}
