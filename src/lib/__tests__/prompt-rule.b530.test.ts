// B530 (his screenshot 2026-11-18): Claude Code 2.1.327 draws a named session's name into the prompt
// box's top rule. The composer was "not found", the menu sensor read the whole screen, and a reply's
// numbered list plus a quoted "Enter to select" in a tool result became "Mizar cannot read this
// menu". The screen below is the measured one, shortened, with neutral words.
import { describe, it, expect } from "vitest";
import { findComposerBlock } from "@/lib/pty-activity";
import { looksLikeMenuButUnparsed } from "@/components/terminal/PtyLiveStatus";
import { isPromptRule } from "@/lib/prompt-rule";

const RULE = "─".repeat(120);
const NAMED = `${"─".repeat(96)} greeting bash session ─`;
const screen = [
  "  ⎿  the guard's 'Enter to select' (two fixtures) was a stray literal in the old version",
  "",
  "● Not everything. I found a few gaps:",
  "  1. The remote control line is dropped.",
  "  2. Hooks that timed out are dropped.",
  "  3. The PR link is missing.",
  "  Shall I do them?",
  "",
  "✻ Cogitated for 7m 33s · done 15:52",
  "",
  NAMED,
  "❯ yes, do 1-3",
  RULE,
  "",
  "  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← 11 agents · ⧉ 3",
];

describe("B530: a named session's prompt box", () => {
  it("is found, and a reply's numbered list above it is not a menu", () => {
    expect(findComposerBlock(screen)?.text).toBe("yes, do 1-3");
    expect(looksLikeMenuButUnparsed(screen)).toBe(false);
    expect(isPromptRule(NAMED)).toBe(true);
    expect(isPromptRule(`${"─".repeat(20)} 1. Yes ${"─".repeat(20)} 2. No ─`), "two labels: not a rule").toBe(false);
    expect(isPromptRule("  2. Hooks that timed out are dropped."), "prose").toBe(false);
  });
});
