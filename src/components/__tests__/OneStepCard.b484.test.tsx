// @vitest-environment jsdom
//
// B484 (owner 2026-11-08: "'Loaded skill' is needlessly there twice - how should it look?"; the maintainer's pick:
// as recommended): a run of ONE action was a card (T1759) whose header said the step's words again
// above the step row. A one-step card is now its row alone; while the step runs, the row carries the
// gloss the header had. Two or more steps keep the card and its summary.

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { NewActionGroup } from "@/components/conversation/NewConversation";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import type { GroupItem } from "@/lib/action-grouping";

afterEach(cleanup);

const inPane = (node: React.ReactNode) => <PaneSessionContext.Provider value="pane-b484">{node}</PaneSessionContext.Provider>;
const skill = (id: string, done: boolean): GroupItem => ({
  kind: "tool",
  msgId: "m",
  block: {
    type: "tool_use",
    toolUseId: id,
    toolName: "Skill",
    input: { skill: "gamma:end" },
    ...(done ? { result: { content: "Launching skill: gamma:end", isError: false } } : {}),
  },
} as GroupItem);

describe("B484 - a one-step card is its row", () => {
  it("a finished single step: one row, no header repeating it", () => {
    render(inPane(<NewActionGroup items={[skill("s1", true)]} settled />));
    expect(screen.queryByTestId("nc-group-header")).toBeNull();
    const rows = screen.getAllByTestId("nc-action-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("gamma:end");
    expect(screen.getByTestId("nc-group").getAttribute("data-single")).toBe("true");
    expect(document.body.textContent!.match(/gamma:end/g)).toHaveLength(1);
  });

  it("a running single step keeps the 'in progress' gloss on its row", () => {
    render(inPane(<NewActionGroup items={[skill("s2", false)]} />));
    expect(screen.queryByTestId("nc-group-header")).toBeNull();
    expect(screen.getByTestId("nc-action-row").querySelector(".lc-nc-ghshim")).not.toBeNull();
  });

  it("two steps keep the card with its summary header", () => {
    render(inPane(<NewActionGroup items={[skill("s3", true), skill("s4", true)]} />));
    expect(screen.getByTestId("nc-group-header")).toBeTruthy();
    expect(screen.getByTestId("nc-group").getAttribute("data-single")).toBeNull();
  });
});
