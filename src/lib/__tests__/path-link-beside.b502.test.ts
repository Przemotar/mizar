// B502 (report 2026-11-09-1256): `docs/gallery/a.png`, `b.png`, `c.png` - the bare names live in
// the folder of the path beside them; only the first was a link.
import { describe, expect, it } from "vitest";
import { siblingFolders } from "@/lib/path-link-check";

describe("B502 siblingFolders", () => {
  it("a bare name takes the folders of the paths beside it, nearest first, once each", () => {
    expect(siblingFolders("b.png", ["docs/gallery/a.png", "docs/gallery/c.png", "src\\lib\\x.ts"])).toEqual([
      "docs/gallery",
      "src\\lib",
    ]);
  });

  it("a name with a folder of its own, a pattern or a bare neighbour gives nothing", () => {
    expect(siblingFolders("docs/b.png", ["docs/gallery/a.png"])).toEqual([]);
    expect(siblingFolders("b.png", ["shots/state-*", "c.png", "npm run demo"])).toEqual([]);
  });
});
