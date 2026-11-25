// Per-level COPY for Claude Code's reasoning efforts — the one place it lives.
//
// The LIST of levels is the generated manifest's (`CC_EFFORT_LEVELS`); what is written here is the
// human material a generated file cannot carry: a one-line description per level (the effort
// picker) and a single-character mark (s836 point G, the subagent tray's model column). Both are
// keyed by level, so a level the manifest grows shows up with no description and with its initial
// as the mark - visible, never silently dropped, and never a stale copy of the list itself.
//
// This file is the `cc-literals-gate` allowlist entry that used to name `EffortPicker.tsx`: the
// copy moved out of the component so both consumers read one table.

/** One line about each level — what the picker shows under its name. */
export const EFFORT_DESCRIPTION: Record<string, string> = {
  low: "Fastest and cheapest — mechanical edits, lookups, formatting",
  medium: "Balanced — ordinary implementation work",
  high: "Claude Code's own default — the daily driver",
  xhigh: "Harder reasoning — design, debugging, review",
  max: "Everything the model has — slowest and most expensive",
};

/**
 * The SHORT label per level (T1873 item 5, owner s851 10:06 asked for short forms). Single letters
 * (s836 point G) were retired: M read as medium or max. A level the manifest grows that has no
 * entry here shows under its own full name.
 */
export const EFFORT_SHORT: Record<string, string> = {
  low: "low",
  medium: "med",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

/** The short label for an effort level; the level itself when it has none. */
export function effortShort(level: string): string {
  return EFFORT_SHORT[level.trim().toLowerCase()] ?? level;
}
