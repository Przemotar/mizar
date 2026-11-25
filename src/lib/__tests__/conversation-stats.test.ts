import { describe, it, expect } from "vitest";
import {
  computeConversationStats,
  formatDuration,
  statsToMarkdown,
} from "../conversation-stats";
import type { RenderedMessage, RenderedBlock } from "../claude-session";

function msg(role: RenderedMessage["role"], blocks: RenderedBlock[], ts: number): RenderedMessage {
  return { id: `${role}-${ts}`, role, contentBlocks: blocks, timestamp: ts, finalized: true };
}
const tool = (name: string): RenderedBlock => ({ type: "tool_use", toolName: name, toolUseId: `${name}-${Math.random()}`, input: {} });

describe("computeConversationStats", () => {
  it("counts roles, tools, thinking and duration", () => {
    const stats = computeConversationStats([
      msg("user", [{ type: "text", text: "go" }], 1000),
      msg("assistant", [{ type: "thinking", thinking: "hmm" }, tool("Bash"), tool("Bash"), tool("Read")], 4000),
    ]);
    expect(stats.messageCount).toBe(2);
    expect(stats.byRole).toEqual({ user: 1, assistant: 1, system: 0 });
    expect(stats.toolUsage).toEqual({ Bash: 2, Read: 1 });
    expect(stats.totalToolCalls).toBe(3);
    expect(stats.thinkingBlocks).toBe(1);
    expect(stats.durationMs).toBe(3000);
  });

  it("returns null duration for fewer than two messages", () => {
    expect(computeConversationStats([]).durationMs).toBeNull();
    expect(computeConversationStats([msg("user", [], 5)]).durationMs).toBeNull();
  });

  // Merged from the duplicate flat copy (s702, #30): the only DEFENSIVE case in the pair. Everything
  // else pins happy-path arithmetic; this one pins that an out-of-order timestamp cannot produce a
  // NEGATIVE duration (a stat that renders "-2 min" is worse than no stat).
  it("never returns a negative duration when timestamps arrive out of order", () => {
    const stats = computeConversationStats([
      msg("assistant", [{ type: "text", text: "a" }], 9000),
      msg("assistant", [{ type: "text", text: "b" }], 3000),
    ]);
    expect(stats.durationMs).toBe(6000);
  });
});

describe("formatDuration", () => {
  it("formats seconds, minutes, hours", () => {
    expect(formatDuration(45_000)).toBe("45 s");
    expect(formatDuration(3 * 60_000)).toBe("3 min");
    expect(formatDuration(72 * 60_000)).toBe("1 h 12 min");
    expect(formatDuration(120 * 60_000)).toBe("2 h");
  });
});

describe("statsToMarkdown", () => {
  const stats = computeConversationStats([
    msg("user", [{ type: "text", text: "a" }], 0),
    msg("assistant", [{ type: "thinking", thinking: "t" }, tool("Bash"), tool("Edit"), tool("Edit")], 30_000),
  ]);

  it("includes a heading + role counts + sorted tool breakdown", () => {
    const md = statsToMarkdown(stats);
    expect(md).toContain("## Session summary");
    expect(md).toContain("🧑 1 · 🤖 1");
    // Edit (2) sorted before Bash (1)
    expect(md).toMatch(/Edit×2, Bash×1/);
    expect(md).toContain("Thinking blocks: 1");
  });

  it("omits tool + thinking lines when excluded", () => {
    const md = statsToMarkdown(stats, { includeTools: false, includeThinking: false });
    expect(md).not.toContain("Tool calls");
    expect(md).not.toContain("Thinking blocks");
    // never leaks the literal "Thinking" heading (avoids export-test collision)
    expect(md).not.toContain("Thinking:");
  });
});
