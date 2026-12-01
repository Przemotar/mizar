// T1803 (s848) - Claude Opus 5.5 as a first-class model. The fixture is four real assistant rows
// from the s848 transcript (Claude Code 2.1.280, `claude-opus-5-5`): content blocks verbatim, the
// outer `effort` / `perTurnEffort` fields, and the four usage counters. Two turns, each with the
// always-on reasoning block first: thinking -> text, then thinking -> tool_use.
//
// What was wrong before, measured: `tierFor("claude-opus-5-5")` priced 5.5 as the Opus tier
// ($5/$25), the context-window table answered 5.5 through its `opus-5` row, and the registry had
// no 5.5 row at all (manifest pinned at 2.1.278), so the effort dropdown was unscoped for it.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseStreamLine } from "@/lib/stream-json";
import { finalizeAssistantMessage } from "@/lib/message-reducers";
import type { RenderedMessage } from "@/lib/claude-session";
import { calcCredits, getContextLimit, priceFor } from "@/lib/statusline-bridge";
import { effortLevelsForModel, modelCapability } from "@/generated/cc-capabilities";
import { prettyModel } from "@/lib/subagent-list";
import { modelFamily } from "@/lib/subagent-row";
import type { FixtureRecord } from "@/__tests__/helpers/transcript-fixture";
import type { RawContentBlock } from "@/lib/claude-session";

const HERE = dirname(fileURLToPath(import.meta.url));
const lines = readFileSync(join(HERE, "fixtures", "opus-5-5-session.jsonl"), "utf8")
  .split(/\r?\n/)
  .filter(Boolean);
/** This fixture's records: assistant messages with their model and usage. */
type Row = Omit<FixtureRecord, "message"> & { message: { id: string; role: string; model: string; content: RawContentBlock[]; usage: Parameters<typeof calcCredits>[0] } };
const rows = lines.map((l) => JSON.parse(l) as Row);
const MODEL = rows[0].message.model as string;

describe("T1803 - the fixture is a real Opus 5.5 transcript", () => {
  it("every row parses, names claude-opus-5-5 and carries its effort on the outer record", () => {
    expect(MODEL).toBe("claude-opus-5-5");
    for (const l of lines) {
      const evt = parseStreamLine(l);
      expect(evt?.type).toBe("assistant");
    }
    expect(rows.every((r) => r.effort === "medium" && r.perTurnEffort === "medium")).toBe(true);
  });
});

describe("T1803 - id mapping keeps Opus 5.5 and Opus 5 apart", () => {
  it("the registry has its own 5.5 row, default effort medium, and no prefix bleed", () => {
    expect(modelCapability(MODEL)?.id).toBe("claude-opus-5-5");
    expect(modelCapability("opus-5-5[1m]")?.id).toBe("claude-opus-5-5");
    expect(modelCapability(MODEL)?.defaultEffort).toBe("medium");
    expect(modelCapability(MODEL)?.window).toBe(1_000_000);
    expect(modelCapability("claude-opus-5")?.id).toBe("claude-opus-5");
    expect(modelCapability("claude-opus-5")?.defaultEffort).toBe("high");
    const levels = effortLevelsForModel(MODEL);
    expect(levels).toContain("xhigh");
    expect(levels).toContain("max");
  });

  it("the context window comes from the registry's 5.5 row, not the table's opus-5 row", () => {
    // No hand-typed row at all since T1810: the answer is the catalog's, so the next model needs
    // no edit here.
    expect(getContextLimit(MODEL)).toBe(modelCapability(MODEL)!.window);
    expect(getContextLimit(MODEL)).toBe(1_000_000);
    expect(getContextLimit("claude-opus-5")).toBe(1_000_000);
    expect(getContextLimit("claude-opus-4-6")).toBe(200_000);
    expect(getContextLimit("claude-haiku-4-5")).toBe(200_000);
  });

  it("names: Opus 5.5 on every surface, Opus 5 stays Opus 5", () => {
    expect(prettyModel(MODEL)).toBe("Opus 5.5");
    expect(modelFamily(MODEL)).toBe("Opus 5.5");
    expect(modelFamily("claude-opus-5-5[1m]")).toBe("Opus 5.5");
    expect(prettyModel("claude-opus-5")).toBe("Opus 5");
    expect(modelFamily("claude-opus-5")).toBe("Opus 5");
  });
});

describe("T1803 - cost uses the 5.5 prices", () => {
  it("prices 5.5 at $4/$20 on the credit scale, Opus 5 stays on the Opus tier", () => {
    const p55 = { input: 4, output: 20 };
    expect(priceFor(MODEL)).toMatchObject(p55);
    expect(priceFor("claude-opus-5-5[1m]")).toMatchObject(p55);
    expect(priceFor("claude-opus-5-5-20260915")).toMatchObject(p55);
    expect(priceFor("claude-opus-5")).toMatchObject({ input: 5, output: 25 });
    expect(priceFor("claude-opus-5-50")).toMatchObject({ input: 5, output: 25 });
    const usage = rows[3].message.usage;
    // 2 in + 528 cache write at 8/15, 57 811 cache reads free, 193 out at 40/15.
    const want = (2 + 528) * (8 / 15) + 193 * (40 / 15);
    expect(calcCredits(usage, MODEL)).toBeCloseTo(want, 6);
    // Exactly 4/5 of the same usage on Opus 5 ($5/$25).
    expect(calcCredits(usage, MODEL)).toBeCloseTo(calcCredits(usage, "claude-opus-5") * 0.8, 6);
  });
});

describe("T1803 - nothing renders empty on a 5.5 turn", () => {
  it("thinking-before-every-block turns render thinking + text and thinking + tool_use", () => {
    let msgs: RenderedMessage[] = [];
    for (const r of rows) {
      msgs = finalizeAssistantMessage(msgs, { type: "assistant", message: r.message });
    }
    const blocks = msgs.flatMap((m) => m.contentBlocks);
    expect(blocks.map((b) => (b.type === "tool_use" ? `tool_use:${b.toolName}` : b.type))).toEqual([
      "thinking",
      "text",
      "thinking",
      "tool_use:Bash",
    ]);
    for (const b of blocks) {
      if (b.type === "text") expect(b.text.trim()).not.toBe("");
      if (b.type === "thinking") expect(b.thinking.trim()).not.toBe("");
    }
  });
});
