// @vitest-environment jsdom
//
// s836 pt.1 — the answered AskUserQuestion renders as question -> chosen answer, the way the
// terminal shows it. The payloads below are REAL records copied from ~/.claude/projects/*/*.jsonl
// (a 2-question single-select round and a round whose third question was multi-select), because the
// whole class of bug this closes came from inferring shapes instead of reading them.

import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { AskUserQuestionToolUI, answeredQuestions, isChatAboutThisRejection } from "../AskUserQuestionToolUI";

const INPUT = {
  questions: [
    {
      question: "Navigating to a subagent — which variant?",
      header: "Navigation",
      multiSelect: false,
      options: [{ label: "In the pane + a 'new window' button (Recommended)" }, { label: "A separate window" }],
    },
    {
      question: "What should the agent row in the strip show (before you enter it)?",
      header: "Row",
      multiSelect: true,
      options: [{ label: "What Claude Code shows: type - task - time - tokens" }],
    },
  ],
};

const META = {
  questions: INPUT.questions,
  answers: {
    "Navigating to a subagent — which variant?": "In the pane + a 'new window' button (Recommended)",
    "What should the agent row in the strip show (before you enter it)?":
      '"What Claude Code shows: type - task - time - tokens", "The last line of what the agent is doing right now"',
  },
  annotations: {},
};

describe("answeredQuestions", () => {
  it("pairs each asked question with its answer (the map is keyed by question TEXT)", () => {
    const rows = answeredQuestions(INPUT, META);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.answer).toBe("In the pane + a 'new window' button (Recommended)");
    expect(rows[1]!.answer).toContain("The last line");
  });

  it("a question with no answer stays visible rather than disappearing", () => {
    const rows = answeredQuestions(INPUT, { ...META, answers: {} });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.answer === null)).toBe(true);
  });

  it("falls back to the result's own question list when the input was not captured", () => {
    expect(answeredQuestions({}, META)).toHaveLength(2);
    expect(answeredQuestions({}, undefined)).toEqual([]);
  });
});

describe("AskUserQuestionToolUI", () => {
  it("renders every question with its chosen answer", () => {
    const { container } = render(
      <AskUserQuestionToolUI input={INPUT} result={{ content: "ok", isError: false, meta: META }} />,
    );
    expect(container.textContent).toContain("Navigating to a subagent");
    const answers = [...container.querySelectorAll("[data-testid='auq-answer']")];
    expect(answers).toHaveLength(2);
    expect(answers[0]!.textContent).toContain("In the pane + a");
    expect(answers[1]!.textContent).toContain("The last line");
  });

  it("an open question draws nothing here: its card stands right below", () => {
    expect(render(<AskUserQuestionToolUI input={INPUT} />).container.innerHTML).toBe("");
  });

  // an answered call is the user's own words: one card per question, no tool header
  it("answered: one Q&A card per question, no tool header above them", () => {
    const many = render(
      <AskUserQuestionToolUI input={INPUT} result={{ content: "", isError: false, meta: META }} />,
    );
    expect(many.container.querySelectorAll("[data-testid=\"auq-question-card\"]")).toHaveLength(2);
    expect(many.container.textContent).not.toContain("(2 questions)");
    many.unmount();
  });

  // T1770 F1 (s846 10:44): "Chat about this" rejects the tool use - CC's own tool-rejection text
  // must not print as a raw red error block.
  it("a rejected AskUserQuestion ('Chat about this') keeps the question, not the red error block", () => {
    const rejectionText =
      "Error: The user doesn't want to proceed with this tool use. The tool use was rejected " +
      "(eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to " +
      "proceed, the user said:\nThe user wants to clarify these questions.";
    const { container } = render(
      <AskUserQuestionToolUI input={INPUT} result={{ content: rejectionText, isError: true }} />,
    );
    expect(container.textContent).toContain("Left to chat");
    expect(container.textContent).not.toContain("Error: The user doesn't want to proceed");
  });

  // B42 (owner report 2026-10-01): a DECLINED question (Esc, or Enter on the empty "Type something"
  // field) said "You chose: let's talk about it" - the owner never chose that.
  it("a declined AskUserQuestion says it was declined, not 'let's talk about it'", () => {
    const declined =
      "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a " +
      "file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the " +
      "user to tell you how to proceed.";
    const { container } = render(
      <AskUserQuestionToolUI input={INPUT} result={{ content: declined, isError: true }} />,
    );
    expect(container.querySelector("[data-testid='auq-answer']")!.textContent).toBe("Declined");
    expect(container.textContent).not.toContain("let's talk about it");
  });

  it("the words he declined it with are said", () => {
    const said = "The user doesn't want to proceed with this tool use. To tell you how to proceed, the user said:\nask me tomorrow";
    const { container } = render(<AskUserQuestionToolUI input={INPUT} result={{ content: said, isError: true }} />);
    expect(container.querySelector("[data-testid='auq-answer']")!.textContent).toBe("Declined: ask me tomorrow");
  });

  it("isChatAboutThisRejection detects both trigger phrases", () => {
    expect(isChatAboutThisRejection("The user doesn't want to proceed with this")).toBe(true);
    expect(isChatAboutThisRejection("...wants to clarify these questions...")).toBe(true);
    expect(isChatAboutThisRejection("Some other tool error")).toBe(false);
  });
});
