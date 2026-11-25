// B43 (owner report 2026-10-01 11:16): the reply Claude Code was already printing in the terminal
// did not appear in the pane ("Contemplating… 26s" while the terminal had the whole answer), and
// the owner asked for it rendered like the rest of the session.
//
// MEASURED on Windows (CC 2.1.287, probe screens of B39/B42/B40): the assistant bullet is `●`
// (U+25CF); the parser knew only `⏺` (U+23FA, a macOS capture) - so on Windows it never mirrored.
//
// FAILS BEFORE: extractLiveReply returned null for a `●` reply; styledRowText and
// screenReplyToMarkdown did not exist.
import { describe, it, expect } from "vitest";
import { extractLiveReply, replyLandedInTranscript, screenReplyToMarkdown, styledRowText, type StyledCell } from "../pty-reply";

const SCREEN = [
  "❯ What could the questions be?",
  "",
  "● I take the rule of deciding on my own: I settle questions like shrinking the simulation grid",
  "  (to at least 128 cells, with the measurements recorded).",
  "",
  "  1. Blocked tasks do not stop the rest.",
  "  2. Every decision made without you is written down.",
  "",
  "✻ Contemplating… (26s · ↓ 1.7k tokens)",
];

const cells = (text: string, boldFrom = -1, boldTo = -1): StyledCell[] =>
  [...text].map((ch, i) => ({ chars: ch, bold: i >= boldFrom && i < boldTo, italic: false }));

describe("B43 - the live reply on Windows, rendered", () => {
  it("THE CASE: a reply under the Windows bullet is mirrored", () => {
    const reply = extractLiveReply(SCREEN);
    expect(reply).toMatch(/^I take the rule of deciding on my own/);
    expect(reply).toContain("1. Blocked tasks do not stop the rest.");
    expect(reply).not.toContain("Contemplating");
  });

  it("the macOS bullet still works", () => {
    expect(extractLiveReply(SCREEN.map((l) => l.replace("●", "⏺")))).toMatch(/^I take the rule/);
  });

  it("bold printed as an attribute comes back as markdown, outside the indentation", () => {
    const row = "  **Where:** the work runs in this session.";
    const plain = row.replace(/\*\*/g, "");
    expect(styledRowText(cells(plain, 2, 8))).toBe(row);
  });

  it("a literal asterisk the reply printed is escaped, not read as emphasis", () => {
    expect(styledRowText(cells("5 * 3 = 15"))).toBe("5 \\* 3 = 15");
  });

  it("the styled text is what the mirror carries, the structure is read from the plain rows", () => {
    const styled = (i: number) => (i === 2 ? "● I take the rule of **deciding on my own**: I settle questions" : SCREEN[i]!);
    expect(extractLiveReply(SCREEN, styled)).toMatch(/^I take the rule of \*\*deciding on my own\*\*/);
  });

  it("a box-drawn table keeps its layout in a fenced block; prose stays prose", () => {
    const md = screenReplyToMarkdown(["Totals:", "┌──────┬─────┐", "│ **a** │ 1   │", "└──────┴─────┘", "Done."].join("\n"));
    expect(md).toBe(["Totals:", "```text", "┌──────┬─────┐", "│ a │ 1   │", "└──────┴─────┘", "```", "Done."].join("\n"));
  });

  it("the swap still recognises the transcript block when the fragment carries emphasis", () => {
    expect(
      replyLandedInTranscript("I take the rule of **deciding on my own**: I settle", "I take the rule of **deciding on my own**: I settle questions"),
    ).toBe(true);
  });
});
