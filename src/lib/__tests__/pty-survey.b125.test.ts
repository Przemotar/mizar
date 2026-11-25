// B125 (owner report 2026-10-12 09:34): Claude Code's "How is Claude doing this session?" rating
// had no answer in the pane - it was mirrored as a bold live reply. The screen rows keep the shape of his
// report's raw-terminal shot (2.1.296, 94 columns), with neutral words.
//
// FAILS BEFORE: there was no parser, and the live reply read the rating as Claude's text.
import { describe, it, expect } from "vitest";
import { parseChoiceRow, parseSessionSurvey } from "../pty-survey";
import { extractLiveReply } from "../pty-reply";

const SCREEN = [
  "● The hook tests pass (165 on Python 3.12 and 165 on 3.10).",
  "",
  "  Judge accepted release; fixing 3 nits before tag · 29s",
  "  ⎿  $ grep -ln \"v02\" core/test_*.py",
  "",
  "· Razzmatazzing… (5m 43s · ↓ 4.4k tokens)",
  "  ⎿  Tip: Use Plan Mode to prepare for a complex request before making changes.",
  "",
  "● How is Claude doing this session? (optional)",
  "  1: Bad    2: Fine    3: Good    0: Dismiss",
  "",
  "──────────────────────────────────────────",
  "❯ ",
  "──────────────────────────────────────────",
];

describe("B125 - the session rating", () => {
  it("is read with its four one-key choices", () => {
    expect(parseSessionSurvey(SCREEN)).toEqual({
      question: "How is Claude doing this session? (optional)",
      choices: [
        { key: "1", label: "Bad" },
        { key: "2", label: "Fine" },
        { key: "3", label: "Good" },
        { key: "0", label: "Dismiss" },
      ],
    });
  });

  it("a follow-up drawn the same way is read too", () => {
    const s = parseSessionSurvey(["● Can Anthropic look at this session's transcript?", "  1: Yes    2: No    0: Dismiss"]);
    expect(s?.choices.map((c) => c.label)).toEqual(["Yes", "No", "Dismiss"]);
  });

  it("is not the live reply", () => {
    const top = SCREEN.findIndex((l) => l.startsWith("────"));
    expect(extractLiveReply(["❯ go on", "", ...SCREEN.slice(0, top)]) ?? "").not.toMatch(/How is Claude doing/);
  });

  it.each([
    "1: Bad",
    "1: first we read the file, 2: then we fix it",
    "  1. Bad   2. Fine   0. Dismiss",
    "1: Bad    2: Fine    3: Good",
  ])("%s is not a choice row", (row) => {
    expect(parseChoiceRow(row)).toBeNull();
  });

  it("nothing on a screen without one", () => {
    expect(parseSessionSurvey(["● Done.", "", "❯ "])).toBeNull();
  });
});
