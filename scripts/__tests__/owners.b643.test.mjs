// B643 part 1b (E25): every guard of the ratchet fails on a planted bypass. For each concern of
// scripts/owners.json its probe line, in a file of its scope and outside its owners, is a new write
// the check refuses; for the invariants computed in ratchet.mjs, one more of each is refused.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { globToRegExp, rises } from "../owners.mjs";
import { compare } from "../ratchet.mjs";

const manifest = JSON.parse(readFileSync(new URL("../owners.json", import.meta.url), "utf8"));
const matches = (globs, file) => (globs ?? []).some((g) => globToRegExp(g).test(file));

describe("B643: each owners guard catches its bypass (E25)", () => {
  for (const c of manifest.concerns) {
    it(`${c.id}: the probe is a write outside its owner, refused`, () => {
      expect(c.probe, `${c.id} has no probe`).toBeTruthy();
      const re = new RegExp(c.pattern, c.flags ?? "");
      expect(re.test(c.probe.line), `${c.id}: the pattern misses its probe`).toBe(true);
      expect(matches(c.in, c.probe.file) && !matches(c.owners, c.probe.file), `${c.id}: the probe file is out of scope or owned`).toBe(true);
      const found = Object.fromEntries(manifest.concerns.map((x) => [x.id, { owned: 0, outside: {} }]));
      found[c.id].outside[c.probe.file] = [{ line: 1, text: c.probe.line }];
      expect(rises(manifest, found, {}).map((r) => r.concern.id)).toEqual([c.id]);
    });
  }
});

describe("B643: each computed invariant may only fall (E25)", () => {
  const metrics = ["transcript-readers-without-classifier", "subagent-without-filter", "css-classes-in-both-sheets", "css-classes-unused", "test-only-exports"];
  for (const m of metrics) {
    it(`${m}: one more is refused`, () => {
      const base = { lines: {}, metrics: { [m]: 3 } };
      expect(compare(base, { lines: {}, metrics: { [m]: 4 } })).toHaveLength(1);
      expect(compare(base, { lines: {}, metrics: { [m]: 3 } })).toEqual([]);
    });
  }
});
