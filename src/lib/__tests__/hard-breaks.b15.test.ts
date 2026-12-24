// B15: seven lines he typed must read as seven lines, not one Markdown paragraph.
import { describe, it, expect } from "vitest";
import { withHardBreaks } from "@/lib/hard-breaks";

const lines = (...l: string[]) => l.join("\n");
const BS = "\\";

describe("B15 withHardBreaks", () => {
  it("a single newline becomes a hard break", () => {
    expect(withHardBreaks(lines("one", "two", "three"))).toBe(lines(`one${BS}`, `two${BS}`, "three"));
  });
  it("paragraph breaks, lists and headings keep their Markdown meaning", () => {
    expect(withHardBreaks(lines("a", "", "b"))).toBe(lines("a", "", "b"));
    expect(withHardBreaks(lines("intro", "- one", "- two"))).toBe(lines("intro", "- one", "- two"));
    expect(withHardBreaks(lines("intro", "# Head"))).toBe(lines("intro", "# Head"));
  });
  it("nothing changes inside a code fence, nor on its fence lines", () => {
    const code = lines("look:", "```", "x = 1", "y = 2", "```", "after");
    expect(withHardBreaks(code)).toBe(code);
  });
  it("a backslash he typed at a line's end stays, in his own words only", () => {
    const cmd = lines(`curl -s ${BS}`, "  https://x");
    expect(withHardBreaks(cmd, { typed: true })).toBe(lines(`curl -s ${BS}${BS}${BS}`, "  https://x"));
    expect(withHardBreaks(cmd)).toBe(cmd);
    expect(withHardBreaks(lines(`a ${BS}`, "", "b"), { typed: true })).toBe(lines(`a ${BS}${BS}`, "", "b"));
    expect(withHardBreaks(`last ${BS}`, { typed: true })).toBe(`last ${BS}`);
  });
});
