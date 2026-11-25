// T1882 step 2 — the self-tightening perf budget.
//
// A COUNT of work (component renders per scroll, DOM mutations per streamed answer) does not move
// with machine load the way milliseconds do, so it can hold a tight budget. When a nightly run
// comes in UNDER a ratcheting metric's `measured`, that median becomes the new `measured` and the
// budget (`max`) closes in to it plus the count margin — an improvement is kept, never given back.
// A run that went up never loosens anything: that is a red for a profile to explain.

/**
 * @param spec      the parsed `tests/perf/thresholds.json`
 * @param seen      Map<paneCount, Record<metric, number | null>> — the medians of this run
 * @param date      YYYY-MM-DD of this run
 * @returns { spec, changes } — a NEW spec object (the input is not mutated) and one line per
 *          metric that tightened
 */
export function ratchet(spec, seen, date) {
  const next = structuredClone(spec);
  const margin = spec.count_margin ?? 0.1;
  const changes = [];
  for (const [panes, values] of seen) {
    const c = next.cases?.[String(panes)];
    if (!c) continue;
    for (const [metric, limit] of Object.entries(c)) {
      if (!limit?.ratchet) continue;
      const v = values[metric];
      if (typeof v !== "number" || !(v < limit.measured)) continue;
      const max = Math.ceil(+(v * (1 + margin)).toFixed(6)); // 800 * 1.1 is 880.0000000000001
      changes.push(`${panes}p ${metric}: ${limit.measured} -> ${v} (max ${limit.max} -> ${max})`);
      c[metric] = { ...limit, measured: v, max, measured_on: date };
    }
  }
  return { spec: next, changes };
}
