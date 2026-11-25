// B585 (8, readers audit, QA C42 on Claude Code 2.1.329): a prompt typed while Claude worked is drawn
// QUEUED below the running turn's reply. The live-reply reader took it for this turn's prompt (the
// streaming "ok2" above it vanished) and the done-line reader stopped at it (a made-up verb).
import { describe, it, expect } from "vitest";
import { extractLiveReply } from "@/lib/pty-reply";
import { ccDoneLine } from "@/lib/turn-duration";

const RULE = "─".repeat(80);
const box = ["", RULE, "❯ ", RULE, "  ⏵⏵ accept edits on (shift+tab to cycle)"];

describe("a queued prompt below the running turn (B585 8)", () => {
  it("the live reply above it is still this turn's, and the turn's done line is read past it", () => {
    const streaming = [
      "❯ Warm-up 2: reply with the single word ok2.",
      "",
      "● ok2",
      "",
      "❯ Warm-up 3: reply with the single word ok3.",
      " ⎿  Queued · ctrl+x ctrl+s to send now",
      ...box,
    ];
    expect(extractLiveReply(streaming)).toBe("ok2");

    const done = [
      "❯ Warm-up 2: reply with the single word ok2.",
      "",
      "● ok2",
      "",
      "✻ Churned for 3s · done 9:01",
      "",
      "❯ Warm-up 3: reply with the single word ok3.",
      " ⎿  Queued · ctrl+x ctrl+s to send now",
      ...box,
    ];
    expect(ccDoneLine(done, 3_000)?.verb).toBe("Churned");
  });
});
