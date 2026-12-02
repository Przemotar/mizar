// T328: action grouping: consecutive tool_use blocks become an expandable group with a semantic
// count header. Pure.

import { fileDiffOf } from "@/lib/new-diff";
import { SEND_USER_FILE } from "./sent-files";
import type { RenderedMessage, RenderedBlock } from "./claude-session";
import { isHiddenTool } from "./inline-tools";

export type RenderUnit =
  | { kind: "message"; msg: RenderedMessage }
  | { kind: "block"; msgId: string; block: RenderedBlock }
  | { kind: "group"; id: string; items: GroupItem[] };

/** A GroupItem is a tool_use OR intermediate text / thinking (narration between tool calls), shown
 *  inside the group as dim italic lines. */
export type GroupItem =
  | { kind: "tool"; msgId: string; block: Extract<RenderedBlock, { type: "tool_use" }> }
  | { kind: "text"; msgId: string; block: Extract<RenderedBlock, { type: "text" }>; itemKey: string }
  | { kind: "thinking"; msgId: string; block: Extract<RenderedBlock, { type: "thinking" }>; itemKey: string };

export type ToolCategory =
  | "create"
  | "edit"
  | "read"
  | "command"
  | "search"
  | "browse"
  | "delegate"
  | "other";

export interface DiffStats {
  added: number;
  removed: number;
}

/** A tool name -> its action category, for the "Created N, edited M, ..." header. */
export function categorizeToolForCount(toolName: string): ToolCategory {
  switch (toolName) {
    case "Write":
      return "create";
    case "Edit":
    case "NotebookEdit":
      return "edit";
    case "Read":
      return "read";
    case "Bash":
    case "PowerShell":
      return "command";
    case "Grep":
    case "Glob":
      return "search";
    case "WebFetch":
    case "WebSearch":
      return "browse";
    case "Task":
    case "Agent":
      return "delegate";
    default:
      return "other";
  }
}

/** `+added -removed` line counts of an Edit / Write input; null when the shape does not match. */
export function computeEditDiffStats(
  toolName: string,
  input: Record<string, unknown>,
): DiffStats | null {
  // B249 (2026-10-19, seen on the B247 render): the row and the group said "+3 -2" for an edit
  // whose diff below said "+2 -1" - they counted every old and new line, unchanged ones included.
  // They count the same rows the diff draws now (lib/new-diff), so the two always agree.
  if (!["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(toolName)) return null;
  const d = fileDiffOf(toolName, input);
  return d ? { added: d.added, removed: d.removed } : { added: 0, removed: 0 };
}

/**
 * Messages -> render units (the s845 card shape; B264: the "current" shape kept "for one release
 * to compare" is gone). User and system messages always break a running group.
 * The streaming layer emits the same msg.id with growing content, so blocks are REPLACED by stable
 * identity (toolUseId, msg+idx), never skipped (skipping showed 2 of 22 actions).
 *
 * THE CARD RULE (s845): "a card = a run of consecutive tool actions; ANY assistant text or thinking
 * ends the card". Inline tools (Skill, ToolSearch, ListAgents, SendMessage) are ordinary steps,
 * except AskUserQuestion, whose result is the maintainer's words (the Q&A card, outside the run); a run of ONE
 * tool is a card too.
 */

export function groupActions(messages: RenderedMessage[]): RenderUnit[] {
  const units: RenderUnit[] = [];
  // B373: the lookups below are by id in maps, not a `findIndex` over the units per message (that was
  // quadratic in the transcript and ran on every commit). Units are only pushed or replaced in
  // place, so an index recorded at push stays right; the first unit with a key is the one kept,
  // as `findIndex` found it.
  let currentGroup: { id: string; items: GroupItem[]; itemIdxByToolUseId: Map<string, number> } | null = null;
  // Track standalone block units by stable key so streaming text updates REPLACE
  // existing entry instead of pushing duplicate.
  const standaloneBlockIdx = new Map<string, number>(); // blockKey → units[] index
  const messageUnitIdx = new Map<string, number>(); // user / system msg.id → units[] index
  const cardBlockIdx = new Map<string, number>(); // AskUserQuestion / SendUserFile toolUseId → units[] index

  const flushGroup = () => {
    // T1759: a run of one is a card like any other.
    if (currentGroup && currentGroup.items.length > 0) {
      units.push({ kind: "group", id: currentGroup.id, items: currentGroup.items });
    }
    currentGroup = null;
  };

  for (let msgIdx = 0; msgIdx < messages.length; msgIdx++) {
    const msg = messages[msgIdx]!;
    // User / system messages break grouping and render whole.
    if (msg.role === "user" || msg.role === "system") {
      flushGroup();
      // For user msg, allow REPLACE if same msg.id already pushed as message unit
      // (defensive — shouldn't happen but harmless).
      const existingMsgIdx = messageUnitIdx.get(msg.id);
      if (existingMsgIdx !== undefined) {
        units[existingMsgIdx] = { kind: "message", msg };
      } else {
        messageUnitIdx.set(msg.id, units.length);
        units.push({ kind: "message", msg });
      }
      continue;
    }

    // Assistant message -- walk the blocks (streaming-safe: the same msg.id can recur with an
    // expanded contentBlocks list; we REPLACE per block by stable key).
    for (let i = 0; i < msg.contentBlocks.length; i++) {
      const block = msg.contentBlocks[i]!;
      if (block.type === "tool_use") {
        // Only AskUserQuestion leaves the run (it becomes the Q&A card); every other tool, inline or
        // not, is a step of the card being built.
        // B184: a file sent to him (SendUserFile) is reply content, not a step: it leaves the run too
        // B786: a plan (ExitPlanMode) is the decision of the turn, as a question is: it leaves the run
        if (block.toolName === "AskUserQuestion" || block.toolName === SEND_USER_FILE || block.toolName === "ExitPlanMode") {
          const qExisting = cardBlockIdx.get(block.toolUseId);
          if (qExisting !== undefined) {
            units[qExisting] = { kind: "block", msgId: msg.id, block };
          } else {
            flushGroup();
            cardBlockIdx.set(block.toolUseId, units.length);
            units.push({ kind: "block", msgId: msg.id, block });
          }
          continue;
        }
        // B250 A16: Claude Code's plumbing (ToolSearch) is not a step; its screen shows none.
        if (isHiddenTool(block.toolName)) continue;
        if (!currentGroup) {
          currentGroup = { id: `grp-${msg.id}-${block.toolUseId}`, items: [], itemIdxByToolUseId: new Map() };
        }
        const cardExisting = currentGroup.itemIdxByToolUseId.get(block.toolUseId);
        if (cardExisting !== undefined) {
          currentGroup.items[cardExisting] = { kind: "tool", msgId: msg.id, block };
          continue;
        }
        currentGroup.itemIdxByToolUseId.set(block.toolUseId, currentGroup.items.length);
        currentGroup.items.push({ kind: "tool", msgId: msg.id, block });
      } else {
        // T350: every text / thinking block (intermediate and final) renders standalone, as a
        // message from the agent (Claude Desktop parity). Empty placeholder blocks are skipped.
        if (block.type === "text" && !block.text.trim()) continue;
        if (block.type === "thinking" && !block.thinking.trim()) continue;
        // Flush the running group BEFORE standalone text -- visual order is tool calls
        // → text response (actions BEFORE the next utterance).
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
  // Flush trailing group
  flushGroup();
  return units;
}

/**
 * Stable React keys that do NOT depend on position: prepending older history shifted index keys and
 * remounted the list (every expanded group collapsed). Blocks of one message share a `msgId`, so a
 * per-message ordinal tells them apart; message and group ids (`grp-<msgId>-<toolUseId>`) are unique.
 */
export function computeUnitKeys(units: RenderUnit[]): string[] {
  const blockOrdinal = new Map<string, number>();
  return units.map((unit) => {
    if (unit.kind === "message") return `m-${unit.msg.id}`;
    if (unit.kind === "group") return `g-${unit.id}`;
    const n = blockOrdinal.get(unit.msgId) ?? 0;
    blockOrdinal.set(unit.msgId, n + 1);
    return `b-${unit.msgId}-${n}`;
  });
}
