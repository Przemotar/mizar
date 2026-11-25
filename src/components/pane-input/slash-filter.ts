// T1825: ranking of the slash-command popover. Moved out of PaneInput.tsx unchanged (it was the
// body of a useMemo there; PaneInput still memoises the call on the same inputs).

import type { SlashCommandItem } from "./SlashCommandPopover";

// Session 185 ROUND 2 #11 enhance: sort by kind for the category dividers in the popover.
// builtin → agent-cmd → agent-skill → user → skill → plugin-cmd → plugin-skill → other
const kindOrder: Record<string, number> = {
  builtin: 0,
  "agent-cmd": 1,
  "agent-skill": 2,
  user: 3,
  skill: 4,
  "plugin-cmd": 5,
  "plugin-skill": 6,
};

export function filterSlashCommands(allCommands: SlashCommandItem[], filter: string): SlashCommandItem[] {
  const base = filter === ""
    ? allCommands
    : allCommands.filter((c) =>
        c.name.toLowerCase().includes(filter) ||
        c.description.toLowerCase().includes(filter)
      );
  // Name-match relevance (only when filtering): exact > prefix > substring >
  // description-only. Typing "/session" surfaces /session first, not description
  // matches like /clear ("restarts session"). Empty filter keeps the kind-grouped
  // order (category dividers in the popover).
  const nameScore = (c: SlashCommandItem) => {
    const n = c.name.toLowerCase();
    // B78: a plugin's command is `<plugin>:<name>`; typing its short name ranks it as a name hit.
    const short = n.includes(":") ? n.slice(n.indexOf(":") + 1) : n;
    if (n === filter || short === filter) return 0;
    if (n.startsWith(filter) || short.startsWith(filter)) return 1;
    if (n.includes(filter)) return 2;
    return 3; // matched on description only
  };
  const byKind = (a: SlashCommandItem, b: SlashCommandItem) => (kindOrder[a.kind] ?? 99) - (kindOrder[b.kind] ?? 99);
  if (!filter) return [...base].sort((a, b) => byKind(a, b) || a.name.localeCompare(b.name));
  // Audit 2026-11-20: sorting every row by relevance first split a kind across the list, so the
  // popover drew "Built-in" twice (the best matches, a skill, then the weaker built-ins). Relevance
  // now orders the KINDS (by their best row) and the rows inside each kind: one heading per kind,
  // the best match still first.
  const best = new Map<string, number>();
  for (const c of base) best.set(c.kind, Math.min(best.get(c.kind) ?? 9, nameScore(c)));
  return [...base].sort(
    (a, b) =>
      best.get(a.kind)! - best.get(b.kind)! ||
      byKind(a, b) ||
      nameScore(a) - nameScore(b) ||
      a.name.localeCompare(b.name),
  );
}
