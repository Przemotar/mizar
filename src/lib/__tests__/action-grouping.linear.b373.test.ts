// B373: groupActions looks units up by id in maps (it ran a `findIndex` over every unit per user /
// system message, quadratic in the transcript, on every commit). The output must be the same as the
// findIndex version's, kept here as the reference, on a long transcript with every replace path.
import { describe, it, expect } from "vitest";
import { groupActions, type GroupItem, type RenderUnit } from "../action-grouping";
import type { RenderedMessage, RenderedBlock } from "../claude-session";
import { SEND_USER_FILE } from "../sent-files";
import { isHiddenTool } from "../inline-tools";

/** The pre-B373 groupActions, verbatim but for names (the reference the map version must match). */
function groupActionsReference(messages: RenderedMessage[]): RenderUnit[] {
  const units: RenderUnit[] = [];
  let currentGroup: { id: string; items: GroupItem[] } | null = null;
  const standaloneBlockIdx = new Map<string, number>();
  const flushGroup = () => {
    if (currentGroup && currentGroup.items.length > 0) {
      units.push({ kind: "group", id: currentGroup.id, items: currentGroup.items });
    }
    currentGroup = null;
  };
  for (const msg of messages) {
    if (msg.role === "user" || msg.role === "system") {
      flushGroup();
      const existingMsgIdx = units.findIndex((u) => u.kind === "message" && u.msg.id === msg.id);
      if (existingMsgIdx >= 0) units[existingMsgIdx] = { kind: "message", msg };
      else units.push({ kind: "message", msg });
      continue;
    }
    for (let i = 0; i < msg.contentBlocks.length; i++) {
      const block = msg.contentBlocks[i]!;
      if (block.type === "tool_use") {
        if (block.toolName === "AskUserQuestion" || block.toolName === SEND_USER_FILE) {
          const qExisting = units.findIndex(
            (u) => u.kind === "block" && u.block.type === "tool_use" && u.block.toolUseId === block.toolUseId,
          );
          if (qExisting >= 0) {
            units[qExisting] = { kind: "block", msgId: msg.id, block };
          } else {
            flushGroup();
            units.push({ kind: "block", msgId: msg.id, block });
          }
          continue;
        }
        if (isHiddenTool(block.toolName)) continue;
        if (!currentGroup) currentGroup = { id: `grp-${msg.id}-${block.toolUseId}`, items: [] };
        const cardExisting = currentGroup.items.findIndex(
          (it) => it.kind === "tool" && it.block.toolUseId === block.toolUseId,
        );
        if (cardExisting >= 0) {
          currentGroup.items[cardExisting] = { kind: "tool", msgId: msg.id, block };
          continue;
        }
        currentGroup.items.push({ kind: "tool", msgId: msg.id, block });
      } else {
        if (block.type === "text" && !block.text.trim()) continue;
        if (block.type === "thinking" && !block.thinking.trim()) continue;
        flushGroup();
        const blockKey = `blk:${msg.id}:${i}:${block.type}`;
        const existingUnitIdx = standaloneBlockIdx.get(blockKey);
        if (existingUnitIdx !== undefined) {
          units[existingUnitIdx] = { kind: "block", msgId: msg.id, block };
          continue;
        }
        units.push({ kind: "block", msgId: msg.id, block });
        standaloneBlockIdx.set(blockKey, units.length - 1);
      }
    }
  }
  flushGroup();
  return units;
}

/** A deterministic pseudo-random sequence, so the fixture is the same on every run. */
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const TOOLS = ["Read", "Edit", "Bash", "Grep", "Write", "Agent", "ToolSearch", "AskUserQuestion", SEND_USER_FILE, "Skill"];

/** A long busy transcript: streamed assistant messages recurring with growing blocks, repeated user /
 *  system ids, a tool id that recurs in a later message, empty blocks, images, hidden tools. */
function longTranscript(n: number, seed: number): RenderedMessage[] {
  const rnd = lcg(seed);
  const out: RenderedMessage[] = [];
  let toolSeq = 0;
  for (let k = 0; k < n; k++) {
    const r = rnd();
    if (r < 0.15) {
      // a user message; one in four reuses an earlier user id (the replace path)
      const id = rnd() < 0.25 && k > 10 ? `u-${Math.floor(rnd() * k)}` : `u-${k}`;
      out.push({ id, role: "user", contentBlocks: [{ type: "text", text: `ask ${k}` }], timestamp: k, finalized: true });
    } else if (r < 0.22) {
      const id = rnd() < 0.3 && k > 10 ? `s-${Math.floor(rnd() * k)}` : `s-${k}`;
      out.push({ id, role: "system", contentBlocks: [{ type: "system", text: `note ${k}` }], timestamp: k, finalized: true });
    } else {
      // an assistant message; one in three re-emits an earlier one (streaming growth)
      const reuse = rnd() < 0.33 && k > 5;
      const id = reuse ? `a-${Math.floor(rnd() * k)}` : `a-${k}`;
      const blocks: RenderedBlock[] = [];
      const count = 1 + Math.floor(rnd() * 5);
      for (let b = 0; b < count; b++) {
        const kind = rnd();
        if (kind < 0.55) {
          const name = TOOLS[Math.floor(rnd() * TOOLS.length)]!;
          // a tool id usually new, sometimes one seen before (a result landing on an earlier call)
          const tid = rnd() < 0.2 && toolSeq > 0 ? `t-${Math.floor(rnd() * toolSeq)}` : `t-${toolSeq++}`;
          blocks.push({ type: "tool_use", toolName: name, toolUseId: tid, input: { n: k, b } });
        } else if (kind < 0.75) {
          blocks.push({ type: "text", text: rnd() < 0.1 ? "  " : `text ${k}.${b}` });
        } else if (kind < 0.9) {
          blocks.push({ type: "thinking", thinking: rnd() < 0.1 ? "" : `think ${k}.${b}` });
        } else {
          blocks.push({ type: "image", dataUrl: null, path: `/mock/img-${k}.png`, caption: "img" });
        }
      }
      out.push({ id, role: "assistant", contentBlocks: blocks, timestamp: k, finalized: rnd() < 0.8 });
    }
  }
  return out;
}

describe("B373: groupActions by id (linear)", () => {
  for (const seed of [1, 7, 42, 2026]) {
    it(`matches the findIndex version on a 4000-message transcript (seed ${seed})`, () => {
      const messages = longTranscript(4000, seed);
      expect(groupActions(messages)).toEqual(groupActionsReference(messages));
    });
  }

  it("matches on the short replace cases: a repeated user id, a re-emitted question, a recurring tool id", () => {
    const q: RenderedBlock = { type: "tool_use", toolName: "AskUserQuestion", toolUseId: "q1", input: {} };
    const messages: RenderedMessage[] = [
      { id: "u1", role: "user", contentBlocks: [{ type: "text", text: "a" }], timestamp: 0, finalized: true },
      { id: "a1", role: "assistant", contentBlocks: [{ type: "tool_use", toolName: "Read", toolUseId: "t1", input: {} }, q], timestamp: 1, finalized: false },
      { id: "u1", role: "user", contentBlocks: [{ type: "text", text: "a again" }], timestamp: 2, finalized: true },
      { id: "a1", role: "assistant", contentBlocks: [{ type: "tool_use", toolName: "Read", toolUseId: "t1", input: { x: 1 } }, q, { type: "tool_use", toolName: "Bash", toolUseId: "t1", input: {} }], timestamp: 3, finalized: true },
    ];
    expect(groupActions(messages)).toEqual(groupActionsReference(messages));
  });
});
