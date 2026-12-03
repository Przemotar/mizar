// B788 (Mac QA C04): a Write's excerpt read off Claude Code's screen showed rows 114-120 of a
// 120-line file and said nothing of the 113 above them.
import { describe, expect, it } from "vitest";
import { excerptAbove } from "@/lib/pty-auq";

describe("B788: the rows above a file excerpt", () => {
  it("names how many rows sit above the first one shown", () => {
    expect(excerptAbove(" 114 row 114\n 115 row 115\n 120 row 120")).toBe("↑ 113 more lines above\n");
    expect(excerptAbove("\n  2 row 2\n  3 row 3")).toBe("↑ 1 more line above\n");
  });
  it("nothing from row 1, or for text that is not numbered", () => {
    expect(excerptAbove("  1 row 1\n  2 row 2")).toBe("");
    expect(excerptAbove("Do you want to proceed?")).toBe("");
  });
});
