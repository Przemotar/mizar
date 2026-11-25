// Project identity colors + display order (sidebar "Launch session" card).
//
// Color resolution (first hit wins):
//   1. user override picked in Project settings (persisted locally),
//   2. the project's `color` from the repo agents.toml (preset name or #hex),
//   3. auto-palette - a stable hash of the project id over the AUTO pool.
// "black" in agents.toml historically means "no color" - it falls through to auto,
// because on the mockup every project row carries an identity dot.
//
// Order: a persisted id list. Ids missing from the list keep their natural
// (registry/insertion) order and append after the ordered ones, so a stale list
// never hides a project.

// B191 exception: project identity colours stay literal here (an identity, not a theme role).
/** Full swatch palette offered in Project settings. */
/** Every named project colour, the reserved ones included: a project whose config or saved pick
 *  names one of them keeps it (agents.toml presets resolve through this list). */
export const ALL_PROJECT_COLOURS: { name: string; hex: string }[] = [
  { name: "amber", hex: "#f5a524" },
  { name: "blue", hex: "#60a5fa" },
  { name: "green", hex: "#4ade80" },
  { name: "cyan", hex: "#22d3ee" },
  { name: "purple", hex: "#c084fc" },
  { name: "pink", hex: "#f472b6" },
  { name: "orange", hex: "#fb923c" },
  { name: "teal", hex: "#2dd4bf" },
  { name: "red", hex: "#f87171" },
  { name: "gray", hex: "#9ca3af" },
  { name: "indigo", hex: "#818cf8" },
];

/** B230 (owner 2026-10-18, the maintainer's pick C on the mockups): 14 hues in two tiers, light and deep - 28
 *  swatches, so 27 projects can each have their own. The hues skip amber's band ("needs you"); the
 *  two near-amber entries of the mockup (peach, burnt orange) became a warm grey and a slate. */
export const LIGHT_TIER: { name: string; hex: string }[] = [
  { name: "pale olive", hex: "#c8cb74" }, { name: "pale lime", hex: "#a8d489" }, { name: "mint", hex: "#86daa6" },
  { name: "aqua", hex: "#69dcc5" }, { name: "pale cyan", hex: "#5dd9e2" }, { name: "sky", hex: "#6bd3f9" },
  { name: "pale blue", hex: "#88cbff" }, { name: "periwinkle", hex: "#a8c1ff" }, { name: "lavender", hex: "#c6b7ff" },
  { name: "orchid", hex: "#e0aef5" }, { name: "pink", hex: "#f3a8dc" }, { name: "rose", hex: "#ffa6bf" },
  { name: "salmon", hex: "#ffa8a1" }, { name: "warm grey", hex: "#b9b4ad" },
];
export const DEEP_TIER: { name: string; hex: string }[] = [
  { name: "olive", hex: "#8d8d00" }, { name: "grass", hex: "#61982d" }, { name: "green", hex: "#06a05e" },
  { name: "deep teal", hex: "#00a287" }, { name: "deep cyan", hex: "#009fac" }, { name: "ocean", hex: "#0097c8" },
  { name: "deep blue", hex: "#238bdb" }, { name: "deep indigo", hex: "#647ee0" }, { name: "violet", hex: "#8b72d7" },
  { name: "deep purple", hex: "#a866c3" }, { name: "magenta", hex: "#be5ea4" }, { name: "raspberry", hex: "#cc5a80" },
  { name: "brick", hex: "#d15c58" }, { name: "slate", hex: "#6f7f98" },
];

/** The swatches Project settings offers: the light tier, then the deep one (two rows). */
export const PROJECT_PALETTE: { name: string; hex: string }[] = [...LIGHT_TIER, ...DEEP_TIER];

/** The order "every project its own colour" deals them in: the tiers interleaved and the deep one
 *  shifted by five hues, so neighbours in the list differ in both hue and depth. */
export const DEALING_ORDER: string[] = LIGHT_TIER.flatMap((c, i) => [c.hex, DEEP_TIER[(i + 5) % DEEP_TIER.length]!.hex]);

/** Auto-assign pool: no amber (reserved for "needs you"), no red (error semantics) and, since the
 *  B155 review, no near-amber orange. The pool is indexed by a hash, so orange's slot is TAKEN by
 *  indigo rather than removed: only a project that hashed to orange changes colour; every other
 *  auto colour stays where it was. A project set to orange by hand or in its config keeps it. */
const AUTO_POOL = ALL_PROJECT_COLOURS.filter((c) => c.name !== "amber" && c.name !== "red" && c.name !== "indigo").map((c) =>
  c.name === "orange" ? { name: "indigo", hex: "#818cf8" } : c,
);

/** agents.toml preset names -> palette hex (reserved names included: a project keeps its colour). */
const PRESET_HEX: Record<string, string> = Object.fromEntries(
  ALL_PROJECT_COLOURS.map((c) => [c.name, c.hex]),
);

function hashId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h;
}

/** Stable auto color for a project id (deterministic across sessions). */
export function autoColor(id: string): string {
  return AUTO_POOL[hashId(id) % AUTO_POOL.length].hex;
}

/** Resolve the identity color shown on the project dot. */
export function resolveProjectColor(
  id: string,
  tomlColor?: string,
  override?: string,
): string {
  if (override) return override;
  if (tomlColor && tomlColor !== "black") {
    if (tomlColor.startsWith("#")) return tomlColor;
    const preset = PRESET_HEX[tomlColor.toLowerCase()];
    if (preset) return preset;
  }
  return autoColor(id);
}

/** CSS color for project-name TEXT: palette hexes are tuned for dark surfaces;
 *  on the light theme they fall under WCAG (measured 1.79:1) - darken there.
 *  light-dark() resolves against the active color-scheme (set per theme variant). */
export function projectTextColorCss(hex: string): string {
  return `light-dark(color-mix(in srgb, ${hex} 55%, black), ${hex})`;
}

/** Materialize the display order: persisted ids first (only those that still
 *  exist), then the remaining ids in their natural order. */
export function orderProjects(naturalIds: string[], savedOrder: string[]): string[] {
  const existing = new Set(naturalIds);
  const head = savedOrder.filter((id) => existing.has(id));
  const inHead = new Set(head);
  return [...head, ...naturalIds.filter((id) => !inHead.has(id))];
}

/** T1863: drop a project into gap `gap` of the materialized order (0 = before the first row,
 *  length = after the last). Returns the new full order (the same list the equivalent arrow presses
 *  produce), or null when the drop leaves it where it was. */
export function dropInOrder(
  naturalIds: string[],
  savedOrder: string[],
  id: string,
  gap: number,
): string[] | null {
  const list = orderProjects(naturalIds, savedOrder);
  const from = list.indexOf(id);
  if (from < 0) return null;
  const to = Math.max(0, Math.min(list.length - 1, gap > from ? gap - 1 : gap));
  if (to === from) return null;
  list.splice(from, 1);
  list.splice(to, 0, id);
  return list;
}

/** T1863: the gap under a pointer at `y`, given each row's vertical middle (top to bottom). */
export function dropGap(rowMiddles: number[], y: number): number {
  return rowMiddles.filter((m) => m < y).length;
}

/** Move a project one step up/down in the materialized order; returns the new
 *  full order list (to persist), or null when the move is a no-op (at edge). */
export function moveInOrder(
  naturalIds: string[],
  savedOrder: string[],
  id: string,
  dir: "up" | "down",
): string[] | null {
  const list = orderProjects(naturalIds, savedOrder);
  const i = list.indexOf(id);
  if (i < 0) return null;
  const j = dir === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= list.length) return null;
  [list[i], list[j]] = [list[j], list[i]];
  return list;
}
