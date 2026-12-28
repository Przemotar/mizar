// @vitest-environment jsdom
//
// B856a (QA run on real Claude Code 2.1.332, C07 step 04 and C09 step 07): after the question was
// answered, Claude Code's screen read "● Answered Claude's questions: ⎿ · Which fruit? → Pear" and
// went on with the turn, while the conversation kept "Question(Fruit) ⎿ Waiting for your answer -
// the question is in the card below the conversation." with no card below, until the turn ended
// (the tool_result reaches the transcript only then). The row follows the card: nothing while it is up,
// the answer given in this window once the screen took it away, the record's own when the result lands.
//
// FAILS BEFORE: the waiting line stood with no card on screen.

import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { AskUserQuestionToolUI } from "../AskUserQuestionToolUI";
import { questionWait, QuestionWaitContext, type QuestionWait } from "@/components/conversation/pending-approval";
import { auqReduce, AUQ_INITIAL, type AuqEvent, type AuqLifecycleState } from "@/lib/auq-lifecycle";
import { noteAnswer } from "@/lib/answer-lands";
import type { AuqMenu } from "@/lib/pty-auq";

// C07's question, as the prompt asked Claude Code to call it.
const INPUT = {
  questions: [
    {
      question: "Which fruit?",
      header: "Fruit",
      multiSelect: false,
      options: [{ label: "Apple", description: "red" }, { label: "Pear", description: "green" }],
    },
  ],
};
const ID = "toolu_c07";
const screenCard: AuqMenu = {
  header: "Which fruit?",
  options: [
    { index: 1, label: "Apple", desc: "red", selected: true },
    { index: 2, label: "Pear", desc: "green", selected: false },
  ],
  tabTitles: null,
  multiSelect: false,
};
const run = (events: AuqEvent[], from: AuqLifecycleState = AUQ_INITIAL) => events.reduce(auqReduce, from);

function row(wait: QuestionWait | null, result?: { content: string; isError: boolean; meta?: Record<string, unknown> }) {
  return render(
    <QuestionWaitContext.Provider value={wait}>
      <AskUserQuestionToolUI input={INPUT} result={result} toolUseId={ID} />
    </QuestionWaitContext.Provider>,
  ).container;
}
const q = (c: HTMLElement, id: string) => c.querySelector(`[data-testid='${id}']`);

describe("B856a - the question row follows its card", () => {
  it("C07 02: the card is up - nothing beside it", () => {
    const s = run([{ kind: "assistant", auq: { id: ID, input: INPUT } }, { kind: "buffer-menu", menu: screenCard }]);
    expect(questionWait(s)).toEqual({ cardUp: true, answeredId: null });
    expect(row(questionWait(s)).innerHTML).toBe("");
  });

  it("C07 04: the screen took the card away, no tool_result yet - the answer picked here, else 'Answered'", () => {
    const s = run([
      { kind: "assistant", auq: { id: ID, input: INPUT } },
      { kind: "buffer-menu", menu: screenCard },
      { kind: "buffer-menu", menu: null },
      { kind: "turn-result" },
    ]);
    expect(questionWait(s)).toEqual({ cardUp: false, answeredId: ID });
    expect(q(row(questionWait(s)), "auq-answer")?.textContent).toBe("Answered"); // given in the terminal
    noteAnswer("Which fruit?", "Pear");
    expect(q(row(questionWait(s)), "auq-answer")?.textContent).toBe("Pear");
  });

  it("B763 order (the record lands after the answer): Answered at once", () => {
    const s = run([
      { kind: "buffer-menu", menu: screenCard },
      { kind: "hold-release" },
      { kind: "buffer-menu", menu: null },
      { kind: "assistant", auq: { id: ID, input: INPUT } },
    ]);
    expect(questionWait(s)).toEqual({ cardUp: false, answeredId: ID });
  });

  it("C07 05: the tool_result lands - the Q&A card with his answer", () => {
    const s = run([{ kind: "assistant", auq: { id: ID, input: INPUT } }, { kind: "tool-results", ids: [ID] }]);
    expect(questionWait(s)).toEqual({ cardUp: false, answeredId: null });
    const c = row(questionWait(s), {
      content: 'User has answered your questions: "Which fruit?"="Pear".',
      isError: false,
      meta: { questions: INPUT.questions, answers: { "Which fruit?": "Pear" }, annotations: {} },
    });
    expect(q(c, "auq-answer")?.textContent).toBe("Pear");
  });

  it("no card and nothing proves an answer (a new turn reset it): no line pointing at a card", () => {
    expect(row({ cardUp: false, answeredId: null }).innerHTML).toBe("");
  });

  it("a permission card on screen is not a question card", () => {
    expect(questionWait({ menu: { ...screenCard, source: "permission" }, held: null, pendingId: null }).cardUp).toBe(false);
  });
});
