// T1419 #30 (s701) — the ratchet on a drift that already cost real money.
//
// The launcher's frontend tests live in TWO conventions side by side: `src/lib/foo.test.ts` AND
// `src/lib/__tests__/foo.test.ts`. Both run. Neither knows about the other. So the same module ends
// up with two suites that drift apart — and a drifted suite doesn't just miss bugs, it PINS them:
// in s701 `src/lib/__tests__/launch-options.test.ts` asserted that a persisted `-p` transport reads
// back as `-p`, which is exactly the behaviour that billed sessions outside the Max subscription.
// The suite was green while the money leaked, and "fixing" the bug turned the suite red.
//
// Measured s701: 32 duplicated basenames, and in nearly every pair the two files share ZERO test
// names (e.g. message-reducers: 20 vs 20, 0 in common). So they cannot simply be deleted — each side
// holds coverage the other lacks. Merging them is real work; this test makes sure the pile stops
// GROWING while that work proceeds.
//
// Progress: s701 32 → 28 · s702 28 → 19 (time-ago, strip-markdown — each merge KEPT the unique
// assertions of the losing copy: the boundary cases and a pinned known-limitation, exactly what a
// blind delete would have thrown away).
// s701: Merged the three that guard MONEY and CONFIG, where a drifted contract is
// most expensive: `transport` (the isPty case-folding assertion existed in only ONE copy — and a
// missed "PTY" would route a spawn to `-p`), `launch-options` (one copy literally asserted that a
// stored `-p` reads back as `-p`: a test defending the leak), and `agents-toml` (one copy was a
// semantic subset of the other). The remaining 28 are ordinary drift, not armed traps.
//
// The rule: the duplicate set may SHRINK, never grow. Merge a pair → delete its entry here.
// Add a new duplicate → this test fails and tells you which convention to use (`__tests__/`).

import { describe, it, expect } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { join, basename, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = join(fileURLToPath(new URL("../", import.meta.url)));

/**
 * T1796 part 2 — what makes two test files "the same module's suite": the module's DIRECTORY
 * (a `__tests__/` level folded into its parent) plus the STEM (`.test.ts` / `.test.tsx` dropped).
 * Keyed on the basename with its extension, `components/SidePanelStack.test.tsx` and
 * `components/__tests__/SidePanelStack.test.ts` never counted as a pair (s847, the T1785 worker),
 * while two different modules sharing a basename in different folders did.
 */
export function duplicateKey(fullPath: string): string {
  const stem = basename(fullPath).replace(/\.test\.tsx?$/, "");
  let dir = dirname(fullPath);
  if (basename(dir) === "__tests__") dir = dirname(dir);
  return `${dir.split(sep).join("/")}/${stem}`;
}

/** Every test file under src/, as [basename, fullPath]. */
function allTestFiles(dir: string, out: Array<[string, string]> = []): Array<[string, string]> {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      allTestFiles(full, out);
    } else if (/\.test\.tsx?$/.test(entry)) {
      out.push([duplicateKey(relative(SRC, full)), full]);
    }
  }
  return out;
}

/**
 * The 32 basenames that already exist in BOTH conventions (s701 inventory). This list is a DEBT
 * REGISTER, not a permission slip: every entry is a module whose tests disagree with each other.
 */
const KNOWN_DUPLICATES = new Set<string>([
  // T1796 (s849): the first pair the stem+directory key surfaced — `lib/use-throttled-text.test.tsx`
  // beside the module and `lib/__tests__/use-throttled-text.test.ts`. Extension-blind before, so
  // it never counted. Registered as debt (instrument-only card), to be merged like the s701/s702 pairs.
  "lib/use-throttled-text",
  // "billing-banner.test.ts" — RESOLVED s701 by retiring the banner outright (its visibility window
  // closed 2026-06-30; it was unrenderable code). The debt register shrinks by deletion too.
]);

describe("T1796 the ratchet's key", () => {
  it("the s847 pair counts: Foo.test.tsx next to the module and __tests__/Foo.test.ts", () => {
    expect(duplicateKey(join("src", "components", "SidePanelStack.test.tsx"))).toBe(
      duplicateKey(join("src", "components", "__tests__", "SidePanelStack.test.ts")),
    );
  });

  it("same basename for two DIFFERENT modules is not a pair", () => {
    expect(duplicateKey(join("src", "lib", "__tests__", "format.test.ts"))).not.toBe(
      duplicateKey(join("src", "components", "__tests__", "format.test.ts")),
    );
  });

  it("a scenario suffix is its own suite (SidePanelStack.rawterm vs SidePanelStack)", () => {
    expect(duplicateKey(join("src", "components", "__tests__", "SidePanelStack.rawterm.test.tsx"))).not.toBe(
      duplicateKey(join("src", "components", "__tests__", "SidePanelStack.test.ts")),
    );
  });
});

describe("test-file layout (T1419 #30 — the duplicate-suite ratchet)", () => {
  const byName = new Map<string, string[]>();
  for (const [name, full] of allTestFiles(SRC)) {
    byName.set(name, [...(byName.get(name) ?? []), full]);
  }
  const duplicates = [...byName.entries()].filter(([, paths]) => paths.length > 1).map(([n]) => n);

  it("adds no NEW duplicated test basename — put new tests in __tests__/, next to their siblings", () => {
    const fresh = duplicates.filter((n) => !KNOWN_DUPLICATES.has(n));
    expect(
      fresh,
      `New duplicate test file(s): ${fresh.join(", ")}.\n` +
        `A module with two test files gets two contracts that drift — that is how the -p billing ` +
        `leak stayed green in CI (s701). Put the tests in the __tests__/ directory instead, or ` +
        `merge into the existing file.`,
    ).toEqual([]);
  });

  it("keeps the debt register honest — a merged pair must be removed from KNOWN_DUPLICATES", () => {
    // Stops the list rotting into a lie once the merge work lands: if a basename is no longer
    // duplicated, it may not keep claiming a seat here.
    const stale = [...KNOWN_DUPLICATES].filter((n) => !duplicates.includes(n));
    expect(
      stale,
      `These are no longer duplicated — delete them from KNOWN_DUPLICATES: ${stale.join(", ")}`,
    ).toEqual([]);
  });
});
