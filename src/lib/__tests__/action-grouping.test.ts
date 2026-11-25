import { describe, it, expect } from "vitest";
import {
  categorizeToolForCount,
  buildSemanticHeader,
  computeEditDiffStats,
  aggregateGroupDiffStats,
  groupActions,
  computeUnitKeys,
  type GroupItem,
  type RenderUnit,
} from "../action-grouping";
import type { RenderedMessage, RenderedBlock } from "../claude-session";

// --- builders ---
let ts = 0;
function asst(blocks: RenderedBlock[], id = `a${ts}`): RenderedMessage {
  return { id, role: "assistant", contentBlocks: blocks, timestamp: ts++, finalized: true };
}
function user(text: string, id = `u${ts}`): RenderedMessage {
  return { id, role: "user", contentBlocks: [{ type: "text", text }], timestamp: ts++, finalized: true };
}
function tool(toolName: string, toolUseId: string, input: Record<string, unknown> = {}): RenderedBlock {
  return { type: "tool_use", toolName, toolUseId, input };
}
function toolItem(toolName: string, id = "t"): GroupItem {
  return { kind: "tool", msgId: "m", block: tool(toolName, id) as Extract<RenderedBlock, { type: "tool_use" }> };
}

describe("categorizeToolForCount", () => {
  it("maps known tools to categories", () => {
    expect(categorizeToolForCount("Write")).toBe("create");
    expect(categorizeToolForCount("Edit")).toBe("edit");
    expect(categorizeToolForCount("NotebookEdit")).toBe("edit");
    expect(categorizeToolForCount("Read")).toBe("read");
    expect(categorizeToolForCount("Bash")).toBe("command");
    expect(categorizeToolForCount("Grep")).toBe("search");
    expect(categorizeToolForCount("WebFetch")).toBe("browse");
    expect(categorizeToolForCount("Task")).toBe("delegate");
  });
  it("falls back to 'other' for unknown tools", () => {
    expect(categorizeToolForCount("MysteryTool")).toBe("other");
  });
});

describe("buildSemanticHeader", () => {
  it("returns 'No actions' when there are no tool items", () => {
    expect(buildSemanticHeader([])).toBe("No actions");
    const textOnly: GroupItem[] = [
      { kind: "text", msgId: "m", block: { type: "text", text: "hi" }, itemKey: "k" },
    ];
    expect(buildSemanticHeader(textOnly)).toBe("No actions");
  });

  it("uses singular vs plural phrasing", () => {
    expect(buildSemanticHeader([toolItem("Write", "a")])).toBe("Created a file");
    expect(buildSemanticHeader([toolItem("Bash", "a"), toolItem("Bash", "b")])).toBe("Ran 2 commands");
  });

  it("orders categories naturally and ignores non-tool items", () => {
    const items: GroupItem[] = [
      toolItem("Bash", "1"),
      toolItem("Write", "2"),
      toolItem("Read", "3"),
      { kind: "text", msgId: "m", block: { type: "text", text: "narration" }, itemKey: "k" },
    ];
    // create → read → command order (edit/search/etc absent)
    expect(buildSemanticHeader(items)).toBe("Created a file, Read a file, Ran a command");
  });
});

describe("computeEditDiffStats", () => {
  it("counts Edit old/new lines", () => {
    expect(computeEditDiffStats("Edit", { old_string: "a\nb", new_string: "x" })).toEqual({ added: 1, removed: 2 });
  });
  it("counts Write content as all-added", () => {
    expect(computeEditDiffStats("Write", { content: "l1\nl2\nl3" })).toEqual({ added: 3, removed: 0 });
  });
  it("returns null for non-edit tools", () => {
    expect(computeEditDiffStats("Bash", { command: "ls" })).toBeNull();
  });
  it("treats empty strings as zero lines", () => {
    expect(computeEditDiffStats("Write", { content: "" })).toEqual({ added: 0, removed: 0 });
  });
});

describe("aggregateGroupDiffStats", () => {
  it("sums diff stats across tool items, ignoring non-tool + non-edit", () => {
    const items: GroupItem[] = [
      { kind: "tool", msgId: "m", block: tool("Write", "1", { content: "a\nb" }) as any },
      { kind: "tool", msgId: "m", block: tool("Edit", "2", { old_string: "x", new_string: "y\nz" }) as any },
      { kind: "tool", msgId: "m", block: tool("Bash", "3", { command: "ls" }) as any },
      { kind: "text", msgId: "m", block: { type: "text", text: "t" }, itemKey: "k" },
    ];
    // Write: +2/-0 ; Edit: +2/-1 ; Bash: null
    expect(aggregateGroupDiffStats(items)).toEqual({ added: 4, removed: 1 });
  });
});

describe("groupActions", () => {

  // T1759 / B264: one shape - the card (the "current" shape and the modes are gone).
  it("card: a run of consecutive tools is ONE card, even a run of one", () => {
    const run = groupActions([asst([tool("Bash", "1"), tool("Read", "2")])]);
    expect(run).toHaveLength(1);
    expect(run[0]!.kind).toBe("group");
    const single = groupActions([asst([tool("Edit", "1")])]);
    expect(single).toHaveLength(1);
    expect(single[0]!.kind).toBe("group");
  });

  it("card: an inline tool is a STEP, it no longer breaks the run", () => {
    const units = groupActions(
      [asst([tool("Bash", "1"), tool("Skill", "2", { skill: "autonomous" }), tool("Read", "3")])]
    );
    expect(units).toHaveLength(1);
    expect(units[0]!.kind).toBe("group");
    expect((units[0] as Extract<RenderUnit, { kind: "group" }>).items).toHaveLength(3);
  });

  it("card: AskUserQuestion stays OUTSIDE the card - the answer is his own words", () => {
    const units = groupActions(
      [asst([tool("Bash", "1"), tool("AskUserQuestion", "2"), tool("Read", "3")])]
    );
    expect(units.map((u) => u.kind)).toEqual(["group", "block", "group"]);
  });

  it("card: text and thinking END the card, and only they do", () => {
    const units = groupActions(
      [asst([tool("Bash", "1"), { type: "text", text: "done that" }, tool("Read", "2")])]
    );
    expect(units.map((u) => u.kind)).toEqual(["group", "block", "group"]);
  });

  it("a user message breaks a running group", () => {
    const msgs = [
      asst([tool("Bash", "1"), tool("Bash", "2")]),
      user("next"),
      asst([tool("Read", "3"), tool("Read", "4")]),
    ];
    const units = groupActions(msgs);
    // group, message, group
    expect(units.map((u) => u.kind)).toEqual(["group", "message", "group"]);
  });

  it("streaming REPLACE — same toolUseId twice yields one item", () => {
    const msgs = [
      asst([tool("Bash", "dup", { command: "old" }), tool("Read", "x")], "m1"),
      asst([tool("Bash", "dup", { command: "new" }), tool("Read", "x")], "m1"),
    ];
    const units = groupActions(msgs);
    expect(units).toHaveLength(1);
    expect(units[0]!.kind).toBe("group");
    if (units[0]!.kind === "group") {
      const bashItems = units[0]!.items.filter((it) => it.kind === "tool" && it.block.toolName === "Bash");
      expect(bashItems).toHaveLength(1); // deduped by toolUseId
    }
  });

  it("skips empty text/thinking blocks", () => {
    const units = groupActions([asst([{ type: "text", text: "   " }, { type: "thinking", thinking: "" }])]);
    expect(units).toHaveLength(0);
  });

  it("flushes running group before standalone text (tools then response order)", () => {
    const msgs = [asst([tool("Bash", "1"), tool("Bash", "2"), { type: "text", text: "done" }])];
    const units = groupActions(msgs);
    expect(units.map((u) => u.kind)).toEqual(["group", "block"]);
  });
});

describe("computeUnitKeys", () => {
  const blk = (msgId: string, text: string): RenderUnit => ({
    kind: "block",
    msgId,
    block: { type: "text", text },
  });
  const msgUnit = (id: string): RenderUnit => ({
    kind: "message",
    msg: { id, role: "user", contentBlocks: [{ type: "text", text: "x" }], timestamp: 0, finalized: true },
  });
  const grpUnit = (id: string): RenderUnit => ({ kind: "group", id, items: [] });

  it("produces unique keys even when several block units share one msgId", () => {
    const units: RenderUnit[] = [
      msgUnit("u1"),
      blk("a1", "first"),
      blk("a1", "second"), // same msgId — must NOT collide
      blk("a1", "third"),
      grpUnit("grp-a1-t1"),
      msgUnit("u2"),
    ];
    const keys = computeUnitKeys(units);
    expect(keys).toHaveLength(units.length);
    expect(new Set(keys).size).toBe(units.length); // all unique
    expect(keys).toEqual(["m-u1", "b-a1-0", "b-a1-1", "b-a1-2", "g-grp-a1-t1", "m-u2"]);
  });

  it("is position-independent: prepending older units does not change existing keys", () => {
    const original: RenderUnit[] = [blk("a2", "x"), blk("a2", "y"), msgUnit("u3")];
    const keysAlone = computeUnitKeys(original);
    const older: RenderUnit[] = [msgUnit("u0"), blk("a0", "z")];
    const keysAfterPrepend = computeUnitKeys([...older, ...original]);
    // the LAST original.length keys must match the standalone keys (the regression: index-based
    // keys shifted and remounted the whole list, collapsing expand state).
    expect(keysAfterPrepend.slice(older.length)).toEqual(keysAlone);
  });
});
