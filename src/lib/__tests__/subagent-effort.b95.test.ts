import { describe, it, expect } from "vitest";
import { effortMark } from "@/lib/subagent-row";
import { effortColumn } from "@/lib/subagent-effort";
import { deriveActiveSubagents } from "@/lib/subagent-list";

// B95 (cc-update): Claude Code 2.1.292 gave the Agent tool an `effort` parameter - the child runs at
// the effort the call asks for, which the row used to show as the parent's "(inherited)".
describe("B95 - the effort an Agent call asks for", () => {
  it("is read from the dispatch's tool input", () => {
    const live = deriveActiveSubagents([
      {
        id: "m1",
        role: "assistant",
        timestamp: 1000,
        finalized: true,
        contentBlocks: [
          { type: "tool_use", toolUseId: "tu1", toolName: "Agent", input: { description: "scan", subagent_type: "worker", effort: "High" } },
        ],
      },
    ] as never);
    expect(live[0]).toMatchObject({ id: "tu1", effort: "high" });
  });

  it("ranks after the child's own transcript and before its definition and the parent", () => {
    expect(effortMark(null, "medium", "low", "high")).toMatchObject({ word: "high", source: "dispatch" });
    expect(effortMark("max", "medium", "low", "high")).toMatchObject({ word: "max", source: "own" });
    expect(effortMark(null, "medium", null, null)).toMatchObject({ word: "medium", source: "inherited" });
  });

  it("the tooltip says it was asked for, not confirmed", () => {
    const c = effortColumn(null, "medium", "override", null, "high");
    expect(c.text).toBe("effort: high (asked)");
    expect(c.title).toMatch(/asked for by the Agent call/);
  });
});
