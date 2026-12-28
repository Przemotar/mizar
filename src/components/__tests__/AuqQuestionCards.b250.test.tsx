// @vitest-environment jsdom
//
// B250 A5 / A8 / A14 / A18 / A19 (QA run 2026-10-19 against real Claude Code 2.1.303).
//
// A5 (C06): Claude's message read off the screen was drawn above the card although the transcript
//   already showed it - the pane carried it twice.
// A8 (C09): the review step only asked "Ready to submit your answers?" - no answers listed, the
//   tab strip lost its ticks.
// A14 (C11): leaving a question through "Chat about this" was drawn with the error dot, "You
//   chose: let's talk about it" and "no answer".
// A18 (C08): a multi-select's button said "Confirm"; Claude Code says "Submit".
// A19 (C04 / C10 / C17): "Tab to amend: in the raw terminal" on a prompt without it; "· click".

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import { buildTuiCards, type TuiCardsArgs } from "../stream-view/TuiCards";
import { AskUserQuestionToolUI } from "../claude/tools/AskUserQuestionToolUI";
import { parseAuqMenu, type AuqMenu } from "@/lib/pty-auq";
import type { AuqLifecycleState } from "@/lib/auq-lifecycle";
import { readFileSync } from "node:fs";
import { join } from "node:path";

afterEach(cleanup);

const noop = () => {};

const REVIEW: AuqMenu = {
  header: "Ready to submit your answers?",
  options: [
    { index: 1, label: "Submit answers", selected: true },
    { index: 2, label: "Cancel", selected: false },
    { index: 3, label: "Chat about this", selected: false },
  ],
  tabTitles: ["Size", "Shape"],
  multiSelect: false,
  review: [
    { question: "Which size?", answer: "Large" },
    { question: "Which shape?", answer: "Square" },
  ],
};

describe("A8 - the review step lists what will be submitted", () => {
  it("each question with its answer, every tab ticked, Submit the current tab", () => {
    const { container } = render(<PtyAuqPrompt menu={REVIEW} onSelect={noop} onSubmitText={noop} onSubmit={noop} />);
    const list = screen.getByTestId("pty-auq-review");
    expect(list.textContent).toContain("Which size?");
    expect(list.textContent).toContain("Large");
    expect(list.textContent).toContain("Which shape?");
    expect(list.textContent).toContain("Square");
    expect([...list.querySelectorAll("li b")].map((b) => b.textContent)).toEqual(["Large", "Square"]);
    const tabs = [...container.querySelectorAll("[data-testid='pty-auq-tabs'] > *")];
    expect(tabs.map((t) => t.textContent)).toEqual(["Size", "Shape", "Submit"]);
    expect(tabs.map((t) => t.getAttribute("data-answered"))).toEqual(["1", "1", "0"]);
    expect(tabs.map((t) => t.getAttribute("data-current"))).toEqual(["0", "0", "1"]);
  });

  it("without the terminal's list, the answers the card sent are listed", () => {
    const q1: AuqMenu = {
      header: "Which size?",
      options: [
        { index: 1, label: "Small", selected: true },
        { index: 2, label: "Large", selected: false },
      ],
      tabTitles: ["Size", "Shape"],
      tabIndex: 0,
      multiSelect: false,
    };
    const { rerender } = render(<PtyAuqPrompt menu={q1} onSelect={noop} onSubmitText={noop} onSubmit={noop} />);
    screen.getByText("Large").closest("button")!.click();
    const { review: _drop, ...bare } = REVIEW;
    rerender(<PtyAuqPrompt menu={bare} onSelect={noop} onSubmitText={noop} onSubmit={noop} />);
    expect(screen.getByTestId("pty-auq-review").textContent).toContain("Which size?Large");
  });
});

describe("A18 - a multi-select sends with Submit", () => {
  it("the one button says Submit (Next question → while more follow)", () => {
    const ms: AuqMenu = {
      header: "Which colours?",
      options: [
        { index: 1, label: "Red", selected: true, checked: true },
        { index: 2, label: "Blue", selected: false, checked: false },
      ],
      tabTitles: null,
      multiSelect: true,
    };
    render(<PtyAuqPrompt menu={ms} onSelect={noop} onSubmitText={noop} onSubmit={noop} />);
    expect(screen.getByRole("button", { name: "Submit" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });
});

describe("A19 - Tab to amend only where Claude Code offers it", () => {
  const perm = (amend: boolean): AuqMenu => ({
    header: "Do you want to proceed?",
    options: [
      { index: 1, label: "Yes", selected: true },
      { index: 2, label: "No", selected: false },
    ],
    tabTitles: null,
    multiSelect: false,
    source: "permission",
    permission: { tool: "Bash command", agent: null, command: "ls", description: null, reason: null, ...(amend ? { amend } : {}) },
  });

  it("2.1.303's Bash prompt (no Tab to amend) gets no amend hint", () => {
    render(<PtyAuqPrompt menu={perm(false)} onSelect={noop} onSubmitText={noop} onSubmit={noop} />);
    expect(document.body.textContent).not.toContain("Tab to amend");
  });

  // B585 (15) (readers audit, QA C03 / C04 / C17): the card cannot amend, so no prompt gets the
  // hint; Claude Code's key hints leave the option labels.
  it("a prompt that offers it gets no amend hint either; '(shift+tab)' leaves the label", () => {
    const write = parseAuqMenu(
      readFileSync(join(__dirname, "..", "..", "lib", "tui-fixtures", "permission-write-tall-2.1.329.txt"), "utf8")
        .split("\n---\n")[1]!
        .split("\n"),
    )!;
    expect(write.permission?.amend).toBe(true);
    render(<PtyAuqPrompt menu={write} onSelect={noop} onSubmitText={noop} onSubmit={noop} />);
    expect(document.body.textContent).not.toContain("Tab to amend");
    expect(write.options[1]!.label).toBe(
      "Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session",
    );
  });
});

describe("A5 - the screen's message is drawn once", () => {
  const MESSAGE =
    "I started two general-purpose subagents in parallel. One runs echo one > one.txt and the other runs echo two > two.txt.\nThey're still running.";
  const menu: AuqMenu = {
    header: "Which fruit?",
    options: [
      { index: 1, label: "Apple", selected: true },
      { index: 2, label: "Chat about this", selected: false },
    ],
    tabTitles: null,
    multiSelect: false,
    pendingText: MESSAGE,
  };
  const cards = (transcriptText: string) =>
    buildTuiCards({
      sessionId: "s1",
      auq: { transcriptMenus: [] } as unknown as AuqLifecycleState,
      ptyMenu: menu,
      pluginTui: null,
      usageTui: null,
      auqDriving: false,
      auqNotice: null,
      setAuqDriving: noop,
      setAuqNotice: noop,
      auqDrivingRef: { current: false },
      screenMenuRef: { current: menu },
      transcriptText,
    } as TuiCardsArgs).auqCard;

  it("a message the transcript already holds is not drawn again, above or inside the card", () => {
    render(
      <>
        {cards(
          "I started two general-purpose subagents in parallel. One runs `echo one > one.txt` and the other runs `echo two > two.txt`. They're still running.",
        )}
      </>,
    );
    expect(screen.queryByTestId("pty-auq-pending-row")).toBeNull();
    expect(screen.queryByTestId("pty-auq-pending-text")).toBeNull();
  });

  it("a message the transcript does not hold yet is still drawn above the card", () => {
    render(<>{cards("")}</>);
    expect(screen.getByTestId("pty-auq-pending-row")).toBeTruthy();
  });
});

describe("A14 / A19 - a question left to chat, and the record's options button", () => {
  const INPUT = {
    questions: [
      { question: "Which tools?", header: "Tools", multiSelect: true, options: [{ label: "Hammer" }, { label: "Saw" }, { label: "Drill" }] },
    ],
  };
  const CHAT =
    "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\nThe user wants to clarify these questions.";

  it("C11: a neutral dot and ONE sentence (B585 21: no 'moved to chat' chip, no 'Show details')", () => {
    const { container } = render(<AskUserQuestionToolUI input={INPUT} result={{ content: CHAT, isError: true }} />);
    expect(container.textContent).toContain("Left the question to chat");
    expect(container.textContent).not.toContain("let's talk about it");
    expect(container.textContent).not.toContain("no answer");
    expect(container.textContent).not.toContain("moved to chat");
    expect(container.textContent).not.toContain("Show details");
    expect(screen.queryByTestId("auq-answer")).toBeNull();
    const dot = container.querySelector("[data-testid='tool-header'] span") as HTMLElement;
    expect(dot.style.color).not.toBe("var(--lc-error)");
  });

  it("C10: the record's button says what it does, not 'click'", () => {
    const { container } = render(
      <AskUserQuestionToolUI
        input={INPUT}
        result={{ content: "", isError: false, meta: { answers: { "Which tools?": "Banana split" } } }}
      />,
    );
    expect(container.textContent).not.toContain("click");
    expect(container.textContent).toContain("show 3 options");
  });
});
