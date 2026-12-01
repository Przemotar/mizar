// B739 (run task 15; measured on Claude Code 2.1.332 through /bug, B732's probe): /feedback's new-report
// screen now says "Describe the issue" (2.1.296: "Describe the issue below:") over a text box. The
// feedback card's own reader must take it again (its Continue, then the history / confirm screens),
// before the generic dialog text card would.
import { describe, expect, it } from "vitest";
import { parseFeedbackTui } from "@/lib/pty-feedback-tui";

const RULE = "─".repeat(110);
const BOX = "─".repeat(107);
const screen = (typed: string) => [
  "❯ /feedback", RULE, "", RULE,
  "  Submit feedback / bug report", "",
  "  Describe the issue",
  `  ╭${BOX}`, `  │ ${typed.padEnd(105)}`, `  ╰${BOX}`, "",
  "  Enter to continue · Esc to cancel",
];

describe("B739: /feedback's 2.1.332 new-report screen", () => {
  it("is the feedback card's new-report screen, empty", () => {
    expect(parseFeedbackTui(screen(""))).toEqual({ kind: "new", typed: "" });
  });

  it("what he typed into Claude Code's box is read without the box", () => {
    expect(parseFeedbackTui(screen("The pane title flickers"))).toEqual({ kind: "new", typed: "The pane title flickers" });
  });

  it("2.1.296's wording still reads", () => {
    expect(parseFeedbackTui(["Submit feedback / bug report", "Describe the issue below:", "", "Enter to continue · Esc to cancel"])).toEqual({ kind: "new", typed: "" });
  });

  it("'Describe the issue' without the feedback title is not this screen (/rewind shares the footer)", () => {
    expect(parseFeedbackTui([RULE, "  Rewind", "  Describe the issue", "  ❯ (current)", "  Enter to continue · Esc to cancel"])).toBeNull();
  });
});
