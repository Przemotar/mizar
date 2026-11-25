// T328: action grouping: consecutive tool_use blocks become an expandable group with a semantic
// count header. Pure.

import { fileDiffOf } from "@/lib/new-diff";
import { SEND_USER_FILE } from "./sent-files";
import type { RenderedMessage, RenderedBlock } from "./claude-session";
import { summarizeBashEditDiff } from "./bash-edit-diff";
import { parseBashWrittenPaths } from "./bash-written-paths";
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

/**
 * s804: how much a `Read` row weighs, so a "Read 4 files" group shows which was the 200 KB one. The
 * SIZE OF WHAT WAS READ (the result), not a `stat`: no filesystem round-trip, and right for an
 * `offset` / `limit` read; `FileReadToolUI` prints the same figure. `null` when nothing truthful can
 * be shown: another tool, an error, a running call, or a summary result (image / PDF / notebook).
 */
export function readResultBytes(
  toolName: string,
  result?: { content: string | unknown[]; isError: boolean },
): number | null {
  if (toolName !== "Read" || !result || result.isError) return null;
  if (typeof result.content !== "string") return null;
  const trimmed = result.content.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith("Read image") ||
    trimmed.startsWith("Read PDF") ||
    /^Read \d+ cells/.test(trimmed)
  ) {
    return null;
  }
  return new TextEncoder().encode(result.content).length;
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

/** The aggregated header of a group (tool items only), as Claude Desktop words it: "Created a
 *  file, edited 3 files, read a file, ran 9 commands". */
export function buildSemanticHeader(items: GroupItem[]): string {
  const toolItems = items.filter((it): it is Extract<GroupItem, { kind: "tool" }> => it.kind === "tool");
  if (toolItems.length === 0) return "No actions";

  const counts = new Map<ToolCategory, number>();
  for (const item of toolItems) {
    const cat = categorizeToolForCount(item.block.toolName);
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
  }
  // s835: files a Bash command edited count as edits, deduped against the paths the group's Edit
  // calls claimed (one file, not two).
  const bashEdited = bashEditedPathsInGroup(toolItems);
  if (bashEdited.size > 0) {
    const alreadyCounted = new Set<string>();
    for (const item of toolItems) {
      if (categorizeToolForCount(item.block.toolName) !== "edit") continue;
      const p = item.block.input?.file_path;
      if (typeof p === "string" && p) alreadyCounted.add(p);
    }
    const extra = [...bashEdited].filter((p) => !alreadyCounted.has(p)).length;
    if (extra > 0) counts.set("edit", (counts.get("edit") ?? 0) + extra);
  }

  const parts: string[] = [];
  // Order matters for natural reading
  const order: ToolCategory[] = [
    "create",
    "edit",
    "read",
    "command",
    "search",
    "browse",
    "delegate",
    "other",
  ];
  // T1759: never a generic "used" - an uncategorised tool is named.
  const otherNames = [
    ...new Set(
      toolItems
        .filter((it) => categorizeToolForCount(it.block.toolName) === "other")
        .map((it) => it.block.toolName.trim())
        .filter(Boolean),
    ),
  ];
  for (const cat of order) {
    const n = counts.get(cat);
    if (!n) continue;
    parts.push(cat === "other" ? formatOtherPhrase(otherNames, n) : formatCategoryPhrase(cat, n));
  }
  return parts.join(", ");
}

/** The "other" bucket, named: one distinct tool -> its name; several -> the names, then a count. */
function formatOtherPhrase(names: string[], n: number): string {
  if (names.length === 0) return n === 1 ? "Used a tool" : `Used ${n} tools`;
  if (names.length === 1) return n === 1 ? names[0]! : `${names[0]!} x${n}`;
  if (names.length === 2) return `${names[0]!}, ${names[1]!}`;
  return `${names[0]!}, ${names[1]!} +${names.length - 2} more`;
}

function formatCategoryPhrase(cat: ToolCategory, n: number): string {
  // English-style phrasing matching Claude Desktop UX.
  // Singular: "a file" / "a command", plural: "N files" / "N commands".
  const singular = n === 1;
  switch (cat) {
    case "create":
      return singular ? "Created a file" : `Created ${n} files`;
    case "edit":
      return singular ? "Edited a file" : `Edited ${n} files`;
    case "read":
      return singular ? "Read a file" : `Read ${n} files`;
    case "command":
      return singular ? "Ran a command" : `Ran ${n} commands`;
    case "search":
      return singular ? "Searched code" : `Searched code ${n} times`;
    case "browse":
      return singular ? "Browsed the web" : `Browsed the web ${n} times`;
    case "delegate":
      return singular ? "Delegated to a subagent" : `Delegated to ${n} sub-agents`;
    case "other":
      return singular ? "Used a tool" : `Used ${n} tools`;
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

/** The group's diff stats: the sum of its edit / write deltas (tool items only). */
export function aggregateGroupDiffStats(items: GroupItem[]): DiffStats {
  let added = 0;
  let removed = 0;
  for (const item of items) {
    if (item.kind !== "tool") continue;
    const stats = computeEditDiffStats(item.block.toolName, item.block.input);
    if (stats) {
      added += stats.added;
      removed += stats.removed;
    }
    // s835: lines a Bash command changed count too, per TOOL CALL (what the +/- pair means).
    const bash = summarizeBashEditDiff(item.block.result?.meta);
    if (bash) {
      added += bash.added;
      removed += bash.removed;
    }
  }
  return { added, removed };
}

/** Every path a Bash call in this group reported editing - from CC's diff payload when it exists,
 *  and from the COMMAND itself for the unambiguous write shapes (s836 point 4, decision 2a). */
function bashEditedPathsInGroup(items: Array<Extract<GroupItem, { kind: "tool" }>>): Set<string> {
  const paths = new Set<string>();
  for (const item of items) {
    const bash = summarizeBashEditDiff(item.block.result?.meta);
    if (bash) for (const f of bash.files) paths.add(f.path);
    if (item.block.toolName === "Bash" && typeof item.block.input?.command === "string") {
      for (const p of parseBashWrittenPaths(item.block.input.command)) paths.add(p);
    }
  }
  return paths;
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
        if (block.toolName === "AskUserQuestion" || block.toolName === SEND_USER_FILE) {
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
