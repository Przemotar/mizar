// B437 (the maintainer's pick 2026-11-02, variant 1 of docs/redesign/b437/mockups.html): one line per session
// saying what it is doing or asking - the current tool row ("Bash pnpm test --filter auth", "Edit
// src/app.ts") or the question / permission text - under its Open sessions row and in its dock chip,
// only while it matters. No model call: the words are what the pane already parsed (the transcript's
// tool_use blocks, the question card's menu). Pure, so every case is a unit test; the per-tab facts
// live in `stores/activityLineStore.ts`.
//
// The row's height follows the STATE, never a tool call: a working row always has its line (the
// tool, or "thinking…" before this turn's first tool), a waiting row has it from the moment it
// waits; a tool that changes only swaps the words (no fade - the review of 2026-11-02: no opacity
// animation per tool call while the compositor's re-layering, B450/B451, is unexplained).

import type { AttentionState } from "@/lib/attention-state";
import type { AuqMenu } from "@/lib/pty-auq";
import type { PaneActivity } from "@/stores/paneActivityStore";
import { summarizeToolInput } from "@/lib/conversation-export";
import { hookBlock } from "@/lib/tool-result-extras";
import { normPath } from "@/lib/background-sessions";

/** The newest tool row of a pane's transcript. */
export interface ActivityTool {
  /** the tool_use id (the same row re-published by a repeated record is no change). */
  id: string;
  name: string;
  /** what the row is about, one line, bounded (`ARG_MAX`). */
  arg: string;
  /** the record's time (ms epoch; the read time when the record has none) - a tool from before
   *  the turn's start is not this turn's. */
  at: number;
  /** B491: its result landed - the tool is over (the "✓" of a finished turn still names it). */
  done?: boolean;
  /** the tool's own name when `name` is shortened (an MCP tool's last part) - a hook names this one. */
  rawName?: string;
  /** B573 (QA C28): a hook refused it (nothing ran); a finished turn's line says "Blocked", never
   *  the ok "✓". Any other failure keeps the tick (red is the session's error state, not a grep's
   *  exit 1, a declined permission or a call he stopped). */
  blocked?: boolean;
}

/** What the pane's question card asks. */
export type ActivityAsk = { kind: "question"; text: string } | { kind: "allow"; tool: string; arg: string };

export interface TabActivity {
  tool?: ActivityTool;
  ask?: ActivityAsk;
  /** when the newest turn began by a user TEXT record of any origin (his message, another agent's,
   *  a task notification, a /loop tick), ms epoch - his own send also counts via `lastUserInputTs`. */
  turnFrom?: number;
}

/** The line a row draws: `lead` (a short muted word, "✓" in the ok tone), `tool` (mono, bold) and
 *  `text` - the tool's argument (mono), the question (body face) or a muted note. */
export interface ActivityLine {
  lead?: string;
  leadTone?: "ok" | "error";
  tool?: string;
  text: string;
  textKind: "arg" | "ask" | "note";
}

/** The longest argument kept (a heredoc or a long path must not sit whole in every row's DOM); the
 *  row itself ends it with a CSS ellipsis, so this only bounds the string. */
export const ARG_MAX = 160;

/** A `NAME=value` whose name says it holds a secret (KEY, TOKEN, SECRET, PASS) shows `NAME=…`:
 *  the line sits in every sidebar row and a tooltip, often on a shared screen. */
const SECRET_ASSIGN = /([A-Za-z0-9_-]*(?:KEY|TOKEN|SECRET|PASS)[A-Za-z0-9_-]*)=("[^"]*"|'[^']*'|[^\s"']+)/gi;
export function maskSecrets(s: string): string {
  return s.replace(SECRET_ASSIGN, "$1=…");
}

/** One line, bounded, secrets masked: newlines and runs of blanks fold to one space. */
export function oneLine(s: string, max = ARG_MAX): string {
  const flat = maskSecrets(s.replace(/\s+/g, " ").trim());
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A path under the session's folder reads relative to it ("src/app.ts"), as the stream view's rows
 *  do; any other path stays whole. Slashes and (on Windows) case are not told apart. */
export function relativeToCwd(path: string, cwd: string | null | undefined): string {
  const c = cwd ? normPath(cwd) : "";
  if (!c) return path;
  const p = path.replace(/\\/g, "/");
  return normPath(p).startsWith(`${c}/`) ? p.slice(c.length + 1) : path;
}

const PATH_TOOLS = new Set(["Read", "Edit", "Write", "NotebookEdit", "MultiEdit"]);
/** The question tool is the card itself - the ask line speaks for it. */
const SKIP_TOOLS = new Set(["AskUserQuestion"]);

/** The newest tool row in an assistant record's content, or null. */
export function toolFromContent(content: unknown, cwd: string | null | undefined, at: number): ActivityTool | null {
  if (!Array.isArray(content)) return null;
  for (let i = content.length - 1; i >= 0; i--) {
    const b = content[i] as { type?: unknown; id?: unknown; name?: unknown; input?: unknown } | null;
    if (!b || b.type !== "tool_use" || typeof b.name !== "string" || SKIP_TOOLS.has(b.name)) continue;
    const input = b.input && typeof b.input === "object" ? (b.input as Record<string, unknown>) : {};
    // an MCP tool's name is long ("mcp__server__tool"); its last part is the verb he reads, and its
    // input is not summarised (the generic first-string fallback could print a message or a secret)
    const mcp = b.name.startsWith("mcp__");
    let arg = mcp ? "" : summarizeToolInput(b.name, input);
    if (PATH_TOOLS.has(b.name)) arg = relativeToCwd(arg, cwd);
    const name = mcp ? (b.name.split("__").pop() ?? b.name) : b.name;
    const tool: ActivityTool = { id: typeof b.id === "string" ? b.id : `${b.name}:${arg}`, name, arg: oneLine(arg), at };
    if (name !== b.name) tool.rawName = b.name;
    return tool;
  }
  return null;
}

/** B440's unread prompt: asked in the terminal, the line says where to answer. */
export const UNREAD_ASK = "Answer in the terminal";

/** A user record that starts a turn: text of any origin (his message, another agent's, a task
 *  notification, a /loop tick) - a record of tool results only does not. */
export function startsTurn(content: unknown): boolean {
  if (typeof content === "string") return content.trim().length > 0;
  if (!Array.isArray(content)) return false;
  let text = false;
  for (const b of content as Array<{ type?: unknown; text?: unknown } | null>) {
    if (b?.type === "tool_result") return false;
    if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) text = true;
  }
  return text;
}

/** B573: one answered tool_use of a user record; `hookTool` when its error text is a hook's
 *  refusal, naming the tool the hook refused. */
export interface ToolResultFact {
  id: string;
  hookTool?: string;
}

/** B573: a hook refused this tool - the refusal names the call's own tool, as `hookBlockOf` (an MCP
 *  tool's own "<Word>:<x> hook error: ..." is not a refusal). */
export function blockedByHook(tool: Pick<ActivityTool, "name" | "rawName">, fact: ToolResultFact): boolean {
  return fact.hookTool !== undefined && fact.hookTool === (tool.rawName ?? tool.name);
}

function resultBlockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : ""))
    .join("\n");
}

/** B573 (QA C28): the tool results a user record carries. A hook's refusal is an error result whose
 *  whole text is "<event>:<tool> hook error: ..." (the shape `hookBlockOf` reads for the stream
 *  rows); the record has only the id, so the tool is compared where the tool is known
 *  (`blockedByHook`). */
export function toolResultFacts(content: unknown): ToolResultFact[] {
  if (!Array.isArray(content)) return [];
  const out: ToolResultFact[] = [];
  for (const b of content as Array<{ type?: unknown; tool_use_id?: unknown; is_error?: unknown; content?: unknown } | null>) {
    if (b?.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
    const hookTool = b.is_error === true ? hookBlock(resultBlockText(b.content))?.tool : null;
    out.push(hookTool ? { id: b.tool_use_id, hookTool } : { id: b.tool_use_id });
  }
  return out;
}

/** What the question card on screen asks, or null (nothing asks). */
export function askFromMenu(menu: AuqMenu | null | undefined, unread = false): ActivityAsk | null {
  if (!menu) return unread ? { kind: "question", text: UNREAD_ASK } : null;
  if (menu.held) {
    const asked = (menu.header ?? "").split("\n").filter((l) => /\?\s*$/.test(l)).pop();
    return { kind: "question", text: asked ? oneLine(asked) : "A question waits" };
  }
  if (menu.source === "unreadable") return { kind: "question", text: UNREAD_ASK };
  if (menu.source === "permission") {
    const p = menu.permission;
    const tool = (p?.tool ?? "").replace(/\s+(command|file|tool)$/i, "").trim();
    const arg = oneLine(p?.command ?? p?.description ?? "");
    if (tool || arg) return { kind: "allow", tool: tool || "Tool", arg };
  }
  const text = oneLine(menu.header ?? "");
  return text ? { kind: "question", text } : null;
}

export function sameAsk(a: ActivityAsk | null | undefined, b: ActivityAsk | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a.kind === "question" && b.kind === "question") return a.text === b.text;
  if (a.kind === "allow" && b.kind === "allow") return a.tool === b.tool && a.arg === b.arg;
  return false;
}

/** The words before this turn's first tool row. */
export const THINKING = "thinking…";

/**
 * The line a session's row gets in its state, or null (the row stays one line). Working: the
 * current tool (or "thinking…"); a subagent wait: "N subagents ·" and the last tool; a question:
 * its text, a permission "Allow?" and the tool; his turn: "✓" and the turn's last tool. Every other
 * state (quiet, starting, ended, error, limit, compacting) stays one line.
 */
export function activityLine(
  attention: AttentionState | undefined,
  activity: Pick<PaneActivity, "lastUserInputTs" | "backgroundAgents" | "compacting" | "waitingAgents"> | undefined,
  facts: TabActivity | undefined,
): ActivityLine | null {
  if (!attention) return null;
  const turnFrom = Math.max(activity?.lastUserInputTs ?? 0, facts?.turnFrom ?? 0);
  const tool = facts?.tool && facts.tool.at >= turnFrom ? facts.tool : undefined;
  if (attention.kind === "needs-you" && attention.why === "decision") {
    const ask = facts?.ask;
    if (!ask) return null;
    if (ask.kind === "allow") return { lead: "Allow?", tool: ask.tool, text: ask.arg, textKind: "arg" };
    return { text: ask.text, textKind: "ask" };
  }
  if (attention.kind === "needs-you" && attention.why === "your-turn") {
    if (!tool) return null;
    // B573 (QA C28): a call a hook refused does not read as done and ok
    if (tool.blocked) return { lead: "Blocked", leadTone: "error", tool: tool.name, text: tool.arg, textKind: "arg" };
    return { lead: "✓", leadTone: "ok", tool: tool.name, text: tool.arg, textKind: "arg" };
  }
  if (attention.kind === "working") {
    if (activity?.compacting) return null;
    // B491 review (3): waiting for its background agents (the count the header shows) with no tool of
    // its own running, the line leads with the agents ("2 subagents · Agent …"); a normal turn with a
    // leftover agent says what it does itself. Only this turn's tool.
    const agents = activity?.waitingAgents ?? 0;
    if (agents > 0 && (!tool || tool.done)) {
      const lead = `${agents} ${agents === 1 ? "subagent" : "subagents"}`;
      return tool
        ? { lead: `${lead} ·`, tool: tool.name, text: tool.arg, textKind: "arg" }
        : { text: lead, textKind: "note" };
    }
    // B491: a finished tool is not what it does now (its result landed: back to thinking)
    return tool && !tool.done ? { tool: tool.name, text: tool.arg, textKind: "arg" } : { text: THINKING, textKind: "note" };
  }
  if (attention.kind === "background") {
    const n = activity?.backgroundAgents ?? 0;
    const lead = `${n} ${n === 1 ? "subagent" : "subagents"}`;
    return facts?.tool
      ? { lead: `${lead} ·`, tool: facts.tool.name, text: facts.tool.arg, textKind: "arg" }
      : { text: lead, textKind: "note" };
  }
  return null;
}

/** The line as one string (a tooltip, a test). */
export function activityText(line: ActivityLine): string {
  return [line.lead, line.tool, line.text].filter(Boolean).join(" ");
}
