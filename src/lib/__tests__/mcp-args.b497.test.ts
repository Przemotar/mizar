// B497 (report 2026-11-08-2228): an MCP call shows its arguments as Claude Code prints them.
import { describe, expect, it } from "vitest";
import { rowTitle, isMcpTool, mcpArgs, type ToolBlock } from "@/lib/conversation-new";

const input = { kind: "close", id: "O0171", how: "done", note: "A duplicate\nof O0170", n: 24, ok: false };

describe("B497 MCP arguments", () => {
  it("key: JSON value, in Claude Code's order and form", () => {
    expect(mcpArgs(input)).toBe('kind: "close", id: "O0171", how: "done", note: "A duplicate\\nof O0170", n: 24, ok: false');
    expect(mcpArgs({ a: [1, 2], b: { c: null } }, "\n")).toBe("a: [1,2]\nb: {\"c\":null}");
  });

  it("the row names server and tool, then every argument; the tooltip has one per line", () => {
    const block = { type: "tool_use", id: "t1", toolName: "mcp__alpha__record", input } as unknown as ToolBlock;
    const t = rowTitle(block);
    expect(t.verb).toBe("alpha · record");
    expect(t.name).toBe(mcpArgs(input));
    expect(t.full.split("\n")).toHaveLength(6);
  });

  it("only mcp__<server>__<tool> is an MCP tool", () => {
    expect(isMcpTool("mcp__alpha__record")).toBe(true);
    expect(isMcpTool("Bash")).toBe(false);
    expect(isMcpTool("mcp__alpha")).toBe(false);
  });
});
