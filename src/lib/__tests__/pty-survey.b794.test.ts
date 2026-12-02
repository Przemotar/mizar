// B794 (cc-update 2.1.334: "Changed the survey's question on sharing the session transcript: Yes is now
// y then Tab"): the share question answers with `y Tab: Yes   n: No  d: Don't ask again`, its link on
// the row between. The reader wanted `<digit>: <label>` items with `0: Dismiss` and the question right
// above them, so the row stopped being a survey (no card) and was mirrored as the live reply.
// Fixture survey-share-transcript-2.1.334, built from the binary's own component (the survey cannot
// be asked for on demand). Claude Code takes the Tab only as a keypress of its own: Yes is `y`, then
// a separate Tab.
//
// FAILS BEFORE: no survey; the reply reader mirrored the question.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { parseSessionSurvey, parseChoiceRow, surveyKeyPlan } from "@/lib/pty-survey";
import { extractLiveReply } from "@/lib/pty-reply";

const screen = parseFixtureFile(readFileSync(join(__dirname, "..", "tui-fixtures", "survey-share-transcript-2.1.334.txt"), "utf8"), "survey-share-transcript").lines;

describe("B794 - the transcript-share question of 2.1.334", () => {
  it("is a survey with three choices, the link between it and its row", () => {
    expect(parseSessionSurvey(screen)).toEqual({
      question: "Can Anthropic look at your session transcript to help us improve Claude Code?",
      choices: [
        { key: "y", label: "Yes", keys: ["y", "\t"] },
        { key: "n", label: "No" },
        { key: "d", label: "Don't ask again" },
      ],
    });
  });

  it("is never the live reply", () => {
    expect(extractLiveReply(screen)).toBe("I fixed the flaky test: the parser now waits for the whole frame before it reads the menu.");
  });

  it("Yes is y and then a Tab of its own; No and Don't ask again are one key", () => {
    const [yes, no, never] = parseSessionSurvey(screen)!.choices;
    expect(surveyKeyPlan(yes!)).toEqual([{ keys: "y", delayMs: 0 }, { keys: "\t", delayMs: 150 }]);
    expect(surveyKeyPlan(no!)).toEqual([{ keys: "n", delayMs: 0 }]);
    expect(surveyKeyPlan(never!)).toEqual([{ keys: "d", delayMs: 0 }]);
  });

  it("the rating row is read as before", () => {
    expect(parseChoiceRow("  1: Bad    2: Fine    3: Good    0: Dismiss")?.map((c) => c.key)).toEqual(["1", "2", "3", "0"]);
  });

  it("prose with a 'y:' in it is no row", () => {
    expect(parseChoiceRow("  y: yes, the file is there and n: no other copies")).toBeNull();
  });
});
