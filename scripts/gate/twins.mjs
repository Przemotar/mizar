// B490: the quick suite leaves out a light state run dark that is the very state a dark one runs.
/**
 * B490 (owner 2026-11-08, pick 2): in the quick suite a light Mac state runs dark (`~dark`); 84 of
 * them were then the very state a dark one already ran - same drive, width, height and options - and
 * cost 301 s. Two states are twins when their name differs only by the theme (and the area's number)
 * AND everything they run is the same, so a drive that differs only by a captured variable under the
 * same options is not taken for a twin unless its name says it is the theme pair. Pure.
 */
export function twinKey(name, opts = {}) {
  const stem = name
    .replace(/~dark$/, "")
    .replace(/^\d+-/, "")
    .replace(/(^|-)(light|dark)(?=-|$)/g, "$1")
    .replace(/--+/g, "-")
    .replace(/^-|-$/g, "");
  const rest = { ...opts };
  delete rest.theme;
  const body = JSON.stringify(rest, (_k, v) => (typeof v === "function" ? v.toString() : v));
  return `${stem}\u0000${body}`;
}

/** B490: the queue with every `~dark` state that twins a state already in it left out (reported). */
export function withoutTwins(items) {
  const real = new Set(items.filter((it) => !it.name.endsWith("~dark") && it.twin).map((it) => it.twin));
  const kept = [];
  const skipped = [];
  for (const it of items) (it.name.endsWith("~dark") && it.twin && real.has(it.twin) ? skipped : kept).push(it);
  return { kept, skipped };
}
