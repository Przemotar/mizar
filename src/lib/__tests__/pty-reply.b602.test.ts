// B602 (reports 2026-11-23-1630 / -1631 / -1634): after he sent a message, a part of an EARLIER
// reply showed under his new bubble while Claude Code worked. MEASURED on 2.1.330 with the fullscreen
// renderer (`"tui": "fullscreen"`, his setting; throwaway Haiku session): a wheel turn reaches Claude
// Code as a mouse report (the raw terminal forwards them) and scrolls ITS view; new output does not
// pull it back, and a pill over the bottom row says so - `Jump to bottom (ctrl+End) ↓`, or
// `1 new message (ctrl+End) ↓` once more has arrived. The newest prompt echo on that screen is an
// older one, so the reply under it was mirrored as this turn's text, cut where the view ended.
//
// FAILS BEFORE: both screens read the older reply.
import { describe, it, expect } from "vitest";
import { extractLiveReply } from "../pty-reply";

const CHROME = [
  "────────────────────────────────────────",
  "❯ ",
  "────────────────────────────────────────",
  "  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt",
];

describe("B602 - a scrolled-up Claude Code view is never the live reply", () => {
  it("the measured screen: the older reply above the 'Jump to bottom' pill reads null", () => {
    const lines = [
      "❯ Write exactly six numbered lines, each a short fact about horses. No tools.",
      "● 1. Horses can sleep both standing up and lying down.",
      "  2. A horse's gestation period is about 11 months.",
      "",
      "✻ Churned for 3s · done 18:04",
      "",
      "❯ Write exactly six numbered lines, each a short fact about cats. No tools.",
      "",
      "● 1. Cats have a third eyelid, called the Jump to bottom (ctrl+End) ↓ elps protect and moisten the eye.",
      ...CHROME,
    ];
    expect(extractLiveReply(lines)).toBeNull();
  });

  it("the 'N new messages' form of the pill reads null too", () => {
    const lines = [
      "❯ Give me the steps.",
      "",
      "● Here are the steps for the parent panel:",
      "  1. Close the game and open it again.",
      "  2. Tap the icon in the top right 3 new messages (ctrl+End) ↓",
      ...CHROME,
    ];
    expect(extractLiveReply(lines)).toBeNull();
  });

  it("a view at the bottom still mirrors the reply", () => {
    const lines = ["❯ Give me the steps.", "", "● Here are the steps for the parent panel:", "", "✻ Brewing… (3s)", ...CHROME];
    expect(extractLiveReply(lines)).toBe("Here are the steps for the parent panel:");
  });
});
