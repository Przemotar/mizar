// B555 (S1): the export takes overlay files onto their product paths and refuses a CR in shipped text.
import { describe, expect, it } from "vitest";
import { crFiles, overlayMap } from "../export.mjs";

describe("export", () => {
  it("maps export-overlay/<p> onto <p> and leaves other paths alone", () => {
    const m = overlayMap([
      { path: "export-overlay/.github/workflows/launcher.yml", sha: "a" },
      { path: ".github/workflows/launcher.yml", sha: "b" },
      { path: "README.md", sha: "c" },
    ]);
    expect([...m.keys()]).toEqual([".github/workflows/launcher.yml"]);
    expect(m.get(".github/workflows/launcher.yml").sha).toBe("a");
  });

  it("names a shipped script or source with a CR, and ignores binaries", () => {
    const files = [
      ["scripts/a.mjs", Buffer.from("x\r\ny\n")],
      ["src/b.ts", Buffer.from("ok\n")],
      ["screenshots/c.png", Buffer.from([0x89, 13, 10])],
      ["scripts/run.ps1", Buffer.from("a\r\n")],
    ];
    expect(crFiles(files)).toEqual(["scripts/a.mjs"]);
  });
});
