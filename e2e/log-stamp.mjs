// T1822 B2 row 8 (s849): the app log stamps each line in LOCAL time with its UTC offset,
// `[2026-09-23][04:09:07+02:00]`. Logs written before that carry `[2026-09-23][02:09:07]` in UTC.
// One reader for both, returning the instant (epoch ms), so a probe that filters "lines since my
// run started" compares instants and never wall-clock strings from two different zones.

const STAMP = /^\[(\d{4}-\d{2}-\d{2})\]\[(\d{2}:\d{2}:\d{2})([+-]\d{2}:\d{2})?\]/;

/** The instant a log line was written, or null when the line carries no stamp. */
export function logLineInstant(line) {
  const m = STAMP.exec(line);
  if (!m) return null;
  const ms = Date.parse(`${m[1]}T${m[2]}${m[3] ?? "Z"}`);
  return Number.isNaN(ms) ? null : ms;
}
