// @vitest-environment jsdom
//
// B150 (owner 2026-10-13: a "strange launcher window" flashed after a reply and went away when he
// opened the terminal). MEASURED on the saved `auq-unreadable-*` capture: the reply quoted a dialog's
// footer and ended in a numbered list, the session was idle with its prompt box drawn below, and the
// unknown-menu sensor (two numbered rows + a choice hint) drew "WAITING FOR YOUR ANSWER" over it.
// The screen below keeps the capture's shape with neutral words.

import { describe, it, expect } from "vitest";
import { looksLikeMenuButUnparsed } from "@/components/terminal/PtyLiveStatus";

const RULE = "─".repeat(90);

const IDLE_AFTER_PROSE = [
  "⏺ Two screens came after that one:",
  "  - a summary (\"Enter to submit · ← to change · Esc to cancel\")",
  "  - a last screen: Enter opens the issue, any other key returns.",
  "",
  "  Before I start I need your answers:",
  "  1. Alpha: may I fix it?",
  "  2. Beta: which variant stays?",
  "  3. Gamma: may I run round one?",
  "",
  "✻ Baked for 50s · done 11:37 AM",
  "",
  RULE,
  "❯ yes to all",
  RULE,
  "",
  "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
];

describe("B150 the unknown-menu sensor and a reply above the prompt box", () => {
  it("numbered prose and a quoted footer above an idle prompt box are not a menu", () => {
    expect(looksLikeMenuButUnparsed(IDLE_AFTER_PROSE)).toBe(false);
    expect(looksLikeMenuButUnparsed(IDLE_AFTER_PROSE.map((l) => (l.startsWith("❯") ? "❯ " : l)))).toBe(false);
  });

  it("the same rows with no prompt box (a menu replaced it) still are one", () => {
    const menu = [
      ...IDLE_AFTER_PROSE.slice(0, 9),
      RULE,
      "  1. This session only",
      "  2. This session + the last 24 hours",
      "  Enter to choose · Esc to cancel",
    ];
    expect(looksLikeMenuButUnparsed(menu)).toBe(true);
  });

  it("a caret option row under a rule is a menu, not the prompt box", () => {
    expect(
      looksLikeMenuButUnparsed([
        RULE,
        "❯ 1. Yes",
        "  2. No",
        "  3. Ask me later",
        RULE,
        "  Enter to select · Esc to cancel",
      ]),
    ).toBe(true);
  });
});
