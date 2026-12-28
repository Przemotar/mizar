// @vitest-environment jsdom
//
// s837 point 1 (owner smoke) + the absorbed point 6 of the s836 live-preview card.
//
// What he saw: an answered AskUserQuestion rendered as a generic "Used" row with the tool's name -
// neither the question nor his own answer on screen - and a Skill call likewise buried under a
// "🧩 Used" fold. The rule this locks in: the inline tools (Skill, AskUserQuestion, ToolSearch,
// ListAgents) are never collected into an action group and never swallowed by an older turn's
// fold, and the answered question renders question + chosen answer with the options a click away.
// SendMessage / Agent keep their DispatchFold (round 3, point R).

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { AskUserQuestionToolUI } from "@/components/claude/tools/AskUserQuestionToolUI";
import { InlineToolChip } from "@/components/claude/tools/InlineToolChip";

afterEach(cleanup);

describe("s837 point 1 — the answered question card", () => {
  const input = {
    questions: [
      {
        question: "Where do we start?",
        header: "Start",
        options: [
          { label: "Harness", description: "launcher batch 1" },
          { label: "Docs", description: "release notes" },
        ],
      },
    ],
  };
  const result = {
    content: "done",
    isError: false,
    meta: { answers: { "Where do we start?": "Harness" } },
  };

  it("shows the question and the chosen answer, never a bare 'Used'", () => {
    render(<AskUserQuestionToolUI input={input} result={result} />);
    expect(screen.getByText("Where do we start?")).toBeTruthy();
    expect(screen.getByTestId("auq-answer").textContent).toContain("Harness");
    expect(screen.queryByText("Used")).toBeNull();
  });

  it("the options button opens the full option list with descriptions", () => {
    render(<AskUserQuestionToolUI input={input} result={result} />);
    expect(screen.queryByTestId("auq-options")).toBeNull();
    fireEvent.click(screen.getByTestId("auq-card-header"));
    const options = screen.getByTestId("auq-options");
    expect(options.textContent).toContain("launcher batch 1");
    expect(options.textContent).toContain("release notes");
  });

  it("two questions render two cards", () => {
    const two = {
      questions: [
        { question: "Q1", header: "A", options: [] },
        { question: "Q2", header: "B", options: [] },
      ],
    };
    render(
      <AskUserQuestionToolUI
        input={two}
        result={{ content: "", isError: false, meta: { answers: { Q1: "yes", Q2: "no" } } }}
      />,
    );
    expect(screen.getAllByTestId("auq-question-card")).toHaveLength(2);
  });
});

describe("s837 point 1 — the ToolSearch / ListAgents chip", () => {
  it("names the query and the tools the search returned", () => {
    render(
      <InlineToolChip
        toolName="ToolSearch"
        input={{ query: "select:Monitor" }}
        result={{
          content: [{ type: "tool_reference", tool_name: "Monitor" }],
          isError: false,
        }}
      />,
    );
    const chip = screen.getByTestId("inline-tool-chip");
    expect(chip.textContent).toContain("ToolSearch");
    expect(chip.textContent).toContain("select:Monitor");
    expect(chip.textContent).toContain("Monitor");
  });

  it("prints no count when the result carried no tool references", () => {
    render(<InlineToolChip toolName="ListAgents" input={{}} result={{ content: "prose", isError: false }} />);
    const chip = screen.getByTestId("inline-tool-chip");
    expect(chip.textContent).toBe("ListAgents");
  });
});
