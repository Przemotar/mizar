// Test-net for the tool -> icon mapping (one lucide set, T1843 visual audit H1). Pins a few
// representative icons + the aliasing (Edit/NotebookEdit share, Web* share) + the default fallback.

import { describe, it, expect } from "vitest";
import { Bot, FilePlus, FileText, Puzzle, Search, Terminal, Wrench } from "lucide-react";
import { toolIconComponent } from "../../ui/icons";

describe("toolIconComponent", () => {
  it("maps known tools to their icon", () => {
    expect(toolIconComponent("Read")).toBe(FileText);
    expect(toolIconComponent("Write")).toBe(FilePlus);
    expect(toolIconComponent("Bash")).toBe(Terminal);
    expect(toolIconComponent("Grep")).toBe(Search);
    expect(toolIconComponent("Task")).toBe(Bot);
    expect(toolIconComponent("Skill")).toBe(Puzzle);
  });
  it("shares an icon across aliased tools", () => {
    expect(toolIconComponent("NotebookEdit")).toBe(toolIconComponent("Edit"));
    expect(toolIconComponent("PowerShell")).toBe(toolIconComponent("Bash"));
    expect(toolIconComponent("WebSearch")).toBe(toolIconComponent("WebFetch"));
    expect(toolIconComponent("ExitPlanMode")).toBe(toolIconComponent("EnterPlanMode"));
  });
  it("falls back to a generic wrench for an unknown tool", () => {
    expect(toolIconComponent("SomeMcpTool")).toBe(Wrench);
    expect(toolIconComponent("")).toBe(Wrench);
  });
});
