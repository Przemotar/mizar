// B643 (E22): the ratchet - numbers that may only fall. A hotspot file may grow by a few lines (SLACK);
// beyond that, or a new file over BIG lines, or one more lint warning, the check fails.
import { describe, it, expect } from "vitest";
import { compare, tighten, countLines, SLACK, BIG } from "../ratchet.mjs";

const base = { lines: { "src/shell.css": 3475 }, metrics: { "big-files": 9, "eslint-warnings": 50 } };

describe("B643: the ratchet (E22)", () => {
  it("a hotspot grown past its slack fails, by name", () => {
    const grown = compare(base, { lines: { "src/shell.css": 3475 + SLACK + 1 }, metrics: {} });
    expect(grown).toHaveLength(1);
    expect(grown[0]).toContain("src/shell.css");
  });
  it("a fix's few lines, a shrink, and an equal value hold", () => {
    for (const n of [3475 + SLACK, 3475, 3000]) {
      expect(compare(base, { lines: { "src/shell.css": n }, metrics: { "big-files": 9, "eslint-warnings": 50 } })).toEqual([]);
    }
  });
  it("a new file over the big-file line and one more warning fail", () => {
    const grown = compare(base, {
      lines: { "src/shell.css": 3475, "src/new.ts": BIG + 1 },
      metrics: { "big-files": 9, "eslint-warnings": 51 },
    });
    expect(grown.join("\n")).toContain("src/new.ts");
    expect(grown.join("\n")).toContain("eslint-warnings");
  });
  it("tighten only lowers", () => {
    const t = tighten(base, { lines: { "src/shell.css": 3000 }, metrics: { "big-files": 10, "eslint-warnings": 40 } });
    expect(t.lines["src/shell.css"]).toBe(3000);
    expect(t.metrics).toEqual({ "big-files": 9, "eslint-warnings": 40 });
  });
  it("counts lines with or without a final newline", () => {
    expect(countLines("a\nb\n")).toBe(2);
    expect(countLines("a\nb")).toBe(2);
  });
});
