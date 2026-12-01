// B630 (T3 plan, his word 2026-11-24): "any data format change copies and migrates the copy, never
// in place". A stored format lives under `<base>-v<N>`. When its shape changes, N goes up: the first
// read of the new version finds the newest older one, COPIES it, migrates the copy step by step and
// writes it under the new key - the old key is never written again, so a rolled-back Mizar (or a copy
// back on Stable after a beta) reads its own format as it left it. T3 did the same for its V2
// database (state.sqlite -> statev2.sqlite). Through the one storage wrapper (lib/local-store.ts).

import { readLocalJson, writeLocalJson } from "@/lib/local-store";

export type Migrate = (from: number, value: unknown) => unknown;

/** The stored value of `<base>-v<version>`, made from an older version's copy when it is missing;
 *  null when no version was ever stored (or none can be read). */
export function readVersioned(base: string, version: number, migrate: Migrate): unknown {
  const current = readLocalJson<unknown>(`${base}-v${version}`, undefined);
  if (current !== undefined) return current;
  for (let from = version - 1; from >= 1; from--) {
    const older = readLocalJson<unknown>(`${base}-v${from}`, undefined);
    if (older === undefined) continue;
    let value: unknown = structuredClone(older);
    for (let step = from; step < version; step++) value = migrate(step, value);
    // storage refused: the migrated copy still serves this run
    writeLocalJson(`${base}-v${version}`, value);
    return value;
  }
  return null;
}

/** Writes the current version only; an older version's key stays as it was. */
export function writeVersioned(base: string, version: number, value: unknown): boolean {
  return writeLocalJson(`${base}-v${version}`, value);
}
