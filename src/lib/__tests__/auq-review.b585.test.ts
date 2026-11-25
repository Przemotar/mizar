// B585 (2) (readers audit 2026-11-20, QA case C09 on real Claude Code 2.1.329): the review step of a
// two-question form. Claude Code draws "Review your answers", the answers with no blank row between
// them, "Submit answers" / "Cancel", and its input rule carries the session's name. The card read the
// answer list a second time as the question and its preamble ("→ Square" as a heading), the named
// rule as Cancel's description, and the card added a "Chat about this" the screen does not offer.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu, withChatExitRow } from "../pty-auq";
import { askFromMenu } from "../activity-line";

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}

describe("B585 (2) - the review step on 2.1.329", () => {
  const SCREEN = fixture("auq-review-2.1.329.txt");

  it("reads the answers once, no header from the list, no rule row, only Submit answers / Cancel", () => {
    // The card is assembled with `withChatExitRow`, which gave every menu the exit row.
    const m = withChatExitRow(parseAuqMenu(SCREEN)!);
    expect(m.review).toEqual([
      { question: "Which size?", answer: "Large" },
      { question: "Which shape?", answer: "Square" },
    ]);
    expect(m.header).toBe("Review your answers");
    // The sidebar line and the toast name the step (review fix).
    expect(askFromMenu(m)).toEqual({ kind: "question", text: "Review your answers" });
    expect(m.preamble).toBeUndefined();
    expect(m.options.map((o) => [o.label, o.desc ?? null])).toEqual([
      ["Submit answers", null],
      ["Cancel", null],
    ]);
    expect(m.tabTitles).toEqual(["Size", "Shape"]);
  });
});
