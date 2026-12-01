// B707: in Claude Code's fullscreen view scrolled up, an older turn's done row can be the last thing
// above the prompt box; with the 'Jump to bottom' pill on screen it ends no running turn.
import { describe, expect, it } from "vitest";
import { findScreenTurnDone } from "@/lib/screen-turn-done";

const RULE = "─".repeat(120);
const SCROLLED = [
  "⏺ I ran the first case. It passed.",
  "",
  "✻ Baked for 3s · done 3:34 PM",
  "",
  "                                              Jump to bottom (click)",
  RULE,
  "❯ ",
  RULE,
  "  ⏵⏵ bypass permissions on · esc to interrupt",
];

describe("B707: a scrolled-up view's old done row", () => {
  it("ends nothing while the 'Jump to bottom' pill shows", () => {
    expect(findScreenTurnDone(SCROLLED)).toBeNull();
  });

  it("the same screen at the end (no pill) still reads its done row", () => {
    expect(findScreenTurnDone(SCROLLED.filter((l) => !l.includes("Jump to bottom")))).toBe("✻ Baked for 3s · done 3:34 PM");
  });
});
