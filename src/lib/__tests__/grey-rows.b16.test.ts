// B16: Claude Code 2.1.284 draws a permission prompt's description in truecolour grey
// (`ESC[38;2;153;153;153m`, measured in the raw bytes), not dim. What counts as its grey.
import { describe, it, expect } from "vitest";
import { isGreyRgb, rowIsMutedText } from "@/lib/pty-activity";

describe("B16 grey rows", () => {
  it("the measured grey is muted; white, black and Claude's orange are not", () => {
    expect(isGreyRgb(0x999999)).toBe(true);
    expect(isGreyRgb(0xffffff)).toBe(false);
    expect(isGreyRgb(0x000000)).toBe(false);
    expect(isGreyRgb(0xd77757)).toBe(false);
  });
  it("a row is muted when its text is grey or dim; the caret in front does not count", () => {
    expect(rowIsMutedText([{ chars: "W", dim: false, muted: true }, { chars: "r", dim: false, muted: true }])).toBe(true);
    expect(rowIsMutedText([{ chars: "e", dim: false }, { chars: "c", dim: false }])).toBe(false);
  });
});
