// @vitest-environment jsdom
//
// B786 (Mac QA C15 on Claude Code 2.1.334, two judges): an approved plan left no trace - the pane folded
// ExitPlanMode into a step row ("Saved the plan · EnterPlanMode · ExitPlanMode") while Claude Code drew
// "Approved Claude's plan", where it was saved and the plan. Records MEASURED in qa-run C15's transcript:
// EnterPlanMode {} -> "Entered plan mode. ..."; ExitPlanMode { plan, planFilePath } -> "User has
// approved your plan. You can now start coding. ...".
//
// FAILS BEFORE: ExitPlanMode was a step of the group, its plan nowhere on screen.
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { groupActions } from "@/lib/action-grouping";
import type { RenderedMessage } from "@/lib/claude-session";
import { PlanToolUI, planOutcome } from "@/components/claude/tools/PlanToolUI";
import { ToolWidget } from "@/components/claude/ToolWidget";
import { rowTitle } from "@/lib/conversation-new";

const enter = { type: "tool_use" as const, toolUseId: "e1", toolName: "EnterPlanMode", input: {}, result: { content: "Entered plan mode. You should now focus on exploring the codebase and designing an implementation approach.", isError: false } };
const PLAN = "1. Create plan-out.txt containing the word done.\n";
const FILE = "/home/u/.claude/plans/humble-snacking-creek-of-4f80.md";
const exit = { type: "tool_use" as const, toolUseId: "x1", toolName: "ExitPlanMode", input: { plan: PLAN, planFilePath: FILE }, result: { content: "User has approved your plan. You can now start coding. Start with updating your todo list if applicable", isError: false } };
const msgs = [{ id: "m1", role: "assistant", contentBlocks: [enter, exit], timestamp: 1, finalized: true }] as RenderedMessage[];

beforeEach(() => cleanup());

describe("B786 - a plan is shown as Claude Code shows it", () => {
  it("leaves the step group: EnterPlanMode is a step, ExitPlanMode a block of its own", () => {
    const units = groupActions(msgs);
    expect(units.map((u) => (u.kind === "block" && u.block.type === "tool_use" ? u.block.toolName : u.kind))).toEqual(["group", "ExitPlanMode"]);
  });

  it("EnterPlanMode's step reads as Claude Code says it", () => {
    expect(rowTitle(enter as never, { awaitingApproval: false }).verb).toBe("Entered plan mode");
  });

  it("approved: the title, where it was saved, the plan", () => {
    render(<ToolWidget block={exit as never} />);
    expect(screen.getByTestId("plan-tool-title").textContent).toBe("Approved Claude's plan");
    expect(screen.getByTestId("plan-tool-file").textContent).toBe(`Plan saved to: ${FILE}`);
    expect(screen.getByTestId("plan-tool-plan").textContent).toContain("Create plan-out.txt containing the word done.");
  });

  it("turned down: his words; still waiting: no result yet", () => {
    expect(planOutcome({ content: "The user doesn't want to proceed with this tool use. ... To tell you how to proceed, the user said:\nSplit it in two steps.", isError: true })).toEqual({ outcome: "declined", feedback: "Split it in two steps." });
    expect(planOutcome(undefined)).toEqual({ outcome: "waiting", feedback: null });
    render(<PlanToolUI input={{ plan: PLAN }} />);
    expect(screen.getByTestId("plan-tool-title").textContent).toBe("Plan ready for your approval");
  });
});
