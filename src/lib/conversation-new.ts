// T1838 - pure selectors behind the NEW conversation style, a function of the rendered blocks and the
// observability events so components stay thin and each rule is unit-tested: the group header lists
// the actions, per-row stats follow the file name, durations come from the events, and the Context
// panel's names for loads are words, not wire types.

import type { RenderedBlock, RenderedMessage } from "./claude-session";
import type { GroupItem } from "./action-grouping";
import { computeEditDiffStats } from "./action-grouping";
import { summarizeBashEditDiff } from "./bash-edit-diff";
import { parseBashWrites } from "./bash-written-paths";
import type { ObservabilityEvent } from "./tauri";
import { calibrationOf } from "./usage-rounds";
import { formatKb } from "./format-bytes";
import { imagesStat, resultImages } from "./tool-result-images";
import { hunksFromPatch } from "./new-diff";
import { parsePersistedOutput } from "./persisted-output";
import { isHiddenTool } from "./inline-tools";
import { hookBlock, type HookBlock } from "./tool-result-extras";
import { interruptMarkerOf } from "./interrupt-marker";
import { isAsyncLaunchAck, type AgentOutcome } from "./subagent-list";
import { clockOf } from "./session-changes";
import { compactDuration } from "@/lib/pane-signal";
import { INTERRUPT_PENDING_TEXT } from "@/lib/interrupt-restore";

/** The longest error text a row's stat carries (the name before it must still show in a narrow pane). */
const STAT_MAX = 60;

export type ToolBlock = Extract<RenderedBlock, { type: "tool_use" }>;

// ---------------------------------------------------------------------------
// What kind of action a tool call is
// ---------------------------------------------------------------------------

export type CommandKind = "tests" | "lint" | "build" | "git" | "script" | "command";

export type ActionKind =
  | "read"
  | "image"
  | "create"
  | "edit"
  | "command"
  | "search"
  | "web"
  | "agent"
  | "skill"
  | "todo"
  | "question"
  | "other";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

/** What a shell command does, read from its first line. Order matters: tests before build. */
export function commandKind(command: string): CommandKind {
  const c = command.split("\n")[0]!.trim();
  if (/\b(vitest|jest|pytest|mocha|playwright test)\b|\b(cargo|go|npm|pnpm|yarn|dotnet)\s+(run\s+)?test\b|\bunittest\b/.test(c)) {
    return "tests";
  }
  if (/\b(eslint|clippy|ruff|flake8|pylint|prettier --check|cargo fmt|tsc)\b|\b(npm|pnpm|yarn)\s+(run\s+)?lint\b/.test(c)) {
    return "lint";
  }
  if (/\b(cargo build|vite build|webpack|tauri build)\b|\b(npm|pnpm|yarn)\s+(run\s+)?build\b|\bmake\b/.test(c)) {
    return "build";
  }
  if (/^(cd [^&;]+(&&|;)\s*)?git\s/.test(c)) return "git";
  if (/\b(python3?|node|deno|bun|bash|sh|pwsh|powershell)\s+\S+\.(py|mjs|cjs|js|ts|sh|ps1)\b|^\.?\/?\S+\.(sh|py)\b/.test(c)) {
    return "script";
  }
  return "command";
}

function inputString(block: ToolBlock, key: string): string {
  const v = block.input?.[key];
  return typeof v === "string" ? v : "";
}

export { isHiddenTool };

/**
 * B250 A17: a file in Claude Code's own plans folder (`~/.claude/plans/<name>.md`, written in plan
 * mode) is the plan, not a project file: Claude Code says "Updated plan" / "Plan saved to: ...".
 */
const PLAN_FILE_RE = /[\\/]\.claude[\\/]plans[\\/][^\\/]+\.md$/i;
export function isPlanFile(path: string): boolean {
  return PLAN_FILE_RE.test(path);
}

/** B250 A17: the plan file a Write / Edit wrote, or null for any other call. */
export function planPathOf(block: ToolBlock): string | null {
  if (block.toolName !== "Write" && block.toolName !== "Edit" && block.toolName !== "MultiEdit") return null;
  const path = inputString(block, "file_path");
  return isPlanFile(path) ? path : null;
}

/**
 * B250 B17: a command Claude Code started in the background (`run_in_background`, or a foreground
 * command moved there at its timeout) - its result says it STARTED, not that it ran to the end.
 */
export function isBackgroundStart(block: ToolBlock): boolean {
  if (block.toolName !== "Bash" && block.toolName !== "PowerShell") return false;
  if (!block.result || block.result.isError) return false;
  const id = block.result.meta?.backgroundTaskId;
  if (typeof id === "string" && id) return true;
  return block.input?.run_in_background === true && /running in background with ID:/i.test(resultText(block));
}

/**
 * B573 (f) (QA C32, Claude Code 2.1.329): a subagent that runs in the background - asked for
 * (`run_in_background`) or moved there by Claude Code ("Backgrounded agent" on its screen, though
 * the call asked for none). Its result is the launch ack (`isAsync` in the result's fields, or the
 * "Async agent launched" text), not the agent's answer.
 */
export function isBackgroundAgent(block: ToolBlock): boolean {
  if (block.toolName !== "Agent" && block.toolName !== "Task") return false;
  if (!block.result || block.result.isError) return false;
  return block.result.meta?.isAsync === true || isAsyncLaunchAck(block.result.content);
}

export function actionKind(block: ToolBlock): ActionKind {
  switch (block.toolName) {
    case "Read": {
      const p = inputString(block, "file_path");
      return IMAGE_EXT.test(p) ? "image" : "read";
    }
    case "Write":
      return "create";
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return "edit";
    case "Bash":
    case "PowerShell":
      return "command";
    case "Grep":
    case "Glob":
      return "search";
    case "WebFetch":
    case "WebSearch":
      return "web";
    case "Task":
    case "Agent":
      return "agent";
    case "Skill":
      return "skill";
    case "TodoWrite":
      return "todo";
    case "AskUserQuestion":
      return "question";
    default:
      return "other";
  }
}

/** B314 (QA run C43): an MCP tool's id `mcp__<server>__<tool>` as "<server> · <tool>"; any other
 *  name as it is. */
export function toolDisplayName(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? `${m[1]} · ${m[2]}` : name;
}

/** B497: is this call an MCP server's tool (`mcp__<server>__<tool>`)? */
export function isMcpTool(name: string): boolean {
  return /^mcp__.+?__.+$/.test(name);
}

/**
 * B497 (report 2026-11-08-2228): Claude Code prints an MCP call with its arguments -
 * `record (MCP)(kind: "close", id: "O0171", how: "done")` - and the row here showed only the first
 * string. The arguments in Claude Code's own form: `key: <JSON value>`, joined by ", " for the row,
 * one per line for the opened call.
 */
export function mcpArgs(input: Record<string, unknown> | undefined, sep = ", "): string {
  return Object.entries(input ?? {})
    .map(([k, v]) => {
      let shown: string;
      try {
        shown = JSON.stringify(v) ?? String(v);
      } catch {
        shown = String(v);
      }
      return `${k}: ${shown}`;
    })
    .join(sep);
}

/** B312 (QA run C28): the refusal of a hook that blocked this call, else null. The call never ran:
 *  its row and the group header say a hook blocked it, with the hook's reason. Assumption: an error
 *  result whose whole text is a hook error is the pre-tool hook's refusal - a hook that runs after
 *  the tool reports beside the tool's own result, not in place of it. (The event's name is not
 *  compared: the T1645 literal gate keeps hook-event names out of hand-written code; the tool's is.) */
export function hookBlockOf(block: ToolBlock): HookBlock | null {
  if (!block.result?.isError) return null;
  const hb = hookBlock(resultText(block));
  // Claude Code always names the call's own tool ("<event>:<tool name> hook error: ..."); a tool's
  // own error that merely starts "<Word> hook error:" (an MCP tool's "Git hook error: ...") is not
  // a hook's refusal.
  return hb && hb.tool === block.toolName ? hb : null;
}

/** B320: a call the operator declined at Claude Code's permission prompt - it never ran. Its row
 *  reads "Declined <name>" and the group header "declined a command", not "Ran". A question has
 *  its own declined line (B42), so it is left out. */
export function isDeclined(block: ToolBlock): boolean {
  return Boolean(block.result?.isError) && actionKind(block) !== "question" && DECLINED_RE.test(resultText(block)) && !isStoppedByUser(block);
}

/** B358 (a): a call he stopped with Esc while it ran. MEASURED in real transcripts (2.1.3xx): a
 *  stopped command's result is "<error>Command was aborted before completion</error>", another
 *  tool's "Request was aborted."; never "[Request interrupted by user for tool use]" (that is the
 *  row after it). It is the maintainer's choice, not an error: no red, no "N errors", its stat says "stopped".
 *  2.1.358 writes its refusal text there and then takes it back ("Correction to the text above: ..."). */
const STOPPED_RE = /^\s*(<error>\s*)?(Command was aborted before completion|Request was aborted)\.?\s*(<\/error>)?\s*$/;
const STOPPED_CORRECTION_RE = /Correction to the text above: this call was stopped while running\b/;
export function isStoppedByUser(block: ToolBlock): boolean {
  if (!block.result?.isError) return false;
  const text = resultText(block);
  return STOPPED_RE.test(text) || (DECLINED_RE.test(text) && STOPPED_CORRECTION_RE.test(text));
}

/** What Claude Code's "[Request interrupted by user for tool use]" row says, read from the call
 *  above it (the nearest message that draws something):
 *  - "echo" (B324 d): a call he declined - its row already reads "Declined ..."; the line would say
 *    it twice, so it is not drawn;
 *  - "echo" too for a question he declined (B358 b): its row already reads "You declined the
 *    question", and the line under it said it a second time;
 *  - "stopped": any other call (stopped by Esc while it ran) - he declined nothing; the line reads
 *    "Interrupted by user", like a plain Esc;
 *  - null: not that row, or no call above it (the line keeps its "Declined by you"). */
export function interruptRowKind(messages: readonly RenderedMessage[], idx: number): "echo" | "stopped" | null {
  const msg = messages[idx];
  if (!msg || msg.role !== "user" || msg.contentBlocks.length !== 1) return null;
  const only = msg.contentBlocks[0]!;
  if (only.type !== "text" || interruptMarkerOf(only.text) !== "tool") return null;
  let escSent = false;
  for (let i = idx - 1; i >= 0; i -= 1) {
    const prev = messages[i]!;
    if (prev.contentBlocks.length === 0) continue;
    // Mizar's own row of the same Esc: this row is its confirmation, so it is never dropped
    if (prev.role === "system" && prev.contentBlocks.every((b) => b.type === "system" && b.text === INTERRUPT_PENDING_TEXT)) {
      escSent = true;
      continue;
    }
    if (prev.role !== "assistant") return null;
    const last = prev.contentBlocks[prev.contentBlocks.length - 1]!;
    if (last.type !== "tool_use") return null;
    if (escSent) return "stopped";
    if (isDeclined(last)) return "echo";
    return actionKind(last) === "question" ? "echo" : "stopped";
  }
  return null;
}

/** B324: the list as drawn - a decline's echo row dropped, the row after a stopped call marked
 *  (`stoppedCall`). The same array when nothing changes. */
export function settleInterruptRows(messages: RenderedMessage[]): RenderedMessage[] {
  let changed = false;
  const out: RenderedMessage[] = [];
  messages.forEach((m, i) => {
    const kind = interruptRowKind(messages, i);
    if (kind === "echo") {
      changed = true;
      return;
    }
    if (kind === "stopped" && !m.stoppedCall) {
      changed = true;
      out.push({ ...m, stoppedCall: true });
      return;
    }
    out.push(m);
  });
  return changed ? out : messages;
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

// ---------------------------------------------------------------------------
// One row: verb, name, the stat right after the name
// ---------------------------------------------------------------------------

export interface RowTitle {
  verb: string;
  /** The emphasised part: a file name, a command, a skill name. */
  name: string;
  /** Muted text after the name (a subagent's description). */
  suffix?: string;
  /** The full target for the tooltip (a full path, the whole command). */
  full: string;
}

/**
 * B250 A4: what a call that has no result yet is doing - [the verb inside "Waiting for approval:
 * <verb>", the verb while it runs]. Only the kinds whose done form claims an outcome (past tense,
 * +/- counts, an output size); a subagent or a skill keeps its own words while it runs.
 */
const PENDING_VERB: Partial<Record<ActionKind, [string, string]>> = {
  read: ["read", "Reading"],
  image: ["view", "Viewing image"],
  create: ["create", "Creating"],
  edit: ["edit", "Editing"],
  command: ["run", "Running"],
  web: ["fetch", "Fetching"],
};

function pendingVerb(block: ToolBlock, kind: ActionKind): [string, string] | undefined {
  if (kind === "web" && block.toolName === "WebSearch") return ["search the web", "Searching the web"];
  return PENDING_VERB[kind];
}

/** A call still waiting for its result (B250 A4): not done, so drawn in the present tense. */
export function isPendingCall(block: ToolBlock): boolean {
  return !block.result && pendingVerb(block, actionKind(block)) !== undefined;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * B250 A4: is the permission card on screen (its question and the rows it shows) asking about this
 * call? Matched by what the card draws: the file's name, the command's first line, the URL.
 */
export function awaitsApproval(block: ToolBlock, permissionText: string | null | undefined, provenUseId?: string | null): boolean {
  // B618: Claude Code named the call its prompt asks about (Mizar's mod): that call, no other
  if (provenUseId && permissionText) return block.toolUseId === provenUseId && !block.result;
  if (!permissionText || block.result) return false;
  const hay = squash(permissionText);
  const kind = actionKind(block);
  if (kind === "command") {
    const first = squash(inputString(block, "command").split("\n")[0] ?? "");
    return first.length > 0 && hay.includes(first.slice(0, 40));
  }
  const path = inputString(block, "file_path") || inputString(block, "notebook_path");
  if (path) return hay.includes(baseName(path));
  const url = inputString(block, "url");
  if (url) return hay.includes(url.slice(0, 40));
  // B856b (QA C53, 2.1.332): a WebSearch has no url, only its query; Claude Code's card names it
  // twice ('Web Search("tauri 2 release notes")', "Claude wants to search the web for: ...").
  const query = kind === "web" ? squash(inputString(block, "query")) : "";
  return query.length > 0 && hay.includes(query.slice(0, 40));
}

export function rowTitle(block: ToolBlock, opts: { awaitingApproval?: boolean } = {}): RowTitle {
  const title = doneTitle(block);
  const kind = actionKind(block);
  const hb = hookBlockOf(block);
  if (!block.result) {
    const pv = pendingVerb(block, kind);
    if (pv) return { ...title, verb: opts.awaitingApproval ? `Waiting for approval: ${pv[0]}` : pv[1] };
  } else if (hb) {
    // B312: not "Ran" / "Edit failed" - nothing ran; the tooltip carries the reason whole.
    return { ...title, verb: "Hook blocked", full: [title.full, `Blocked by a hook: ${hb.reason}`].filter(Boolean).join("\n") };
  } else if (isDeclined(block)) {
    // B320: not "Ran" / "Create failed" - he said no, nothing ran.
    return { ...title, verb: "Declined" };
  } else if (block.result.isError && (kind === "create" || kind === "edit")) {
    // B250 A11: a failed write or edit changed nothing; its row says so, its stat says why.
    return { ...title, verb: kind === "create" ? "Create failed" : "Edit failed" };
  }
  return title;
}

function doneTitle(block: ToolBlock): RowTitle {
  const kind = actionKind(block);
  const path = inputString(block, "file_path") || inputString(block, "notebook_path") || inputString(block, "path");
  switch (kind) {
    case "read":
      return { verb: "Read", name: baseName(path), full: path };
    case "image":
      return { verb: "Viewed image", name: baseName(path), full: path };
    case "create":
      if (planPathOf(block)) return { verb: "Plan saved", name: baseName(path), full: path };
      return { verb: "Created", name: baseName(path), full: path };
    case "edit":
      if (planPathOf(block)) return { verb: "Plan updated", name: baseName(path), full: path };
      return { verb: "Edited", name: baseName(path), full: path };
    case "command": {
      const cmd = inputString(block, "command");
      const first = cmd.split("\n")[0]!.trim();
      // B250 B17: a background start did not run to the end - "Ran" would claim it did.
      return { verb: isBackgroundStart(block) ? "Started" : "Ran", name: first, full: cmd };
    }
    case "search": {
      const pattern = inputString(block, "pattern");
      const where = inputString(block, "path");
      return {
        verb: block.toolName === "Glob" ? "Listed files" : "Searched",
        name: pattern,
        suffix: where ? `in ${baseName(where)}` : undefined,
        full: where ? `${pattern} in ${where}` : pattern,
      };
    }
    case "web": {
      const target = inputString(block, "url") || inputString(block, "query");
      return { verb: block.toolName === "WebSearch" ? "Searched the web" : "Fetched", name: target, full: target };
    }
    case "agent": {
      const type = inputString(block, "subagent_type") || "agent";
      const desc = inputString(block, "description");
      return { verb: "Started helper", name: desc || type, suffix: desc ? type : undefined, full: `${type}${desc ? ` - ${desc}` : ""}` };
    }
    case "skill": {
      const name = inputString(block, "skill");
      return { verb: "Loaded skill", name, full: name };
    }
    case "todo": {
      const todos = Array.isArray(block.input?.todos) ? (block.input.todos as unknown[]) : [];
      return { verb: "Updated todos", name: `${todos.length} ${todos.length === 1 ? "item" : "items"}`, full: "" };
    }
    case "question":
      return { verb: "Question", name: "", full: "" };
    default: {
      // B786: in Claude Code's words ("Entered plan mode"), not the tool's name
      if (block.toolName === "EnterPlanMode") return { verb: "Entered plan mode", name: "", full: "" };
      const scheduled = scheduleTitle(block);
      if (scheduled) return scheduled;
      if (isMcpTool(block.toolName)) {
        // B497: every argument, as Claude Code prints them; the row cuts the line, the tooltip has all.
        return { verb: toolDisplayName(block.toolName), name: mcpArgs(block.input).replace(/\s*\n\s*/g, " "), full: mcpArgs(block.input, "\n") };
      }
      // A tool this switch has no words for still says its own name (s845).
      const firstString = Object.values(block.input ?? {}).find((v) => typeof v === "string" && v.trim()) as
        | string
        | undefined;
      return { verb: toolDisplayName(block.toolName) || "unknown tool", name: firstString?.split("\n")[0] ?? "", full: firstString ?? "" };
    }
  }
}

// ---------------------------------------------------------------------------
// B271: Claude Code's own schedule - ScheduleWakeup, CronCreate, TaskStop
// ---------------------------------------------------------------------------
//
// Their classic widgets could not be reached once the Classic view went and B264 removed them, so
// these calls drew a bare action row (the tool name and its first input string). The row's name
// now carries what the widgets said. Payloads measured on CC 2.1.270 / 2.1.272 (the s836 / s839
// tests, recovered from git history):
//   ScheduleWakeup  input { delaySeconds, prompt, reason } | { stop: true }
//                   toolUseResult { scheduledFor, clampedDelaySeconds, wasClamped[, stopped, cancelledWakeups] }
//   CronCreate      input { cron, prompt }; toolUseResult { id, humanSchedule, recurring, durable }
//   TaskStop        input { task_id }; toolUseResult { message, task_id, task_type, command }
// The verb stays the tool's own name (the s845 contract: no tool row without it).

/** The call's `toolUseResult`: the record's meta, else a JSON object in the result text (the
 *  wakeup's result block itself is that JSON). Null when neither holds one. */
function resultObject(block: ToolBlock): Record<string, unknown> | null {
  const meta = block.result?.meta;
  if (meta && typeof meta === "object" && Object.keys(meta).length > 0) return meta;
  const text = resultText(block).trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** "in 45m (clamped from 2h) · reason" - the delay that will REALLY happen (Claude Code may clamp
 *  the one asked for); a stop call: "stopped · 2 cancelled". Nothing known: no invented time. */
export function wakeupSummary(input: Record<string, unknown>, res: Record<string, unknown> | null): string {
  if (input?.stop === true || res?.stopped === true) {
    const n = num(res?.cancelledWakeups) ?? 0;
    return n > 0 ? `stopped · ${n} cancelled` : "stopped";
  }
  const requested = num(input?.delaySeconds) ?? null;
  const actual = num(res?.clampedDelaySeconds) ?? requested;
  const reason = str(input?.reason) || null;
  if (actual === null) return reason ?? "scheduled";
  const clamped =
    res?.wasClamped === true && requested !== null && requested !== actual ? ` (clamped from ${compactDuration(requested * 1000)})` : "";
  return `in ${compactDuration(actual * 1000)}${clamped}${reason ? ` · ${reason}` : ""}`;
}

/** "scheduled: Every 30 minutes · recurring" in Claude Code's own words; without them the cron
 *  expression that was asked for, never a re-derived schedule. */
export function cronSummary(input: Record<string, unknown>, res: Record<string, unknown> | null): string {
  const when = str(res?.humanSchedule) || str(input?.cron);
  if (!when) return "scheduled";
  const repeat = res?.recurring === true ? " · recurring" : res?.recurring === false ? " · once" : "";
  return `scheduled: ${when}${repeat}`;
}

/** "stopped local_agent · <command>" from the result; null when the result names neither. */
export function stoppedTaskLine(res: Record<string, unknown> | null): string | null {
  const type = str(res?.task_type);
  const command = str(res?.command).split("\n")[0]!;
  if (!type && !command) return null;
  return `stopped ${type || "task"}${command ? ` · ${command}` : ""}`;
}

function scheduleTitle(block: ToolBlock): RowTitle | null {
  const input = block.input ?? {};
  const failed = block.result?.isError === true;
  const res = failed ? null : resultObject(block);
  switch (block.toolName) {
    case "ScheduleWakeup": {
      const name = wakeupSummary(input, res);
      const at = num(res?.scheduledFor);
      const when = at && at > 0 ? clockOf(at) : null;
      return { verb: "ScheduleWakeup", name, full: when ? `${name}\nClaude Code wakes this session at ${when}` : name };
    }
    case "CronCreate": {
      const name = cronSummary(input, res);
      const cron = str(input.cron);
      return { verb: "CronCreate", name, full: cron && !name.includes(cron) ? `${name}\ncron ${cron}` : name };
    }
    case "Monitor": {
      // B492: Claude Code draws `Monitor(<description>) ⎿ Monitor started · task <id> · timeout 120s`;
      // the row named the raw command. Its description is the name, the start is the stat.
      const command = str(input.command);
      const name = str(input.description) || command.split("\n")[0]!.trim();
      const start = monitorStartLine(block);
      return { verb: "Monitor", name, full: [name, command && command !== name ? command : "", start ?? ""].filter(Boolean).join("\n") };
    }
    case "TaskStop": {
      const line = stoppedTaskLine(res);
      if (!line) return null;
      const id = str(res?.task_id) || str(input.task_id) || str(input.shell_id);
      return { verb: "TaskStop", name: line, full: id ? `${line}\ntask ${id}` : line };
    }
    default:
      return null;
  }
}

/** B492: `started · task <id> · timeout 120s` (Claude Code's words), or null before / on a failed start. */
export function monitorStartLine(block: ToolBlock): string | null {
  if (block.toolName !== "Monitor" || !block.result || block.result.isError) return null;
  const res = resultObject(block);
  const text = resultText(block);
  const id = str(res?.taskId) || /Monitor started \(task\s+([A-Za-z0-9_-]+)/i.exec(text)?.[1] || "";
  const ms = num(res?.timeoutMs) ?? num(block.input?.timeout_ms);
  const timeout = res?.persistent === true ? "no timeout" : ms && ms > 0 ? `timeout ${Math.round(ms / 1000)}s` : "";
  return ["started", id ? `task ${id}` : "", timeout].filter(Boolean).join(" · ");
}

export function resultText(block: ToolBlock): string {
  const c = block.result?.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c
      .map((p) => (p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : ""))
      .join("\n");
  }
  return "";
}

function countLines(text: string): number {
  if (!text) return 0;
  const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
  return trimmed === "" ? 0 : trimmed.split("\n").length;
}

/** Claude Code's own Read metadata (`toolUseResult.file`), when the transcript carries it. */
function readMeta(block: ToolBlock): { numLines?: number; startLine?: number; totalLines?: number } {
  const file = block.result?.meta?.file;
  if (!file || typeof file !== "object") return {};
  const f = file as Record<string, unknown>;
  const num = (k: string) => (typeof f[k] === "number" ? (f[k] as number) : undefined);
  return { numLines: num("numLines"), startLine: num("startLine"), totalLines: num("totalLines") };
}

/**
 * +added / -removed of an Edit / Write: the APPLIED patch when the result carries one (matches the
 * diff box; the input's old/new strings can be whole blocks), else the input strings.
 */
function editStats(block: ToolBlock): { added: number; removed: number } | null {
  let added = 0;
  let removed = 0;
  for (const h of hunksFromPatch(block.result?.meta?.structuredPatch)) {
    for (const r of h) {
      if (r.t === "add") added++;
      else if (r.t === "del") removed++;
    }
  }
  if (added + removed > 0) return { added, removed };
  if (block.toolName === "NotebookEdit") return notebookStats(block);
  return computeEditDiffStats(block.toolName, block.input ?? {});
}

function sourceLines(text: string): number {
  return text === "" ? 0 : text.replace(/\n$/, "").split("\n").length;
}

/** The source of the cell a NotebookEdit targeted, read from the notebook as it was before
 *  (`original_file` on Claude Code's result). Null when the result does not carry it. */
function oldCellSource(block: ToolBlock): string | null {
  const raw = block.result?.meta?.original_file;
  if (typeof raw !== "string") return null;
  let cells: unknown;
  try {
    cells = (JSON.parse(raw) as { cells?: unknown }).cells;
  } catch {
    return null;
  }
  if (!Array.isArray(cells)) return null;
  const id = inputString(block, "cell_id") || (typeof block.result?.meta?.cell_id === "string" ? (block.result.meta.cell_id as string) : "");
  let cell = cells.find((c) => c && typeof c === "object" && (c as { id?: unknown }).id === id) as { source?: unknown } | undefined;
  const byIndex = /^cell-(\d+)$/.exec(id);
  if (!cell && byIndex) cell = cells[Number(byIndex[1])] as { source?: unknown } | undefined;
  if (!cell) return null;
  const src = cell.source;
  if (typeof src === "string") return src;
  return Array.isArray(src) ? src.filter((s) => typeof s === "string").join("") : null;
}

/**
 * B250 A11: +added -removed of a NotebookEdit - the new source is added, the replaced (or deleted)
 * cell's old source is removed. Claude Code's input names it `new_source`; `new_string` is read too.
 */
function notebookStats(block: ToolBlock): { added: number; removed: number } {
  const mode = inputString(block, "edit_mode") || "replace";
  const src = inputString(block, "new_source") || inputString(block, "new_string");
  const added = mode === "delete" ? 0 : sourceLines(src);
  const old = mode === "insert" ? null : oldCellSource(block);
  return { added, removed: old === null ? 0 : sourceLines(old) };
}

/** Claude Code's answer when the operator said no to a permission prompt. B320 review: anchored at
 *  the start of the result (bare, or "Error: " / inside <tool_use_error>), so a command that really
 *  failed and whose output merely quotes the phrase (a test run, a grep over transcripts) is not
 *  taken for a decline. */
// "Permission to use ... has been denied" is not his click: a deny rule or the don't-ask mode
// refused the call. It reads "Declined" too (nothing ran); no behaviour hangs on the difference.
const DECLINED_RE =
  /^\s*(<tool_use_error>\s*)?(Error:\s*)?(The user doesn't want to proceed|The tool use was rejected|Permission to use .* (was|has been) denied)/i;

/** One line of a result for a row's stat: tags gone, first non-empty line, cut to `max`. */
function oneLine(text: string, max: number): string {
  const line = text
    .replace(/<\/?tool_use_error>/g, "")
    // "InputValidationError: X failed due to the following issue:\n<the issue>" - the issue is the news.
    .replace(/^\s*InputValidationError:[^\n]*following issues?:\s*\n/i, "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "");
  if (!line) return "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** B250 B20: why a command failed - its first stderr line (the result's own, else the text after
 *  "Exit code N"). */
function failureLine(block: ToolBlock, text: string, max: number): string {
  const stderr = block.result?.meta?.stderr;
  if (typeof stderr === "string" && stderr.trim()) return oneLine(stderr, max);
  return oneLine(text.replace(/^\s*Exit code \d+\s*$/im, ""), max);
}

/** B250 A20: Claude Code's stand-in for "the command printed nothing" - not a line of output. */
const NO_OUTPUT_RE = /^\s*\((?:Bash|PowerShell|Command|Shell) completed with no output\)\s*$/i;

/** The lines a command printed: its own stdout + stderr when the result carries them. */
function outputLines(block: ToolBlock, text: string): number {
  const meta = block.result?.meta;
  if (meta && typeof meta.stdout === "string") {
    return countLines(meta.stdout) + (typeof meta.stderr === "string" ? countLines(meta.stderr) : 0);
  }
  return NO_OUTPUT_RE.test(text) ? 0 : countLines(text);
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** B250 A16: a fetch's answer as Claude Code reports it ("Received 577 bytes (200 OK)"):
 *  "200 OK · 577 bytes", read from `toolUseResult` { code, codeText, bytes }. */
function fetchStat(block: ToolBlock): RowStat | null {
  const meta = block.result?.meta;
  const code = num(meta?.code);
  const bytes = num(meta?.bytes);
  if (code === undefined && bytes === undefined) return null;
  const status = code !== undefined ? `${code}${typeof meta?.codeText === "string" && meta.codeText ? ` ${meta.codeText}` : ""}` : "";
  const size = bytes === undefined ? "" : bytes < 1024 ? `${bytes} ${bytes === 1 ? "byte" : "bytes"}` : formatKb(bytes);
  const text = [status, size].filter(Boolean).join(" · ");
  return { kind: code !== undefined && code >= 400 ? "error" : "text", text };
}

/** B250 B19: a web search's figures, as Claude Code's "Did 2 searches in 7s": the searches, and
 *  the result links its `toolUseResult.results` carries ({ content: [{ title, url }] } entries). */
function searchStat(block: ToolBlock): RowStat | null {
  const meta = block.result?.meta;
  const searches = num(meta?.searchCount);
  let links = 0;
  let sawLinks = false;
  if (Array.isArray(meta?.results)) {
    for (const r of meta.results as unknown[]) {
      const content = r && typeof r === "object" ? (r as { content?: unknown }).content : undefined;
      if (!Array.isArray(content)) continue;
      sawLinks = true;
      links += content.filter((c) => c && typeof c === "object" && typeof (c as { url?: unknown }).url === "string").length;
    }
  }
  const parts: string[] = [];
  if (searches !== undefined) parts.push(searches === 1 ? "1 search" : `${searches} searches`);
  if (sawLinks) parts.push(links === 1 ? "1 result" : `${links} results`);
  return parts.length ? { kind: "text", text: parts.join(" · ") } : null;
}

export type RowStat =
  | { kind: "text"; text: string }
  | { kind: "diff"; added: number; removed: number }
  | { kind: "passed"; text: string }
  | { kind: "error"; text: string };

/**
 * The stat that sits right AFTER the name:
 *   full read    -> "188 lines" (no range)
 *   partial read -> "lines 40-120 of 188" ("of N" only when the total is known)
 *   edit/create  -> +a -r
 *   script/cmd   -> its output size in lines (what entered the context), "N passed" for tests,
 *                   "exit N" on an error
 */
export function rowStat(
  block: ToolBlock,
  /** B581: how this call's background dispatch ended, by its `<task-notification>` (`backgroundDispatchOutcomes`);
   *  `undefined` = no notification names it yet, `null` = one did, without a status. */
  backgroundOutcome?: AgentOutcome | null,
): RowStat | null {
  const kind = actionKind(block);
  // T1876 item 1: a result that carries a picture states the picture's size, whatever the tool.
  const images = resultImages(block.result?.content);
  if (images.length > 0) return { kind: "text", text: imagesStat(images) };
  // B312: a hook's refusal - its reason, never the hook's command line or "exit N".
  const hb = hookBlockOf(block);
  if (hb) return { kind: "error", text: oneLine(hb.reason, STAT_MAX) || "blocked" };
  // B320: the verb says he declined it; a "declined" stat would repeat it (the row stays red).
  if (isDeclined(block)) return null;
  // B358 (a): stopped by him, not failed
  if (isStoppedByUser(block)) return { kind: "text", text: "stopped" };
  if (kind === "read") {
    if (!block.result || block.result.isError) return null;
    const meta = readMeta(block);
    const offset = typeof block.input?.offset === "number" ? (block.input.offset as number) : undefined;
    const limit = typeof block.input?.limit === "number" ? (block.input.limit as number) : undefined;
    const pages = inputString(block, "pages");
    if (pages) return { kind: "text", text: `pages ${pages}` };
    const got = meta.numLines ?? countLines(resultText(block));
    const partial =
      offset !== undefined ||
      limit !== undefined ||
      (meta.totalLines !== undefined && meta.numLines !== undefined && meta.numLines < meta.totalLines);
    if (!partial) return got > 0 ? { kind: "text", text: `${got} ${got === 1 ? "line" : "lines"}` } : null;
    const from = meta.startLine ?? offset ?? 1;
    const to = from + Math.max(got, 1) - 1;
    const of = meta.totalLines !== undefined ? ` of ${meta.totalLines}` : "";
    return { kind: "text", text: `lines ${from}-${to}${of}` };
  }
  if (kind === "edit" || kind === "create") {
    // B250 A4: no result yet = nothing written yet; the counts would claim an outcome.
    if (!block.result) return null;
    if (block.result.isError) {
      // B250 A11: a failed write / edit changed nothing - the reason, never the input's counts.
      const text = resultText(block);
      return { kind: "error", text: oneLine(text, STAT_MAX) || "error" };
    }
    // B250 A17: the plan is not a project file; its line counts are no change to the project.
    if (planPathOf(block)) return null;
    const s = editStats(block);
    return s && (s.added > 0 || s.removed > 0) ? { kind: "diff", added: s.added, removed: s.removed } : null;
  }
  if (kind === "web" && block.result && !block.result.isError) {
    const web = block.toolName === "WebSearch" ? searchStat(block) : fetchStat(block);
    if (web) return web;
  }
  if (block.toolName === "Monitor" && block.result && !block.result.isError) {
    const start = monitorStartLine(block);
    // The row's stat stays short: the task id is in the tooltip.
    if (start) return { kind: "text", text: start.replace(/ · task [^ ]+/, "") };
  }
  if (kind === "command") {
    if (!block.result) return null;
    // B250 B17: a background start printed only Claude Code's note; the command runs on.
    if (isBackgroundStart(block)) return { kind: "text", text: "in background" };
    const text = resultText(block);
    if (block.result.isError) {
      const m = /exit code (\d+)/i.exec(text);
      const head = m ? `exit ${m[1]}` : "error";
      // B250 B20: the stderr line that explains the failure, without a click.
      const why = failureLine(block, text, STAT_MAX - head.length - 3);
      return { kind: "error", text: why ? `${head} · ${why}` : head };
    }
    // B250 B10: an output Claude Code saved to a file - its size as CC phrased it, not the lines
    // of its note and 2 KB preview.
    const persisted = parsePersistedOutput(text);
    if (persisted) return { kind: "text", text: persisted.size ? `output ${persisted.size} · saved to file` : "output saved to file" };
    const bash = summarizeBashEditDiff(block.result.meta);
    if (bash && (bash.added > 0 || bash.removed > 0)) return { kind: "diff", added: bash.added, removed: bash.removed };
    if (commandKind(inputString(block, "command")) === "tests") {
      const m = /Tests?\s+(\d+)\s+passed|(\d+)\s+passed/.exec(text);
      if (m) return { kind: "passed", text: `${m[1] ?? m[2]} passed` };
    }
    const n = outputLines(block, text);
    return n > 0 ? { kind: "text", text: `output ${n} ${n === 1 ? "line" : "lines"}` } : null;
  }
  // B573 (f): as a background command's row says so (B250 B17), a backgrounded subagent's does
  // B581: ...until its `<task-notification>` lands; then the row says how it ended (the notification's
  // status), and with no status on record it carries no tag at all rather than a guess.
  if (kind === "agent" && isBackgroundAgent(block)) {
    if (backgroundOutcome === undefined) return { kind: "text", text: "in background" };
    if (backgroundOutcome === null) return null;
    return { kind: "text", text: `${backgroundOutcome} in background` };
  }
  if (block.result?.isError) return { kind: "error", text: "error" };
  return null;
}

// ---------------------------------------------------------------------------
// The group header: a list of what the group did
// ---------------------------------------------------------------------------

/** A path a command names (often relative) is the same file as a full path in the set. */
function samePathIn(set: Set<string>, p: string): boolean {
  // B573 review: `./x.txt` and `x.txt` are one file.
  const q = p.replace(/^(?:\.[\\/])+/, "");
  for (const e of set) {
    const f = e.replace(/^(?:\.[\\/])+/, "");
    if (f === q || f.endsWith(`/${q}`) || f.endsWith(`\\${q}`)) return true;
  }
  return false;
}

export interface HeaderPhrase {
  text: string;
  /** Rendered after the text as (+a -r). */
  diff?: { added: number; removed: number };
}

export interface GroupHeader {
  phrases: HeaderPhrase[];
  /** Calls that failed - a declined call is not one (B324). */
  errors: number;
  running: boolean;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : `${n} ${many}`;
}

/** Up to three files by name, more by their number; a call that named none stands in the set as "?<its id>". */
function filesText(paths: ReadonlySet<string>): string {
  const names = [...paths].map(baseName);
  const named = names.length <= 3 && new Set(names).size === names.length && [...paths].every((p) => !p.startsWith("?"));
  return named ? joinAnd(names) : plural(paths.size, "1 file", "files");
}

function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

export function buildGroupHeader(items: readonly GroupItem[]): GroupHeader {
  const tools = items.filter((i): i is Extract<GroupItem, { kind: "tool" }> => i.kind === "tool").map((i) => i.block);
  const readPaths = new Set<string>();
  let images = 0;
  const created = new Set<string>();
  const edited = new Set<string>();
  let added = 0;
  let removed = 0;
  const commands = new Map<CommandKind, number>();
  let searches = 0;
  let web = 0;
  let agents = 0;
  const skills: string[] = [];
  let todos = 0;
  const others = new Map<string, number>();
  let errors = 0;
  let running = false;
  // B250 A4: calls with no result yet are counted apart, in the present tense, with no counts.
  // B314: by distinct file for a read / create / edit (two pending edits of one file are one file).
  const pending = new Map<ActionKind | "websearch", Set<string>>();
  let hookBlocked = 0;
  let hookBlockedCommands = 0;
  let declined = 0;
  let declinedCommands = 0;
  let planSaved = false;
  let planUpdated = false;
  // B786 (qa-run C15): Claude Code draws "Entered plan mode"; the group named the tool instead
  let enteredPlan = false;
  let background = 0;
  for (const b of tools) {
    // B250 A16: Claude Code's plumbing is not an action of the group.
    if (isHiddenTool(b.toolName)) continue;
    if (b.toolName === "EnterPlanMode" && b.result && !b.result.isError) {
      enteredPlan = true;
      continue;
    }
    // B324 (a): a call he declined is his own choice, not an error - out of the "N errors" count
    // (its row keeps the cross icon and red style; the header says "declined a command").
    if (b.result?.isError && !isDeclined(b) && !isStoppedByUser(b)) errors += 1;
    if (!b.result) running = true;
    const kind = actionKind(b);
    if (isPendingCall(b)) {
      const k = kind === "web" && b.toolName === "WebSearch" ? "websearch" : kind;
      const byPath = kind === "read" || kind === "create" || kind === "edit";
      const key = (byPath && (inputString(b, "file_path") || inputString(b, "notebook_path"))) || b.toolUseId;
      const set = pending.get(k) ?? new Set<string>();
      set.add(key);
      pending.set(k, set);
      continue;
    }
    // B312: a call a hook blocked never ran - not a command run, not a file read or changed.
    if (hookBlockOf(b)) {
      hookBlocked += 1;
      if (kind === "command") hookBlockedCommands += 1;
      continue;
    }
    // B320: a call he declined never ran either.
    if (isDeclined(b)) {
      declined += 1;
      if (kind === "command") declinedCommands += 1;
      continue;
    }
    // B250 A11: a failed write / edit changed nothing - it is an error, not a file in the totals.
    if (b.result?.isError && (kind === "create" || kind === "edit")) continue;
    // B250 A17: the plan is not a project file - out of the created / edited counts.
    if (planPathOf(b)) {
      if (kind === "create") planSaved = true;
      else planUpdated = true;
      continue;
    }
    // B250 B17: a background start is not a finished command.
    if (isBackgroundStart(b)) {
      background += 1;
      continue;
    }
    const path = inputString(b, "file_path") || inputString(b, "notebook_path");
    switch (kind) {
      case "read":
        readPaths.add(path || `?${b.toolUseId}`);
        break;
      case "image":
        images += 1;
        break;
      case "create":
        created.add(path || `?${b.toolUseId}`);
        break;
      case "edit": {
        edited.add(path || `?${b.toolUseId}`);
        const s = editStats(b);
        if (s) {
          added += s.added;
          removed += s.removed;
        }
        break;
      }
      case "command": {
        const ck = commandKind(inputString(b, "command"));
        commands.set(ck, (commands.get(ck) ?? 0) + 1);
        // A command that edits files is an edit too (s835): its files join the edited count.
        const bash = summarizeBashEditDiff(b.result?.meta);
        if (bash) {
          for (const f of bash.files) edited.add(f.path);
          added += bash.added;
          removed += bash.removed;
        }
        // B573 (j) / B585 (17): an in-place edit (`sed -i`) edits its file; a redirect or `tee` is the
        // command's own business - Claude Code says "Ran 1 shell command" for `echo qa > note-a.txt`,
        // and the row's details keep the command whole.
        // One that failed (GNU `sed -i` on a Mac) edited nothing but what Claude Code measured above.
        for (const w of b.result?.isError ? [] : parseBashWrites(inputString(b, "command"))) {
          if (w.how === "edit" && !samePathIn(edited, w.path)) edited.add(w.path);
        }
        break;
      }
      case "search":
        searches += 1;
        break;
      case "web":
        web += 1;
        break;
      case "agent":
        agents += 1;
        break;
      case "skill":
        skills.push(inputString(b, "skill"));
        break;
      case "todo":
        todos += 1;
        break;
      case "question":
        break;
      default: {
        // B314: an MCP tool by its server and tool, not its raw id.
        const name = toolDisplayName(b.toolName);
        others.set(name, (others.get(name) ?? 0) + 1);
      }
    }
  }
  const phrases: HeaderPhrase[] = [];
  if (readPaths.size) phrases.push({ text: `read ${filesText(readPaths)}` });
  if (images) phrases.push({ text: `viewed ${plural(images, "an image", "images")}` });
  if (created.size) phrases.push({ text: `created ${filesText(created)}` });
  if (edited.size) {
    phrases.push({
      text: `edited ${filesText(edited)}`,
      diff: added > 0 || removed > 0 ? { added, removed } : undefined,
    });
  }
  if (commands.size) {
    const words: string[] = [];
    const order: CommandKind[] = ["script", "tests", "lint", "build", "git", "command"];
    for (const k of order) {
      const n = commands.get(k);
      if (!n) continue;
      if (k === "script") words.push(plural(n, "a script", "scripts"));
      else if (k === "tests") words.push("tests");
      else if (k === "lint") words.push("lint");
      else if (k === "build") words.push(plural(n, "a build", "builds"));
      else if (k === "git") words.push("git");
      else words.push(plural(n, "a command", "commands"));
    }
    phrases.push({ text: `ran ${joinAnd(words)}` });
  }
  if (background) phrases.push({ text: `started ${plural(background, "a command", "commands")} in background` });
  if (enteredPlan) phrases.push({ text: "entered plan mode" });
  if (planSaved) phrases.push({ text: "saved the plan" });
  else if (planUpdated) phrases.push({ text: "updated the plan" });
  if (searches) phrases.push({ text: `searched ${plural(searches, "once", "times")}` });
  if (web) phrases.push({ text: `browsed the web${web > 1 ? ` ${web} times` : ""}` });
  if (agents) phrases.push({ text: `started ${plural(agents, "a helper", "helpers")}` });
  if (skills.length) {
    phrases.push({ text: skills.length === 1 ? `loaded skill ${skills[0]}` : `loaded ${skills.length} skills` });
  }
  if (todos) phrases.push({ text: "updated todos" });
  if (hookBlocked) {
    const what = hookBlockedCommands === hookBlocked ? plural(hookBlocked, "a command", "commands") : plural(hookBlocked, "a call", "calls");
    phrases.push({ text: `hook blocked ${what}` });
  }
  if (declined) {
    const what = declinedCommands === declined ? plural(declined, "a command", "commands") : plural(declined, "a call", "calls");
    phrases.push({ text: `declined ${what}` });
  }
  // An identifier (a tool's own name, an MCP server) keeps its case when it opens the header.
  const keepCase = phrases.length === 0 && others.size > 0;
  for (const [name, n] of others) phrases.push({ text: n === 1 ? name : `${name} x${n}` });
  const p = (k: ActionKind | "websearch") => pending.get(k)?.size ?? 0;
  if (p("read")) phrases.push({ text: `reading ${plural(p("read"), "1 file", "files")}` });
  if (p("image")) phrases.push({ text: `viewing ${plural(p("image"), "an image", "images")}` });
  if (p("create")) phrases.push({ text: `creating ${plural(p("create"), "1 file", "files")}` });
  if (p("edit")) phrases.push({ text: `editing ${plural(p("edit"), "1 file", "files")}` });
  if (p("command")) phrases.push({ text: `running ${plural(p("command"), "a command", "commands")}` });
  if (p("web") || p("websearch")) phrases.push({ text: "browsing the web" });
  if (phrases.length > 0 && !keepCase) {
    const first = phrases[0]!;
    phrases[0] = { ...first, text: first.text.charAt(0).toUpperCase() + first.text.slice(1) };
  }
  return { phrases, errors, running };
}

/**
 * B484 / B858a (DESIGN "Say a thing once"): whether a one-step group's header would only repeat its
 * row. One phrase says the row's verb again; its (+a -r) is the row's own diff stat when the numbers
 * match (the row opens to the same diff); "1 error" is the row's own error stat. The header stays
 * when it says more: two phrases (declined, a hook blocked it), a diff or an error count the row
 * does not show. qa-run C03 drew "Edited 1 file (+1 -1)" above "Edited notes.txt +1 -1", and the
 * header then folded away the file name once the turn ended (B415); C33 "Ran a command · 1 error"
 * above "Ran sleep 30 · error · Blocked: ...".
 */
export function headerRepeatsRow(header: GroupHeader, block: ToolBlock): boolean {
  if (header.phrases.length > 1) return false;
  if (header.phrases.length === 0 && header.errors === 0) return false;
  const stat = rowStat(block);
  const diff = header.phrases[0]?.diff;
  if (diff && !(stat?.kind === "diff" && stat.added === diff.added && stat.removed === diff.removed)) return false;
  if (header.errors > 0 && !(header.errors === 1 && stat?.kind === "error")) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Durations and token figures
// ---------------------------------------------------------------------------

/** "0.3 s" / "42 s" / "1m 15s" - the mock's scale. */
export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "";
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s - m * 60)}s`;
}

interface ToolTimes {
  start: Map<string, number>;
  end: Map<string, number>;
  /** B289: the result's byte count and a script's reads, by call - one pass per events array, so
   *  a row's facts are O(1) lookups and every mounted row does not scan the log on each event. */
  bytes: Map<string, number>;
  reads: Map<string, string[]>;
}

const timesCache = new WeakMap<readonly ObservabilityEvent[], ToolTimes>();

function toolTimes(events: readonly ObservabilityEvent[]): ToolTimes {
  const hit = timesCache.get(events);
  if (hit) return hit;
  const start = new Map<string, number>();
  const end = new Map<string, number>();
  const bytes = new Map<string, number>();
  const reads = new Map<string, string[]>();
  for (const e of events) {
    if ((e.kind === "tool" || e.kind === "skill" || e.kind === "file_read") && !start.has(e.tool_use_id)) {
      start.set(e.tool_use_id, e.timestamp);
    } else if (e.kind === "tool_result") {
      end.set(e.tool_use_id, e.timestamp);
      if (!bytes.has(e.tool_use_id)) bytes.set(e.tool_use_id, e.bytes);
    }
    if (e.kind === "file_read" && e.scope) {
      const list = reads.get(e.tool_use_id) ?? [];
      list.push(`${e.file_path} (${e.scope})`);
      reads.set(e.tool_use_id, list);
    }
  }
  const out = { start, end, bytes, reads };
  timesCache.set(events, out);
  return out;
}

/** The byte count of a call's result (the first `tool_result` event for it), or null. */
export function toolResultBytes(events: readonly ObservabilityEvent[] | undefined, toolUseId: string): number | null {
  if (!events) return null;
  return toolTimes(events).bytes.get(toolUseId) ?? null;
}

const NO_READS: readonly string[] = [];

/** The files a script read on the command's behalf ("path (scope)"), in order; the same array for
 *  the same events array, so a selector can compare it by identity. */
export function toolScriptReads(events: readonly ObservabilityEvent[] | undefined, toolUseId: string): readonly string[] {
  if (!events) return NO_READS;
  return toolTimes(events).reads.get(toolUseId) ?? NO_READS;
}

/** How long one call took: its result's timestamp minus its call's. `null` = not both recorded. */
export function toolDurationMs(events: readonly ObservabilityEvent[] | undefined, toolUseId: string): number | null {
  if (!events) return null;
  const t = toolTimes(events);
  const a = t.start.get(toolUseId);
  const b = t.end.get(toolUseId);
  return a !== undefined && b !== undefined && b >= a ? b - a : null;
}

/** Below this a group's span is not a measurement: calls and results read from the transcript in
 *  one pass share a timestamp. */
export const GROUP_DURATION_FLOOR_MS = 50;

/**
 * How long a group of actions took (T1843 M9). Calls are only known once the model finished writing
 * them, so first-call-to-last-result missed the deciding time: the span starts at the previous event
 * in the SAME turn, else at the first call. Under `GROUP_DURATION_FLOOR_MS` -> null, never "0.0 s".
 */
export function groupDurationMs(events: readonly ObservabilityEvent[] | undefined, toolUseIds: readonly string[]): number | null {
  if (!events || toolUseIds.length === 0) return null;
  const t = toolTimes(events);
  const ids = new Set(toolUseIds);
  let lo = Infinity;
  let hi = -Infinity;
  for (const id of toolUseIds) {
    const a = t.start.get(id);
    const b = t.end.get(id);
    if (a !== undefined) lo = Math.min(lo, a);
    if (b !== undefined) hi = Math.max(hi, b);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return null;
  const first = events.find(
    (e) => (e.kind === "tool" || e.kind === "skill" || e.kind === "file_read") && ids.has(e.tool_use_id),
  );
  let start = lo;
  if (first && first.turn > 0) {
    let prev = -Infinity;
    for (const e of events) {
      if (e.turn !== first.turn || e.timestamp >= lo) continue;
      if ("tool_use_id" in e && ids.has(e.tool_use_id)) continue;
      prev = Math.max(prev, e.timestamp);
    }
    if (Number.isFinite(prev)) start = prev;
  }
  const span = hi - start;
  return span >= GROUP_DURATION_FLOOR_MS ? span : null;
}

// ---------------------------------------------------------------------------
// The Context panel's numbers
// ---------------------------------------------------------------------------

/** chars-per-token: this session's calibration when it has one, else the s811 estimate (3.5). */
export function charsPerTokenOf(events: readonly ObservabilityEvent[] | undefined): { cpt: number; calibrated: boolean } {
  const c = calibrationOf(events).charsPerToken;
  return c !== null && c > 0 ? { cpt: c, calibrated: true } : { cpt: 3.5, calibrated: false };
}

const START_TITLES: Record<string, string> = {
  prompt_snapshot: "System prompt (as the model saw it)",
  skill_listing: "Skill catalogue",
  agent_listing: "Agent catalogue",
  deferred_tools: "Deferred tools (incl. MCP)",
  mcp_instructions: "MCP server instructions",
  session_context: "Session context",
};

/** T1876: Claude Code's own attachments, short titles for the narrow panel. */
const ATTACHMENT_TITLES: Record<string, string> = {
  total_tokens_reminder: "Token budget reminder",
  environment: "Environment info",
  model: "Model info",
  date: "Date",
  remote_session_change: "Remote session change",
};

const INJECTED_TITLES: Record<string, string> = {
  "system-reminder": "System reminder",
  "system-notification": "File note",
};

/** The loads the tables above do not name (the others are covered there first). */
const LOAD_TITLES: Record<string, string> = {
  instructions: "Instructions loaded",
};

/**
 * T1876: a load or an injection named in words, never its wire type. An unknown type is de-snaked
 * ("foo_bar" -> "Foo bar") so a new Claude Code attachment is still readable.
 */
export function loadTitle(label: string): string {
  if (label.startsWith("hook ")) return `Hook ${label.slice(5)}`;
  const known = START_TITLES[label] ?? ATTACHMENT_TITLES[label] ?? INJECTED_TITLES[label] ?? LOAD_TITLES[label];
  if (known) return known;
  const words = label.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : label;
}
