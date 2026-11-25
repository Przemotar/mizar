// B297 (docs/statusline-feed/SPEC.md § 7): the 5-hour pace projection. From the limit samples
// inside the current 5-hour window, a least-squares slope (percent per hour) and the instant the
// line reaches 100 %. Shown only when it says something: samples spanning at least five minutes,
// a rising line, and the projected instant before the window's reset (after the reset the figure
// resets to zero anyway).

import { SAME_WINDOW_MS, type LimitsSample } from "@/stores/statuslineFeedStore";

export interface FiveHourPace {
  /** Percent per hour over the fitted samples. */
  pctPerHour: number;
  /** ms epoch when the line reaches 100 %; null when it never does within the window. */
  hitsAtMs: number | null;
  /** The reset instant the projection was judged against. */
  resetsAtMs: number | null;
  /** The projection reaches 100 % before the reset. */
  beforeReset: boolean;
  /** Minutes from `now` to the projected 100 %, when before the reset. */
  minutesToHit: number | null;
  /** How many samples carried the fit. */
  samples: number;
}

/** Samples must span at least this long before a slope is claimed. */
export const MIN_SPAN_MS = 5 * 60 * 1000;
/** Within this many minutes of the projected 100 %, the gauge turns red. */
export const RED_WITHIN_MIN = 30;
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

/**
 * B387 (night review of B382): an idle session keeps rewriting its statusline with the figure of its
 * last API response, so before the active session's first higher figure every one of those rewrites
 * entered the fit at a new time with the same old figure. A session's cost grows with every API call
 * it makes: a sample whose session shows the same cost as in its previous sample carries no new
 * response and is dropped (the first of them stays). An active session with a flat figure still
 * counts - its cost moved. Samples without a session or a cost are kept as before. Pure.
 */
export function oneSamplePerResponse(samples: LimitsSample[]): LimitsSample[] {
  const lastCost = new Map<string, number>();
  return samples.filter((s) => {
    if (!s.session || typeof s.cost !== "number") return true;
    const prev = lastCost.get(s.session);
    lastCost.set(s.session, s.cost);
    return prev === undefined || Math.abs(prev - s.cost) > 1e-9;
  });
}

/**
 * Pure. `samples` oldest first (the store keeps them so); `resetsAt` the current window's reset
 * (RFC 3339) or null; `now` ms.
 */
export function fiveHourPace(samples: LimitsSample[], resetsAt: string | null | undefined, now: number): FiveHourPace | null {
  const resetsAtMs = resetsAt ? Date.parse(resetsAt) : NaN;
  const hasReset = Number.isFinite(resetsAtMs);
  // The current window began when it will reset minus five hours; without a reset instant, the
  // last five hours stand in.
  const windowStart = hasReset ? resetsAtMs - FIVE_HOURS_MS : now - FIVE_HOURS_MS;
  const pts = oneSamplePerResponse(samples).filter((s) => s.five != null && s.atMs >= windowStart && s.atMs <= now + 60_000);
  if (pts.length < 2) return null;
  const span = pts[pts.length - 1].atMs - pts[0].atMs;
  if (span < MIN_SPAN_MS) return null;
  // Fit only the run since the window's last reset. B382: every open session rewrites its statusline
  // with the figure of ITS last API response (B370), so an idle session's fresh sample can carry an
  // older, lower figure. Where a sample names its window's reset, only a later reset starts a new
  // run, a reading of an earlier window is dropped, and a lower figure in the same window is that
  // stale kind and skipped (usage within a window only grows). A sample without a reset falls back
  // to "a drop is a reset".
  let run: LimitsSample[] = [];
  let runReset: number | null = null;
  let max = -Infinity;
  for (const p of pts) {
    const five = p.five as number;
    const r = p.fiveResetMs ?? null;
    if (r !== null) {
      if (hasReset && r < resetsAtMs - SAME_WINDOW_MS) continue;
      if (runReset !== null && r < runReset - SAME_WINDOW_MS) continue;
      if (runReset === null || r > runReset + SAME_WINDOW_MS) {
        if (runReset !== null) { run = []; max = -Infinity; }
        runReset = r;
      }
      if (five < max - 0.5) continue;
    } else if (five < max - 0.5) {
      run = []; max = -Infinity;
    }
    run.push(p);
    max = Math.max(max, five);
  }
  if (run.length < 2 || run[run.length - 1].atMs - run[0].atMs < MIN_SPAN_MS) return null;
  const n = run.length;
  const t0 = run[0].atMs;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const p of run) {
    const x = (p.atMs - t0) / 3_600_000;
    const y = p.five as number;
    sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  const denom = n * sxx - sx * sx;
  if (denom <= 0) return null;
  const slope = (n * sxy - sx * sy) / denom;
  const intercept = (sy - slope * sx) / n;
  if (!(slope > 0.01)) {
    return { pctPerHour: Math.max(0, slope), hitsAtMs: null, resetsAtMs: hasReset ? resetsAtMs : null, beforeReset: false, minutesToHit: null, samples: n };
  }
  const hoursToHundred = (100 - intercept) / slope;
  const hitsAtMs = t0 + hoursToHundred * 3_600_000;
  // Without a reset instant the horizon is the next five hours: the most a window can last.
  const horizon = hasReset ? resetsAtMs : now + FIVE_HOURS_MS;
  const beforeReset = hitsAtMs > now && hitsAtMs < horizon;
  return {
    pctPerHour: slope,
    hitsAtMs: hitsAtMs > now ? hitsAtMs : now,
    resetsAtMs: hasReset ? resetsAtMs : null,
    beforeReset,
    minutesToHit: beforeReset ? Math.max(0, Math.round((hitsAtMs - now) / 60_000)) : null,
    samples: n,
  };
}

/** `14:30` in the viewer's local time. */
export function clockLabel(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The tooltip sentence, or "" when there is nothing to say. */
export function paceSentence(pace: FiveHourPace | null): string {
  if (!pace || !pace.beforeReset || pace.hitsAtMs === null) return "";
  const reset = pace.resetsAtMs !== null ? `, the window resets at ${clockLabel(pace.resetsAtMs)}` : "";
  return ` At this pace (${pace.pctPerHour.toFixed(0)} %/h over ${pace.samples} readings) the 5-hour limit is reached at ${clockLabel(pace.hitsAtMs)}${reset}.`;
}

/** The tone the pace forces: red within `RED_WITHIN_MIN`, yellow when before the reset, else none. */
export function paceTone(pace: FiveHourPace | null): "red" | "yellow" | null {
  if (!pace || !pace.beforeReset || pace.minutesToHit === null) return null;
  return pace.minutesToHit <= RED_WITHIN_MIN ? "red" : "yellow";
}
