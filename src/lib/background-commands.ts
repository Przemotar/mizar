// B6 (owner request, 2026-09-28) - what a session started in the background and is still waiting on.
//
// Until now only the END of a background command was drawn (BackgroundCommandRow, from the
// `<task-notification>`); while it ran the pane showed nothing. The START is already in the
// conversation:
//
//   assistant  tool_use Bash { command, description, run_in_background: true }
//   its result "Command running in background with ID: <id>. Output is being written to: <path>. …"
//              (live results may also carry `toolUseResult.backgroundTaskId`; a foreground command
//              that hit its timeout is moved to the background and carries only that field)
//   later      user <task-notification><task-id><id></task-id>…<status>completed|failed|killed…
//
// A command is RUNNING from its start until a notification names its task id, or the session's
// own TaskStop/KillShell for that id comes back without an error. Pure: derived from the message
// list the pane already holds.

import type { RenderedMessage } from "@/lib/claude-session";
import { isTaskNotificationText, monitorNoticeOf, parseTaskNotification, taskNotificationIds } from "@/lib/task-notification";

export interface RunningBackgroundCommand {
  taskId: string;
  /** B492: a Bash `run_in_background` command, or a Monitor (Claude Code counts them apart:
   *  `1 shell, 1 monitor`). */
  kind: "shell" | "monitor";
  toolUseId: string;
  /** `input.description`, or the command's first line when the model gave none. */
  description: string;
  command: string;
  /** Absolute path Claude Code writes the output to; null when the result did not name one. */
  outputFile: string | null;
  /** Epoch ms of the message that started it. */
  startedAt: number;
  /** B492: a non-persistent monitor's `timeoutMs` - it stops by then even if no notice comes. */
  timeoutMs?: number | null;
}

const STOP_TOOLS = /^(TaskStop|KillShell|KillBash)$/;

function resultText(content: string | unknown[] | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : ""))
    .join("\n");
}

/** `Command running in background with ID: <id>. Output is being written to: <path>. …` */
export function parseBackgroundStart(text: string): { taskId: string | null; outputFile: string | null } {
  const id = /running in background with ID:\s*([A-Za-z0-9_-]+)/i.exec(text)?.[1] ?? null;
  let outputFile: string | null = null;
  const line = /Output is being written to:[ \t]*([^\r\n]+)/i.exec(text)?.[1];
  if (line) {
    // The path may hold spaces; the sentence ends at ". " (the next sentence) or at a final ".".
    const cut = line.search(/\.\s/);
    outputFile = (cut >= 0 ? line.slice(0, cut) : line).trim().replace(/\.$/, "") || null;
  }
  return { taskId: id, outputFile };
}

/** Every text block: two notifications arriving back to back can land in ONE rendered message. */
function userTexts(m: RenderedMessage): string[] {
  const out: string[] = [];
  for (const b of m.contentBlocks) if (b.type === "text") out.push(b.text);
  return out;
}

/** B492: each `<task-notification>…</task-notification>` in a text; the whole text when none closes. */
export function notificationEnvelopes(text: string): string[] {
  const out = text.match(/<task-notification>[\s\S]*?<\/task-notification>/g);
  return out && out.length > 0 ? out : [text];
}

/** Every background start and every end (notification, successful stop) the list holds. */
export function backgroundStartsAndEnds(messages: ReadonlyArray<RenderedMessage>): {
  started: RunningBackgroundCommand[];
  ended: Set<string>;
} {
  const started: RunningBackgroundCommand[] = [];
  const ended = new Set<string>();
  for (const m of messages) {
    if (m.role === "user") {
      for (const text of userTexts(m)) {
        if (!isTaskNotificationText(text)) continue;
        // B492: a Monitor EVENT is news from a watch that goes on; only its end (or any other
        // notification) ends the task. Decided per envelope: one block may carry an event and a
        // shell's completion back to back.
        for (const envelope of notificationEnvelopes(text)) {
          const parsed = parseTaskNotification(envelope);
          if (parsed && monitorNoticeOf(parsed)?.isEvent) continue;
          for (const id of taskNotificationIds(envelope)) ended.add(id);
        }
      }
      continue;
    }
    for (const b of m.contentBlocks) {
      if (b.type !== "tool_use") continue;
      if (STOP_TOOLS.test(b.toolName)) {
        const id = b.input?.task_id ?? b.input?.shell_id ?? b.input?.bash_id;
        if (typeof id === "string" && id && b.result && !b.result.isError) ended.add(id);
        continue;
      }
      if (b.toolName === "Monitor") {
        const start = monitorStartOf(b.input ?? {}, b.result);
        if (start) started.push({ ...start, toolUseId: b.toolUseId, startedAt: m.timestamp });
        continue;
      }
      if (b.toolName !== "Bash" || !b.result || b.result.isError) continue;
      const metaId = b.result.meta?.backgroundTaskId;
      if (b.input?.run_in_background !== true && typeof metaId !== "string") continue;
      const parsed = parseBackgroundStart(resultText(b.result.content));
      const taskId = (typeof metaId === "string" && metaId) || parsed.taskId;
      // No id, no way to know when it ends: showing it would leave a chip that never clears.
      if (!taskId) continue;
      const command = typeof b.input?.command === "string" ? b.input.command : "";
      const desc = typeof b.input?.description === "string" ? b.input.description.trim() : "";
      started.push({
        taskId,
        kind: "shell",
        toolUseId: b.toolUseId,
        description: desc || command.split(/\r?\n/)[0]!.trim() || taskId,
        command,
        outputFile: parsed.outputFile,
        startedAt: m.timestamp,
      });
    }
  }
  return { started, ended };
}

/**
 * B492 (MEASURED, CC 2.1.319 and older): the Monitor tool's result is
 * `Monitor started (task <id>, expires in 30m unless the source ends first; …)` with
 * `toolUseResult { taskId, timeoutMs, persistent }`; Claude Code draws it as
 * `Monitor(<description>) ⎿ Monitor started · task <id> · timeout 120s`.
 */
export function monitorStartOf(
  input: Record<string, unknown>,
  result: { content: string | unknown[]; isError?: boolean; meta?: Record<string, unknown> } | undefined,
): Omit<RunningBackgroundCommand, "toolUseId" | "startedAt"> | null {
  if (!result || result.isError) return null;
  const metaId = result.meta?.taskId;
  const taskId =
    (typeof metaId === "string" && metaId) || /Monitor started \(task\s+([A-Za-z0-9_-]+)/i.exec(resultText(result.content))?.[1];
  if (!taskId) return null;
  const command = typeof input.command === "string" ? input.command : "";
  const desc = typeof input.description === "string" ? input.description.trim() : "";
  const metaTimeout = result.meta?.timeoutMs;
  const inputTimeout = input.timeout_ms;
  const timeoutMs =
    result.meta?.persistent === true || input.persistent === true
      ? null
      : typeof metaTimeout === "number" && metaTimeout > 0
        ? metaTimeout
        : typeof inputTimeout === "number" && inputTimeout > 0
          ? inputTimeout
          : null;
  return {
    taskId,
    kind: "monitor",
    description: desc || command.split(/\r?\n/)[0]!.trim() || taskId,
    command,
    outputFile: null,
    timeoutMs,
  };
}

/** B492: when a monitor stops on its own (its start + timeout); null for a shell or a persistent one. */
export function backgroundExpiry(c: Pick<RunningBackgroundCommand, "startedAt" | "timeoutMs">): number | null {
  return typeof c.timeoutMs === "number" && c.timeoutMs > 0 ? c.startedAt + c.timeoutMs : null;
}

export function isExpired(c: Pick<RunningBackgroundCommand, "startedAt" | "timeoutMs">, nowMs: number): boolean {
  const at = backgroundExpiry(c);
  return at !== null && nowMs >= at;
}

/** B492: what runs, in Claude Code's own footer words: `1 shell, 1 monitor`, `2 shells`. */
export function backgroundCountLabel(running: ReadonlyArray<Pick<RunningBackgroundCommand, "kind">>): string {
  const shells = running.filter((c) => c.kind !== "monitor").length;
  const monitors = running.length - shells;
  const parts: string[] = [];
  if (shells) parts.push(`${shells} ${shells === 1 ? "shell" : "shells"}`);
  if (monitors) parts.push(`${monitors} ${monitors === 1 ? "monitor" : "monitors"}`);
  return parts.join(", ");
}

/**
 * B492 (finding 14): on a resume, a task started before this Claude Code process was spawned
 * belongs to a process that is gone - Claude Code's footer counts none of them - so it is not
 * running, however old its start. `spawnedAtMs` null (unknown) keeps every start.
 */
export function startedInThisProcess(c: Pick<RunningBackgroundCommand, "startedAt">, spawnedAtMs: number | null): boolean {
  return spawnedAtMs === null || !Number.isFinite(spawnedAtMs) || c.startedAt >= spawnedAtMs;
}

export function runningBackgroundCommands(messages: ReadonlyArray<RenderedMessage>): RunningBackgroundCommand[] {
  const { started, ended } = backgroundStartsAndEnds(messages);
  const seen = new Set<string>();
  return started.filter((c) => {
    if (ended.has(c.taskId) || seen.has(c.taskId)) return false;
    seen.add(c.taskId);
    return true;
  });
}

/**
 * B250 B17: the description a background command's row names. The row already says "Background
 * command", so the model's own "... in background" at the end of it is dropped ("Sleep 40 seconds
 * in background" -> "Sleep 40 seconds"); a description that is nothing else stays whole.
 */
export function backgroundRowName(description: string): string {
  const cut = description.replace(/[\s,-]+(?:(?:running|run|started)\s+)?(?:in|into)\s+(?:the\s+)?background\.?\s*$/i, "").trim();
  return cut || description;
}

/** Structural equality for memo-stable consumers (the list is rebuilt on every message). */
export function sameRunning(a: RunningBackgroundCommand[], b: RunningBackgroundCommand[]): boolean {
  return a.length === b.length && a.every((c, i) => c.taskId === b[i]!.taskId && c.outputFile === b[i]!.outputFile);
}

/** The last `n` lines of a tail, without the trailing empty line a final newline leaves. */
export function lastLines(text: string, n: number): string {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  return lines.slice(Math.max(0, lines.length - n)).join("\n");
}
