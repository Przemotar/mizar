// B236 (F26): ONE relative-time format. The app wrote it four ways ("7m" in Recent, "19 min" in the
// repo history, "pushed 2 h ago" in Add project, "4 min ago" on an artifact). Every such place now
// reads it from here: compact units (`45s`, `19m`, `2h`, `3d`), and `ago` only where the sentence
// needs it. Each caller still picks where a date takes over (Recent after a week, a commit after a month).

/** `45s`, `19m`, `2h`, `3d` - how long ago, from an elapsed time in ms (negative = 0). */
export function compactAge(elapsedMs: number): string {
  const s = Math.max(0, Math.floor(elapsedMs / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/** `just now` under 10 s, else `19m ago` - the same format where a sentence needs the "ago". */
export function compactAgo(elapsedMs: number): string {
  return elapsedMs < 10_000 ? "just now" : `${compactAge(elapsedMs)} ago`;
}
