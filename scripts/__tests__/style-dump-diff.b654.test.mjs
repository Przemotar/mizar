// E22 / B654 (1): the proof that moving rules between style sheets changed no style. A different
// computed look of any element in any gate state fails; a geometry-only difference (text that differs
// between two runs moves sizes) is counted and named, not failed.
import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const diff = (before, after) => {
  const root = mkdtempSync(join(tmpdir(), "style-dump-"));
  try {
    for (const [dir, states] of [["a", before], ["b", after]]) {
      mkdirSync(join(root, dir));
      for (const [name, els] of Object.entries(states)) writeFileSync(join(root, dir, name + ".json"), JSON.stringify(els));
    }
    const r = spawnSync(process.execPath, ["scripts/style-dump-diff.mjs", join(root, "a"), join(root, "b")], { encoding: "utf8" });
    return { code: r.status, out: r.stdout };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

describe("B654: style-dump-diff", () => {
  it("passes when every element's look is the same", () => {
    const r = diff({ s1: { html: "a#g", "html>body1": "b#g" } }, { s1: { html: "a#g", "html>body1": "b#g" } });
    expect(r.code).toBe(0);
    expect(r.out).toContain("0 with a different look");
  });

  it("fails on an element whose look changed and names the state and the element", () => {
    const r = diff({ s1: { html: "a#g", "html>body1": "b#g" } }, { s1: { html: "a#g", "html>body1": "c#g" } });
    expect(r.code).toBe(1);
    expect(r.out).toContain("s1.json: 1 element(s) differ in look");
    expect(r.out).toContain("html>body1");
  });

  it("counts a geometry-only difference without failing", () => {
    const r = diff({ s1: { html: "a#g1" } }, { s1: { html: "a#g2" } });
    expect(r.code).toBe(0);
    expect(r.out).toContain("1 with geometry only");
  });
});
