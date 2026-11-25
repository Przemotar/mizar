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

  // V1-b (s849, audit F8): an OPEN question is answered in the composer's card; the transcript row
  // is one waiting line - no second copy of the question, no check mark before an answer exists.
  it("a pending question (no result yet) renders one waiting line, not an answer row", () => {
    const { container } = render(<AskUserQuestionToolUI input={INPUT} />);
    expect(container.querySelectorAll("[data-testid='auq-answer']")).toHaveLength(0);
    expect(container.querySelector("[data-testid='auq-waiting']")).not.toBeNull();
    expect(container.textContent).not.toContain("no answer");
    expect(container.textContent).not.toContain("\u2713");
    // The check mark is a lucide icon since audit M3 (s850): the text check alone proves nothing.
    expect(container.querySelector("[aria-label='answered']")).toBeNull();
  });

  // T1759 (owner's pick s845 10:08, design nr 1): an ANSWERED call has no tool header at all - it
  // is his own words, and it renders as the Q&A card. One card per question of a multi-question
  // call, each carrying its own header in the eyebrow.
  it("answered: one Q&A card per question, no tool header above them", () => {
    const many = render(
      <AskUserQuestionToolUI input={INPUT} result={{ content: "", isError: false, meta: META }} />,
    );
    expect(many.container.querySelectorAll("[data-testid=\"auq-question-card\"]")).toHaveLength(2);
    expect(many.container.textContent).not.toContain("(2 questions)");
    expect(many.container.textContent).toContain("Navigation");
    many.unmount();
  });

  it("running: the header is still what says what is happening", () => {
    const running = render(<AskUserQuestionToolUI input={INPUT} />);
    expect(running.container.textContent).toContain("(2 questions)");
  });

  // T1770 F1 (s846 10:44): "Chat about this" rejects the tool use - CC's own tool-rejection text
  // must not print as a raw red error block.
  it("a rejected AskUserQuestion ('Chat about this') renders one neutral line, not the red error block", () => {
    const rejectionText =
      "Error: The user doesn't want to proceed with this tool use. The tool use was rejected " +
      "(eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to " +
      "proceed, the user said:\nThe user wants to clarify these questions.";
    const { container, getByText } = render(
      <AskUserQuestionToolUI input={INPUT} result={{ content: rejectionText, isError: true }} />,
    );
    expect(container.querySelector("[data-testid='auq-chat-about-this']")).toBeTruthy();
    expect(getByText("Left the question to chat")).toBeTruthy();
    // The raw text is present but collapsed, not shown as the red block.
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
    expect(container.textContent).toContain("You declined the question");
    expect(container.textContent).not.toContain("let's talk about it");
  });

  it("isChatAboutThisRejection detects both trigger phrases", () => {
    expect(isChatAboutThisRejection("The user doesn't want to proceed with this")).toBe(true);
    expect(isChatAboutThisRejection("...wants to clarify these questions...")).toBe(true);
    expect(isChatAboutThisRejection("Some other tool error")).toBe(false);
  });
});
