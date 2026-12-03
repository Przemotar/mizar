// B818: the gate builds dist/ when a source is newer than it, instead of judging the previous build.
// FAILS BEFORE: there was no freshness check; a stale dist rendered green.
import { describe, expect, it } from "vitest";
import { newestMtime, distIsStale } from "../gate/dist-fresh.mjs";

/** A fake tree: path -> mtime (files) or an array of child names (directories). */
function tree(files) {
  const stat = (p) => {
    const k = p.replaceAll(String.fromCharCode(92), "/");
    if (!(k in files)) throw new Error("ENOENT " + k);
    const v = files[k];
    return Array.isArray(v) ? { isDirectory: () => true, mtimeMs: 0 } : { isDirectory: () => false, mtimeMs: v };
  };
  const list = (d) => files[d.replaceAll(String.fromCharCode(92), "/")].map((name) => ({ name }));
  return { stat, list };
}

describe("dist freshness (B818)", () => {
  const files = {
    "r/src": ["a.ts", "lib", "__tests__"],
    "r/src/a.ts": 100,
    "r/src/lib": ["b.ts"],
    "r/src/lib/b.ts": 300,
    "r/src/__tests__": ["t.test.ts"],
    "r/src/__tests__/t.test.ts": 900,
    "r/index.html": 50,
    "r/dist/index.html": 200,
  };
  it("takes the newest source, tests and missing paths left out", () => {
    const { stat, list } = tree(files);
    expect(newestMtime("r", undefined, stat, list)).toBe(300);
  });
  it("a source newer than the build is stale; an older one is not; no build is stale", () => {
    const { stat, list } = tree(files);
    expect(distIsStale("r", "r/dist/index.html", stat, list)).toBe(true);
    const { stat: s2, list: l2 } = tree({ ...files, "r/dist/index.html": 400 });
    expect(distIsStale("r", "r/dist/index.html", s2, l2)).toBe(false);
    const noBuild = Object.fromEntries(Object.entries(files).filter(([k]) => k !== "r/dist/index.html"));
    const { stat: s3, list: l3 } = tree(noBuild);
    expect(distIsStale("r", "r/dist/index.html", s3, l3)).toBe(true);
  });
});
