// The verb a tool row leads with - moved with `verbForTool` out of the Classic `ActionGroup`
// (Classic's rendering code went 2026-10-05). The assertions are the ones the Classic helper tests
// pinned: ActionGroup.helpers (s702), NamelessToolRow (s845, L15 point 8b) and SkillRowName (s839).

import { describe, it, expect } from "vitest";
import { verbForTool } from "../action-labels";

describe("verbForTool", () => {
  it("maps tools to a past-tense verb", () => {
    expect(verbForTool("Write")).toBe("Created");
    expect(verbForTool("Edit")).toBe("Edited");
    expect(verbForTool("NotebookEdit")).toBe("Edited");
    expect(verbForTool("Read")).toBe("Read");
    expect(verbForTool("Bash")).toBe("Ran");
    expect(verbForTool("Grep")).toBe("Searched");
  });

  it("s839 obs 11: a Skill call has its own verb; L15: the question says Question", () => {
    expect(verbForTool("Skill")).toBe("Skill");
    expect(verbForTool("AskUserQuestion")).toBe("Question");
  });

  it("L15 point 8b / T1759: an unknown tool reads as its own name, never 'Used'", () => {
    expect(verbForTool("Mcp__weather__forecast")).toBe("Mcp__weather__forecast");
    expect(verbForTool("BashOutput")).toBe("BashOutput");
  });

  it("a block with no name at all still says so", () => {
    expect(verbForTool("")).toBe("unknown tool (tool_use)");
    expect(verbForTool("   ")).toBe("unknown tool (tool_use)");
  });
});
