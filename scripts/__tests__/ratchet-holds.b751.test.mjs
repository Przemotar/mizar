// B751: the ratchet held in its own tests but not on the tree: six numbers grew past it on main
// (hotspot files, a transcript reader without the shared classifier, test-only exports), because
// commits went in without check:changed. This test reads the real tree, and the commit hook runs
// the same check, so a growth stops at the commit that makes it.
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compare, measure, ownersCheck } from "../ratchet.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const base = JSON.parse(readFileSync(path.join(ROOT, "scripts", "ratchet-baseline.json"), "utf8"));

/** Both read every tracked file: 4 s here, over 30 s once on a loaded GitHub runner (22.12.2026). */
const SLOW_MACHINE_MS = 120_000;

describe("B751: the ratchet holds on the tree", () => {
  it("no hotspot file and no fast metric is above its baseline", () => {
    const current = measure({ fast: true, tracked: Object.keys(base.lines) });
    expect(compare(base, current)).toEqual([]);
  }, SLOW_MACHINE_MS);
  it("every concern of scripts/owners.json holds", () => {
    expect(ownersCheck()).toEqual([]);
  }, SLOW_MACHINE_MS);
  it("the commit hook runs the fast ratchet in the product repository", () => {
    const hook = [path.join(ROOT, ".githooks", "pre-commit"), path.join(ROOT, "..", ".githooks", "pre-commit")].find(existsSync);
    // the hook lives with the builder (core.hooksPath ../.githooks); a clone without it has no hook to check
    if (!hook) return;
    expect(readFileSync(hook, "utf8")).toMatch(/scripts\/ratchet\.mjs"? --fast/);
  });
});
