// T1748 item 4a - a finished subagent's report (was drawn as raw XML with unrendered Markdown).
// MEASURED on CC 2.1.270 (s832): a `user` record with `origin.kind` `task-notification` whose text is
//
//   <task-notification>
//     <task-id>a8bba541636933f7c</task-id>        <- joins to `toolUseResult.agentId` of the
//     <tool-use-id>toolu_…</tool-use-id>             originating Agent tool_use
//     <output-file>/private/tmp/…/tasks/….output</output-file>
//     <status>completed</status>
//     <summary>Agent "…" finished</summary>
//     <note>…</note>                               (3 of 4)
//     <result>…markdown…</result>                  (3 of 4)
//     <usage><subagent_tokens>111016</subagent_tokens><tool_uses>66</tool_uses>
//            <duration_ms>704613</duration_ms></usage>   (3 of 4)
//   </task-notification>
//
// Tag extraction, not an XML parser: `<result>` holds Markdown that may contain `<`. Each tag is
// read non-greedily from its own open to its own close.

export interface TaskNotificationUsage {
  tokens: number | null;
  toolUses: number | null;
  durationMs: number | null;
}

export interface TaskNotification {
  /** `<task-id>` — the same id as the dispatching Agent tool result's `agentId`. */
  taskId: string | null;
  /** `<tool-use-id>` — the Agent `tool_use` block's id. */
  toolUseId: string | null;
  status: string | null;
  summary: string | null;
  /** Markdown body. Null when the agent reported nothing (1 of 4 in the measured set). */
  result: string | null;
  note: string | null;
  outputFile: string | null;
  /** B492: a Monitor notification's `<event>` - the line(s) its script printed. */
  event?: string | null;
  usage: TaskNotificationUsage;
}

function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? m[1]!.trim() : null;
}

/**
 * EVERY `<task-id>` in the notification, in order. MEASURED (s836 point K): an end-of-session
 * notification can name several agents:
 *
 *   <task-notification><task-id>a3334…</task-id><task-id>a2d1c…</task-id>
 *   <status>stopped</status><summary>2 background agents didn't finish …</summary>
 *
 * `parseTaskNotification().taskId` is only the FIRST (the report card's key).
 */
export function taskNotificationIds(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/<task-id>([\s\S]*?)<\/task-id>/g)) {
    const id = m[1]!.trim();
    if (id) out.push(id);
  }
  return out;
}

/**
 * Is this notification about a SUBAGENT, or a background shell command? MEASURED: over half are
 * `Background command "..." completed (exit code 0)` / `... failed with exit code N` / `... was
 * stopped` - same envelope and statuses. Excluded by their wording, not by their short task ids.
 */
export function isAgentNotification(summary: string | null): boolean {
  if (!summary) return true; // no summary at all: nothing says it is a background command
  const s = summary.trim();
  // B492: a Monitor's events and its end come through the same envelope; a monitor is no agent.
  if (MONITOR_SUMMARY_RE.test(s)) return false;
  // s852: a stopped command from a previous process reads "No completion record was found for this
  // background shell command ..." (measured) - a command, not an agent.
  return !/^background command\b/i.test(s) && !/\bbackground shell command\b/i.test(s);
}

/**
 * B492 (MEASURED, CC 2.1.178-2.1.319 transcripts): the Monitor tool reports through the same
 * envelope, with no `<status>` per event:
 *
 *   <task-notification><task-id>b…</task-id><summary>Monitor event: "<description>"</summary>
 *   <event>tick 6</event></task-notification>
 *
 * and once at its end `<status>completed</status><summary>Monitor "<description>" stream ended</summary>`
 * (with its last `<event>`). Claude Code draws each event as `Monitor event: tick 6 · <description>`.
 */
const MONITOR_SUMMARY_RE = /^Monitor (?:event:\s*)?"/i;

export interface MonitorNotice {
  description: string;
  /** True for an event, false for the monitor's own end (stream ended, expired). */
  isEvent: boolean;
  /** The event's text, first line; null when the notification carried none. */
  payload: string | null;
  /** The summary's tail after the quoted description for an end (`stream ended`). */
  ending: string | null;
}

/** A Monitor's event or end, or null for any other notification. */
export function monitorNoticeOf(n: Pick<TaskNotification, "summary" | "event">): MonitorNotice | null {
  const s = n.summary?.trim() ?? "";
  if (!MONITOR_SUMMARY_RE.test(s)) return null;
  const isEvent = /^Monitor event:/i.test(s);
  const m = /"([\s\S]*?)"\s*([\s\S]*)$/.exec(s);
  const description = (m?.[1] ?? "").trim();
  const payload = n.event?.replace(/\r\n/g, "\n").trim() || null;
  return { description, isEvent, payload, ending: isEvent ? null : (m?.[2] ?? "").trim() || "ended" };
}

/** `tick 6` + `tick 7` + `tick 8` -> `tick 6-8`; otherwise the last payload and how many came before. */
export function monitorPayloadsLine(payloads: ReadonlyArray<string>): string {
  const lines = payloads.map((p) => p.split("\n")[0]!.trim()).filter(Boolean);
  if (lines.length === 0) return "";
  if (lines.length === 1) return lines[0]!;
  const parts = lines.map((l) => /^(.*?)(\d+)$/.exec(l));
  const prefix = parts[0]?.[1];
  const run =
    parts.every((p) => p && p[1] === prefix) &&
    parts.every((p, i) => i === 0 || Number(p![2]) === Number(parts[i - 1]![2]) + 1);
  if (run) return `${prefix}${parts[0]![2]}-${parts.at(-1)![2]}`;
  return `${lines.at(-1)} (+${lines.length - 1} earlier)`;
}

/** s852: the exits a signal leaves (SIGINT 130, SIGKILL 137, SIGTERM 143) - a stop, not a failure. */
const SIGNAL_EXITS = new Set([130, 137, 143]);

export interface BackgroundCommand {
  /** The command's description, as Claude Code quotes it in the summary. */
  description: string;
  /** Null when the summary carries no exit code (a stopped command). */
  exitCode: number | null;
  outcome: "completed" | "failed" | "stopped" | "unknown";
}

/**
 * T1873 item 6: a background shell command's completion is NOT a subagent report. Its facts come from
 * the summary: `Background command "<desc>" completed (exit code 0)` / `... failed with exit code
 * 101` / `... was stopped`. Null for an agent notification.
 */
export function backgroundCommandOf(
  summary: string | null,
  ctx: { status?: string | null; stopRequested?: boolean } = {},
): BackgroundCommand | null {
  if (!summary || isAgentNotification(summary)) return null;
  const s = summary.trim();
  const named = /^background command\s+"([\s\S]*?)"/i.exec(s)?.[1];
  const desc = named ?? (/^background command\b/i.test(s) ? s.replace(/^background command\s*/i, "") : "(from a previous session)");
  const code = /exit code (-?\d+)/i.exec(s);
  const exitCode = code ? Number(code[1]) : null;
  // s852: STOPPED (TaskStop, CC's killed / stopped status, a signal exit) wins whatever the exit code;
  // only a command that ended on its own non-zero is "failed".
  const stopped =
    ctx.stopRequested === true ||
    ctx.status === "killed" ||
    ctx.status === "stopped" ||
    (exitCode !== null && SIGNAL_EXITS.has(exitCode)) ||
    /\bstopped\b/i.test(s);
  const outcome = stopped
    ? "stopped"
    : /\bfailed\b/i.test(s)
      ? "failed"
      : /\bcompleted\b/i.test(s)
        ? "completed"
        : "unknown";
  return { description: desc, exitCode, outcome };
}

/** s852: the task ids the session asked Claude Code to stop (`TaskStop` / `KillShell` tool calls). */
export function stopRequestedTaskIds(messages: ReadonlyArray<{ contentBlocks: ReadonlyArray<unknown> }>): Set<string> {
  const out = new Set<string>();
  for (const m of messages) {
    for (const b of m.contentBlocks as Array<{ type?: string; toolName?: string; input?: Record<string, unknown> }>) {
      if (b.type !== "tool_use" || !/^(TaskStop|KillShell|KillBash)$/.test(b.toolName ?? "")) continue;
      const id = b.input?.task_id ?? b.input?.shell_id ?? b.input?.bash_id;
      if (typeof id === "string" && id) out.add(id);
    }
  }
  return out;
}

function num(xml: string, name: string): number | null {
  const raw = tag(xml, name);
  if (raw === null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * B493 (16): Claude Code escapes the summary for its XML envelope (`&amp;&amp;`, `2&gt;&amp;1`,
 * `&lt;noreply@…&gt;`); the row printed the escapes. Decoded once, in one pass (`&amp;lt;` is the
 * text `&lt;`, not `<`).
 */
export function decodeXmlEscapes<T extends string | null>(s: T): T {
  if (s === null || !s.includes("&")) return s;
  return s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&";
    if (k === "lt") return "<";
    if (k === "gt") return ">";
    if (k === "quot") return '"';
    if (k === "apos") return "'";
    const cp = k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  }) as T;
}

/** Does this text look like a task notification at all? Cheap guard for the render path. */
export function isTaskNotificationText(text: string): boolean {
  return text.includes("<task-notification>") && text.includes("<task-id>");
}

/**
 * Parse the notification; null when the text is not one (a message merely quoting the format stays
 * a message).
 */
export function parseTaskNotification(text: string): TaskNotification | null {
  if (!isTaskNotificationText(text)) return null;
  const usageBlock = tag(text, "usage") ?? "";
  return {
    taskId: tag(text, "task-id"),
    toolUseId: tag(text, "tool-use-id"),
    status: tag(text, "status"),
    summary: decodeXmlEscapes(tag(text, "summary")),
    result: tag(text, "result"),
    note: decodeXmlEscapes(tag(text, "note")),
    outputFile: tag(text, "output-file"),
    event: tag(text, "event"),
    usage: {
      tokens: num(usageBlock, "subagent_tokens"),
      toolUses: num(usageBlock, "tool_uses"),
      durationMs: num(usageBlock, "duration_ms"),
    },
  };
}

/** `704613` -> `11m 45s`. Null in, null out — a missing duration is never rendered as 0. */
export function formatDuration(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return null;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** `111016` -> `111.0k`. */
export function formatTokens(n: number | null): string | null {
  if (n === null || !Number.isFinite(n) || n < 0) return null;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/** The stats line, built only from figures that are actually present. */
export function usageLine(usage: TaskNotificationUsage): string | null {
  const parts: string[] = [];
  const tokens = formatTokens(usage.tokens);
  if (tokens) parts.push(`${tokens} tokens`);
  if (usage.toolUses !== null) parts.push(`${usage.toolUses} tool ${usage.toolUses === 1 ? "use" : "uses"}`);
  const duration = formatDuration(usage.durationMs);
  if (duration) parts.push(duration);
  return parts.length ? parts.join(" · ") : null;
}

/** What the dispatching `Agent` tool_use knows about this worker — joined on the task id. */
export interface DispatchInfo {
  description: string | null;
  subagentType: string | null;
  model: string | null;
}

/**
 * Find the dispatch that produced this notification: `<task-id>` == the Agent tool RESULT's `agentId`
 * (or `resumedAgentId` for a resumed agent), else `<tool-use-id>` (both measured, s832).
 */
export function findDispatch(
  notification: TaskNotification,
  dispatches: Array<{
    toolUseId: string;
    input: Record<string, unknown>;
    meta?: Record<string, unknown>;
  }>,
): DispatchInfo | null {
  const match = dispatches.find((d) => {
    const agentId = d.meta?.agentId ?? d.meta?.resumedAgentId;
    if (notification.taskId && agentId === notification.taskId) return true;
    return Boolean(notification.toolUseId) && d.toolUseId === notification.toolUseId;
  });
  if (!match) return null;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    description: str(match.input.description) ?? str(match.meta?.description),
    subagentType: str(match.input.subagent_type),
    // The RESOLVED model (what it really ran on) beats the dispatch alias.
    model: str(match.meta?.resolvedModel) ?? str(match.input.model),
  };
}
