// T1842 (owner s849 14:19): "why so many models to choose from? Shouldn't it be opus, fable, sonnet
// and haiku in their highest versions?" Both model pickers list the NEWEST model of each family,
// named with its version from the installed Claude Code's catalog (T1810), and keep the rest behind
// "All models…".
//
// Generic by construction: the families are whatever the catalog's rows say (`family`), the newest
// one is where the family's alias points when there is an alias, else the highest version number
// among its rows. The only hand-written knowledge is the SORT ORDER of the families he named; a
// family the catalog gains later appears after them, alphabetically.

import { describingRow, modelCatalog, type ModelCapability, type ModelCatalog } from "@/generated/cc-capabilities";

export const FAMILY_ORDER: readonly string[] = ["opus", "fable", "sonnet", "haiku"];

export interface FamilyModel {
  family: string;
  /** What a pick stores: the family alias when there is one (it follows the next release), else
   *  the newest row's id without `claude-`. */
  value: string;
  /** The concrete newest row. */
  row: ModelCapability;
  /** "Opus 5.5" — the catalog's own display name. */
  label: string;
}

function familyOf(row: ModelCapability): string {
  if (row.family) return row.family;
  const m = /^claude-(?:\d+-)*([a-z]+)/.exec(row.id);
  return m?.[1] ?? row.id;
}

/** The version numbers in an id, in order: `claude-opus-5-5` -> [5, 5]; a date suffix is ignored. */
function versionOf(id: string): number[] {
  return id
    .replace(/-\d{8}$/, "")
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map(Number);
}

function newer(a: ModelCapability, b: ModelCapability): boolean {
  const va = versionOf(a.id);
  const vb = versionOf(b.id);
  for (let i = 0; i < Math.max(va.length, vb.length); i++) {
    const x = va[i] ?? 0;
    const y = vb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

function familyRank(f: string): number {
  const i = FAMILY_ORDER.indexOf(f);
  return i >= 0 ? i : FAMILY_ORDER.length;
}

/** The newest model of every family in the catalog, in the owner's order, unknown families last. */
export function latestPerFamily(catalog: ModelCatalog = modelCatalog()): FamilyModel[] {
  const byFamily = new Map<string, ModelCapability>();
  for (const row of catalog.models) {
    const f = familyOf(row);
    const cur = byFamily.get(f);
    if (!cur || newer(row, cur)) byFamily.set(f, row);
  }
  const out: FamilyModel[] = [];
  for (const [family, newest] of byFamily) {
    const alias = catalog.aliases.find((a) => a.alias === family);
    const aliased = alias ? catalog.models.find((m) => m.id === alias.target) : undefined;
    const row = aliased ?? newest;
    out.push({
      family,
      value: alias ? alias.alias : row.id.replace(/^claude-/, ""),
      row,
      label: row.display ?? row.id.replace(/^claude-/, ""),
    });
  }
  return out.sort((a, b) => familyRank(a.family) - familyRank(b.family) || a.family.localeCompare(b.family));
}

/** Every other catalog row (older versions), newest first within each family, same family order. */
export function olderModels(catalog: ModelCatalog = modelCatalog()): ModelCapability[] {
  const latest = new Set(latestPerFamily(catalog).map((f) => f.row.id));
  return catalog.models
    .filter((m) => !latest.has(m.id))
    .sort((a, b) => {
      const fa = familyOf(a);
      const fb = familyOf(b);
      if (fa !== fb) return familyRank(fa) - familyRank(fb) || fa.localeCompare(fb);
      return newer(a, b) ? -1 : newer(b, a) ? 1 : 0;
    });
}

/** "opus" / "opus-5-5" / "claude-opus-5-5[1m]" -> "Opus 5.5"; an id the catalog does not know is
 *  shown as given. */
export function resolvedModelName(idOrAlias: string): string {
  return describingRow(idOrAlias)?.display ?? idOrAlias;
}
