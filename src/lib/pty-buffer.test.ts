import { describe, it, expect } from "vitest";
import { serializeBuffer } from "./pty-buffer";

// Minimal xterm BufferLike: length + getLine(i).translateToString(trim).
// The fake ignores the trim arg so serializeBuffer's own right-trim is exercised.
function fakeBuffer(rows: string[]) {
  return {
    length: rows.length,
    getLine: (i: number) =>
      i >= 0 && i < rows.length ? { translateToString: (_trim: boolean) => rows[i] } : undefined,
  };
}

describe("serializeBuffer", () => {
  it("dumps lines top→bottom with zero-padded row index, right-trims, drops trailing blanks", () => {
    const buf = fakeBuffer(["  hello  ", "world", "", "  "]);
    expect(serializeBuffer(buf, 4)).toBe("0000|  hello\n0001|world");
  });

  it("returns a sentinel for an empty buffer", () => {
    expect(serializeBuffer(fakeBuffer([]), 0)).toBe("<empty buffer>");
  });

  it("keeps interior blank lines (only trailing blanks are dropped)", () => {
    const buf = fakeBuffer(["a", "", "b"]);
    expect(serializeBuffer(buf, 3)).toBe("0000|a\n0001|\n0002|b");
  });
});
