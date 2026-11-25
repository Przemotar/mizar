// B250 B4 (QA run, cases C24 / C34): a reply of 80 "Line N: <fruit>" lines with no blank lines between
// them rendered as one paragraph, and the live mirror showed "1\n2\n3\n4\n5" as "1 2 3 4 5". Claude
// Code keeps every single newline as its own row; so does the pane now, in both renders.

import { describe, it, expect } from "vitest";
import { withHardBreaks } from "../hard-breaks";
import { extractLiveReply, screenReplyToMarkdown } from "../pty-reply";

describe("B4 the assistant's single newlines stay line breaks", () => {
  it("a list of plain lines keeps one item per row", () => {
    expect(withHardBreaks("Line 1: Apple\nLine 2: Banana\nLine 3: Cherry")).toBe(
      "Line 1: Apple\\\nLine 2: Banana\\\nLine 3: Cherry",
    );
  });

  it("headings, table rows, thematic breaks and setext underlines keep their meaning", () => {
    expect(withHardBreaks("# Title\ntext")).toBe("# Title\ntext");
    expect(withHardBreaks("| a | b |\n| - | - |\n| 1 | 2 |")).toBe("| a | b |\n| - | - |\n| 1 | 2 |");
    expect(withHardBreaks("Heading\n---\nbody")).toBe("Heading\n---\nbody");
    expect(withHardBreaks("text\n***\nmore")).toBe("text\n***\nmore");
  });

  it("a code fence and a math block are left alone", () => {
    expect(withHardBreaks("```\na\nb\n```")).toBe("```\na\nb\n```");
    expect(withHardBreaks("$$\nx = 1\ny = 2\n$$")).toBe("$$\nx = 1\ny = 2\n$$");
  });
});

describe("B4 the live mirror tells a wrap from a newline", () => {
  const COLS = 40;
  const screen = [
    "❯ Write the numbers 1 to 5, one per line.",
    "",
    "● 1",
    "  2",
    "  3",
    "  4",
    "  5",
    "",
    "✻ Crunching… (2s)",
  ];

  it("short rows are lines Claude Code printed: each stays a row", () => {
    const reply = extractLiveReply(screen, undefined, COLS)!;
    expect(reply).toBe("1\n2\n3\n4\n5");
    expect(screenReplyToMarkdown(reply)).toBe("1\\\n2\\\n3\\\n4\\\n5");
  });

  it("a row that ran out of width joins the next one into one paragraph", () => {
    const wrapped = [
      "❯ Explain.",
      "",
      "● The quick brown fox jumps over the",
      "  lazy dog.",
      "  Second line.",
      "",
    ];
    const reply = extractLiveReply(wrapped, undefined, COLS)!;
    expect(reply).toBe("The quick brown fox jumps over the lazy dog.\nSecond line.");
    // A long row followed by a newline reads as a wrap (Claude Code would have wrapped there too):
    // the old paragraph join, never a break in the middle of a sentence.
    const longThenBreak = ["❯ x", "", "● The quick brown fox jumps over the", "  lazy dog and keeps on running far.", "  Second line."];
    expect(extractLiveReply(longThenBreak, undefined, COLS)).toBe(
      "The quick brown fox jumps over the lazy dog and keeps on running far. Second line.",
    );
  });

  it("without the width the rows are kept as they are (no joining by guess)", () => {
    expect(extractLiveReply(screen)).toBe("1\n2\n3\n4\n5");
  });
});
