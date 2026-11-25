// The ONE typed door to `cc-capabilities.json` (T1645).
//
// Everything the launcher knows about Claude Code's own enums comes from here, so there is exactly
// one place to look when CC ships a change — and the drift gate compares that place against the
// installed binary. Hand-copying any of these values back into a component is what the grep gate
// (`src/__tests__/cc-literals-gate.test.ts`) exists to stop.
//
// The JSON is GENERATED: `node scripts/cc-capabilities.mjs`. This file is not. The manifest's name
// carries the Claude Code version it came from (`cc-capabilities.2.1.278.json`), so the import goes
// through `cc-capabilities.data.ts` — also generated, rewritten with the manifest — and nothing
// hand-maintained has to be edited when CC ships a release.
import manifest from "./cc-capabilities.data";
import { PRODUCT } from "@/lib/product";

/** How each entry is sourced — declared per entry, because the implicit version produced `EFFORT_ALLOWED`. */
export type SourcingPolicy =
  /** Read at RUNTIME; never frozen here (models). */
  | "discover"
  /** Snapshot + drift gate, because no runtime API exposes it (effort levels, hook events, flags). */
  | "pin"
  /** Frozen on purpose because OUR code is coupled to the value; the gate warns, never adopts. */
  | "hardcode";

export interface CapabilityEntry<V = string> {
  policy: SourcingPolicy;
  why: string;
  source: string | null;
  value: V[];
}

/** One row of Claude Code's own model registry, read out of the installed bundle. */
export interface ModelCapability {
  id: string;
  /** CC's family name (`opus`, `sonnet`, ...). Optional: manifests before T1810 did not carry it. */
  family?: string | null;
  display: string | null;
  /** Context window in tokens, or null when the registry does not say. */
  window: number | null;
  /** Key into the pricing tiers (T1810). */
  pricing?: string | null;
  /** CC's own capability strings: `effort`, `max_effort`, `xhigh_effort`, `adaptive_thinking`, … */
  capabilities: string[];
  /** The effort CC applies for this model when none is passed. */
  defaultEffort: string | null;
}

/** One of CC's price tiers, USD per million tokens. */
export interface PricingTier {
  tier: string;
  input: number;
  output: number;
  cacheRead: number | null;
  /** B91: the rate above a prompt size (Haiku 5.5: 5x above 100K tokens, CC 2.1.293). */
  longPrompt?: { aboveTokens: number; input: number; output: number; cacheRead: number | null };
}

/** Where a family alias (`opus`) resolves in this CC version. */
export interface ModelAlias {
  alias: string;
  target: string;
}

/** The catalog as the launcher's backend reads it from the INSTALLED binary (T1810). */
export interface ModelCatalog {
  models: ModelCapability[];
  pricingTiers: PricingTier[];
  aliases: ModelAlias[];
}

/** The backend's answer: the installed binary's version and catalog, or why there is none. */
export interface LiveModelCatalog {
  ccVersion: string | null;
  catalog: ModelCatalog | null;
  error: string | null;
}

/** The Claude Code version this manifest was extracted from. */
export const CC_MANIFEST_VERSION: string = manifest.ccVersion;

function entry(name: keyof typeof manifest.entries): CapabilityEntry {
  return manifest.entries[name] as unknown as CapabilityEntry;
}

/** `--effort`'s accepted levels, from the binary. Never type one of these as a literal elsewhere. */
export const CC_EFFORT_LEVELS: readonly string[] = entry("effortLevels").value;

/** Every hook event Claude Code can fire (33 on 2.1.269; the launcher knew 1 before the manifest). */
export const CC_HOOK_EVENTS: readonly string[] = entry("hookEvents").value;

/** Every `--flag` the CLI registers, including ones `claude --help` does not print. */
export const CC_CLI_FLAGS: readonly string[] = entry("cliFlags").value;

/** Flags hidden from `--help`. A FLOOR — only one registration shape is content-anchorable. */
export const CC_HIDDEN_FLAGS_FLOOR: readonly string[] = entry("hiddenFlagsFloor").value;

/** The full entry (policy + why + source), for a UI or a test that needs to explain itself. */
export function capability(name: keyof typeof manifest.entries): CapabilityEntry {
  return entry(name);
}

/** Claude Code's own per-model registry as COMMITTED (20 rows on 2.1.280). The fallback only:
 *  lookups go through `modelCatalog()`, which prefers the catalog read from the installed binary. */
export const CC_MODEL_CAPABILITIES: readonly ModelCapability[] = manifest.entries.modelCapabilities
  .value as unknown as ModelCapability[];

const BAKED_CATALOG: ModelCatalog = {
  models: CC_MODEL_CAPABILITIES as ModelCapability[],
  pricingTiers: (manifest.entries.modelPricingTiers?.value ?? []) as unknown as PricingTier[],
  aliases: (manifest.entries.modelAliases?.value ?? []) as unknown as ModelAlias[],
};

// -- T1810: the live catalog --
// At launch (and whenever the installed binary changes) the backend reads the catalog out of the
// binary the sessions actually run (`live_model_catalog`), and `installLiveModelCatalog` puts it
// here. Every lookup below reads `modelCatalog()`, so a model Claude Code shipped after this
// manifest was generated shows its name, window, default effort and price with no code change.

let live: LiveModelCatalog | null = null;
const listeners = new Set<() => void>();

/** Install the backend's answer. A failed read keeps the committed catalog in force. */
export function installLiveModelCatalog(next: LiveModelCatalog | null): void {
  live = next;
  for (const l of listeners) l();
}

/** For `useSyncExternalStore`: re-render when a live catalog lands. */
export function subscribeModelCatalog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The live answer as installed (null before the first read). Stable identity between installs. */
export function liveModelCatalog(): LiveModelCatalog | null {
  return live;
}

/** The catalog in force: the installed binary's when it was read, else the committed one. */
export function modelCatalog(): ModelCatalog {
  return live?.catalog && live.catalog.models.length > 0 ? live.catalog : BAKED_CATALOG;
}

/** Match a UI model id ("opus-5", "claude-opus-5-20260101[1m]") to a registry row, or null. */
export function modelCapability(modelId: string | null | undefined): ModelCapability | null {
  if (!modelId) return null;
  const want = modelId.trim().toLowerCase().replace(/\[1m\]$/, "").replace(/^claude-/, "");
  if (!want || want === "auto") return null;
  const rows = modelCatalog().models;
  for (const row of rows) {
    if (want === row.id.replace(/^claude-/, "")) return row;
  }
  // Only then the dated-snapshot rule: "opus-5-20260101" belongs to "opus-5". The suffix must be
  // a DATE — a plain `startsWith(id + "-")` made `mythos-5-1` resolve to `mythos-5`, a different
  // model with a different capability set (caught by the whole-table test, not by an example).
  const base = /^(.*)-\d{8}$/.exec(want)?.[1];
  if (base) {
    for (const row of rows) {
      if (base === row.id.replace(/^claude-/, "")) return row;
    }
  }
  return null;
}

/** Where a bare family alias (`opus`, `opus[1m]`) resolves in the catalog in force, or null. */
export function aliasTarget(modelId: string | null | undefined): ModelCapability | null {
  if (!modelId) return null;
  const want = modelId.trim().toLowerCase().replace(/\[1m\]$/, "");
  const alias = modelCatalog().aliases.find((a) => a.alias === want);
  return alias ? modelCapability(alias.target) : null;
}

/**
 * The row that DESCRIBES a model for display, window and price: its own row, or for a bare alias
 * the row the alias resolves to. Not used for effort scoping, which leaves aliases unscoped
 * (`effortLevelsForModel`), because CC resolves an alias server-side at spawn time.
 */
export function describingRow(modelId: string | null | undefined): ModelCapability | null {
  return modelCapability(modelId) ?? aliasTarget(modelId);
}

/** The newest model of each family, per the catalog's own aliases (short ids, e.g. `opus-5-5`). */
export function latestModelIds(): string[] {
  const ids: string[] = [];
  for (const a of modelCatalog().aliases) {
    const row = modelCapability(a.target);
    const id = (row?.id ?? a.target).replace(/^claude-/, "");
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** CC's list price for a model (USD per MTok), via its pricing tier, or null when not described. */
export function catalogPrice(modelId: string | null | undefined): PricingTier | null {
  const key = describingRow(modelId)?.pricing;
  if (!key) return null;
  return modelCatalog().pricingTiers.find((t) => t.tier === key) ?? null;
}

/**
 * T1810 point 3 - the note that replaces silent drift. `null` when there is nothing to say (the
 * catalog in force came from the installed binary, or nothing is known yet).
 */
export function modelCatalogNote(): { level: "info" | "warn"; text: string } | null {
  if (!live) return null;
  const installed = live.ccVersion;
  if (live.catalog && live.catalog.models.length > 0) {
    if (installed && installed !== CC_MANIFEST_VERSION) {
      return {
        level: "info",
        text: `Models read from the installed Claude Code ${installed} (bundled data: ${CC_MANIFEST_VERSION}).`,
      };
    }
    return null;
  }
  if (installed && installed !== CC_MANIFEST_VERSION) {
    return {
      level: "warn",
      text:
        `Claude Code ${installed} is installed, but its model catalog could not be read ` +
        `(${live.error ?? "unknown reason"}). Showing ${PRODUCT}'s data from ${CC_MANIFEST_VERSION}: ` +
        "a newer model may show without its window, effort or price.",
    };
  }
  return null;
}

/**
 * The effort levels worth offering for a model — and the one rule that keeps this from becoming
 * the s790 allow-list: **`null` means "do not scope"**. A model the registry has never heard of
 * (a new flagship, a bare alias, a provider id) gets every level and full behaviour; absence
 * NEVER subtracts. Only a model CC itself describes is narrowed, to what CC says it has.
 *
 * Measured on 2.1.278: 10 of 19 models carry no `effort` capability at all (Haiku 4.5, Sonnet 4.0
 * and 4.5, Opus 4.0/4.1/4.5, the 3.x rows, Mythos 5) — for those the answer is the empty list, and
 * the caller emits no `--effort`. Two more (Sonnet 4.6, Opus 4.6) have `effort` but not
 * `xhigh_effort`, so `xhigh` is not offered for them.
 */
export function effortLevelsForModel(modelId: string | null | undefined): readonly string[] | null {
  const row = modelCapability(modelId);
  if (!row) return null;
  if (!row.capabilities.includes("effort")) return [];
  return CC_EFFORT_LEVELS.filter((level) => {
    if (level === "xhigh") return row.capabilities.includes("xhigh_effort");
    if (level === "max") return row.capabilities.includes("max_effort");
    return true;
  });
}

/** Every entry name, so a gate can iterate without hardcoding the list. */
export const CC_CAPABILITY_NAMES = Object.keys(manifest.entries) as Array<
  keyof typeof manifest.entries
>;
