// @vitest-environment jsdom
//
// B856a (QA run on real Claude Code 2.1.332, C07 step 04 and C09 step 07): after the question was
// answered, Claude Code's screen read "● Answered Claude's questions: ⎿ · Which fruit? → Pear" and
// went on with the turn, while the conversation kept "Question(Fruit) ⎿ Waiting for your answer -
// the question is in the card below the conversation." with no card below, until the turn ended
// (the tool_result reaches the transcript only then). The row now follows the card: waiting while
// it is up, "Answered" once the screen took it away, the Q&A card when the tool_result lands.
//
// FAILS BEFORE: the waiting line stood with no card on screen.

import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { AskUserQuestionToolUI } from "../AskUserQuestionToolUI";
import { questionWait, QuestionWaitContext, type QuestionWait } from "@/components/conversation/pending-approval";
import { auqReduce, AUQ_INITIAL, type AuqEvent, type AuqLifecycleState } from "@/lib/auq-lifecycle";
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
  it("C07 02: the card is up - the row waits for the answer", () => {
    const s = run([{ kind: "assistant", auq: { id: ID, input: INPUT } }, { kind: "buffer-menu", menu: screenCard }]);
    expect(questionWait(s)).toEqual({ cardUp: true, answeredId: null });
    const c = row(questionWait(s));
    expect(q(c, "auq-waiting")).not.toBeNull();
    expect(q(c, "auq-answered-pending")).toBeNull();
  });

  it("C07 04: the screen took the card away, no tool_result yet - Answered, no waiting line", () => {
    const s = run([
      { kind: "assistant", auq: { id: ID, input: INPUT } },
      { kind: "buffer-menu", menu: screenCard },
      { kind: "buffer-menu", menu: null },
      { kind: "turn-result" },
    ]);
    expect(questionWait(s)).toEqual({ cardUp: false, answeredId: ID });
    const c = row(questionWait(s));
    expect(q(c, "auq-waiting")).toBeNull();
    expect(q(c, "auq-answered-pending")?.textContent).toBe("Answered");
    expect(c.textContent).not.toContain("card below");
    // the answers come with the tool_result: no "no answer" pill meanwhile
    expect(q(c, "auq-answer")).toBeNull();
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
    expect(q(c, "auq-answered-pending")).toBeNull();
  });

  it("no card and nothing proves an answer (a new turn reset it): no line pointing at a card", () => {
    const c = row({ cardUp: false, answeredId: null });
    expect(q(c, "auq-waiting")).toBeNull();
    expect(q(c, "auq-answered-pending")).toBeNull();
  });

  it("a pane that does not know (a replay, no provider) keeps the waiting line", () => {
    expect(q(row(null), "auq-waiting")).not.toBeNull();
  });

  it("a permission card on screen is not a question card", () => {
    expect(questionWait({ menu: { ...screenCard, source: "permission" }, held: null, pendingId: null }).cardUp).toBe(false);
  });
});
