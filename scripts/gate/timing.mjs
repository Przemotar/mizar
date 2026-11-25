// B221 (owner 2026-10-18: "do the builds and fixes not take too long? can it be sped up?"): the full
// gate is half of the release suite, so every run ends with its slowest states - the ones whose
// drives (fixed waits, long settles) are worth making faster.

/** The `n` slowest states of a run, slowest first, with their share of the summed state time. */
export function slowest(entries, n = 20) {
  const timed = entries.filter((e) => typeof e.ms === "number");
  const sum = timed.reduce((a, e) => a + e.ms, 0) || 1;
  return [...timed].sort((a, b) => b.ms - a.ms).slice(0, n).map((e) => ({ name: e.name, ms: e.ms, share: e.ms / sum }));
}

export function slowestTable(entries, n = 20) {
  const rows = slowest(entries, n);
  if (!rows.length) return "";
  const sum = entries.reduce((a, e) => a + (e.ms ?? 0), 0);
  return [`render-audit: the ${rows.length} slowest states (of ${entries.length}, ${(sum / 1000).toFixed(0)} s summed over all jobs):`,
    ...rows.map((r) => `  ${(r.ms / 1000).toFixed(1).padStart(6)} s  ${(r.share * 100).toFixed(1).padStart(4)} %  ${r.name}`)].join("\n");
}
