// B715: check:changed refuses a CRLF working copy of a file the repository keeps as LF (an editor or a
// tool on Windows wrote it), and leaves the byte-exact `-text` captures alone.
import { describe, it, expect } from "vitest";
import { crlfFiles, lfPaths } from "../check-changed.mjs";

describe("B715: a CRLF working copy of an LF file", () => {
  it("reads which paths must be LF from git check-attr", () => {
    const out = [
      "src/a.ts: text: auto",
      "src/a.ts: eol: lf",
      "src/lib/tui-fixtures/raw.txt: text: unset",
      "src/lib/tui-fixtures/raw.txt: eol: lf",
      "img.png: text: unset",
      "img.png: eol: unspecified",
    ].join("\n");
    expect(lfPaths(out)).toEqual(["src/a.ts"]);
  });
  it("names the LF files whose working copy has CRLF, and only those", () => {
    const files = { "src/a.ts": "one\r\ntwo\r\n", "src/b.ts": "one\ntwo\n", "src/gone.ts": null };
    expect(crlfFiles(Object.keys(files), (p) => files[p])).toEqual(["src/a.ts"]);
  });
});
