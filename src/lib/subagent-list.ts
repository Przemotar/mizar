// s813: the LIVE subagents (as CC's tray under its spinner shows them), derived from the parent
// transcript the replay-safe way: an Agent/Task tool_use with no tool_result yet is still running.
// Fields we cannot source are marked, not invented: model null => "inherited"; effort is passed in
// as the pane's (INHERITED); tokens need the child's JSONL (not loaded); nesting is flat (depth 0).

import type { RenderedMessage } from "@/lib/claude-session";
import { subagentStateFromReport } from "@/lib/subagent-view";
import {
  isAgentNotification,
  isTaskNotificationText,
  parseTaskNotification,
  taskNotificationIds,
} from "@/lib/task-notification";

/** How a dispatched agent ENDED, as the parent transcript records it (s836 point K). */
export type AgentOutcome = "finished" | "stopped" | "failed";

/** One agent's completion record: the raw status, what it means, and when it was filed. */
export interface AgentReport {
  status: string;
  outcome: AgentOutcome;
  atMs: number;
}

/** "claude-opus-5" / "opus-5" -> "Opus 5"; passthrough for anything odd. s835: shared by three surfaces. */
export function prettyModel(id: string): string {
  const s = id.replace(/^claude-/, "");
  const parts = s.split("-");
  if (parts.length < 2) return id;
  const family = parts[0]!.charAt(0).toUpperCase() + parts[0]!.slice(1);
  return `${family} ${parts.slice(1).join(".")}`;
}

export interface ActiveSubagent {
  /** tool_use id — stable key. */
  id: string;
  /** the Agent tool's `description` (its title in the TUI tray). */
  title: string;
  /** `subagent_type` (e.g. "general-purpose"); null when unspecified. */
  subagentType: string | null;
  /** model from the tool_use input; null => inherited (show as such). */
  model: string | null;
  /** B95: the Agent tool's `effort` input (CC 2.1.292); null = none asked, the child inherits. */
  effort?: string | null;
  /** owning message timestamp (ms) — start of the dispatch, for elapsed. */
  startedAt: number;
  /** stage-1 flat: always 0 (child transcripts not loaded — see header). */
  depth: number;
  /**
   * s835: dispatched with `run_in_background: true`, whose tool_result comes IMMEDIATELY (launch ack)
   * while the agent runs for minutes, so a result alone does NOT mean it finished.
   */
  background: boolean;
}

// CC has shipped this tool under both names across versions; accept either.
const AGENT_TOOL_NAMES = new Set(["Agent", "Task"]);

/**
 * s835 - MEASURED on CC 2.1.270: the result of a BACKGROUND dispatch, in the same turn:
 *
 *   "Async agent launched successfully. (This tool result is internal metadata …)\nagentId: …"
 *
 * Any OTHER result text is a real finish.
 */
export function isAsyncLaunchAck(content: unknown): boolean {
  // B492 (MEASURED on 2.1.319): the result is an ARRAY of text blocks; read as a string only, the
  // ack looked like a finished answer and the tray waited for the agent's own file (~2.4 s).
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((c) => (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : "")).join("\n")
        : "";
  return text.trimStart().startsWith("Async agent launched");
}

/**
 * s835 - which background dispatches have since reported back. The completion is a user row with a
 * `<task-notification>` carrying the dispatch's own `<tool-use-id>` (measured):
 *
 *   <task-notification><task-id>…</task-id><tool-use-id>toolu_018J…</tool-use-id>
 *   <status>completed</status><summary>Agent "…" finished</summary></task-notification>
 */
export function finishedBackgroundDispatches(messages: RenderedMessage[]): Set<string> {
  const done = new Set<string>();
  const re = /<tool-use-id>\s*([A-Za-z0-9_-]+)\s*<\/tool-use-id>/g;
  for (const m of messages) {
    for (const b of m.contentBlocks) {
      if (b.type !== "text" || !b.text.includes("<task-notification>")) continue;
      for (const match of b.text.matchAll(re)) done.add(match[1]!);
    }
  }
  return done;
}

/**
 * B581 - how each background dispatch ENDED, keyed by the dispatching `tool_use` id: the same
 * `<tool-use-id>` link as `finishedBackgroundDispatches`, with the notification's `<status>`. Null =
 * a notification names the call but states no status (it ended; how is not on record).
 */
export function backgroundDispatchOutcomes(messages: readonly RenderedMessage[]): Map<string, AgentOutcome | null> {
  const out = new Map<string, AgentOutcome | null>();
  for (const m of messages) {
    for (const b of m.contentBlocks) {
      if (b.type !== "text" || !b.text.includes("<task-notification>")) continue;
      // One text can carry several envelopes; each one's status is its own.
      for (const env of b.text.match(/<task-notification>[\s\S]*?<\/task-notification>/g) ?? [b.text]) {
        const status = parseTaskNotification(env)?.status ?? null;
        for (const match of env.matchAll(/<tool-use-id>\s*([A-Za-z0-9_-]+)\s*<\/tool-use-id>/g)) {
          // Review: a later status-less notice never erases an outcome already on record.
          if (status) out.set(match[1]!, agentOutcome(status));
          else if (!out.has(match[1]!)) out.set(match[1]!, null);
        }
      }
    }
  }
  return out;
}

/**
 * s835 - which dispatched agents have REPORTED, and how. The sidecar records no completion; the parent
 * transcript's `<task-notification>` has `<task-id>` = the agent id (measured) and a `<status>`.
 * Keyed by AGENT id, which is what the `subagents/` dir names its files.
 */
export function finishedAgentReports(messages: RenderedMessage[]): Map<string, AgentReport> {
  const out = new Map<string, AgentReport>();
  for (const m of messages) {
    for (const b of m.contentBlocks) {
      if (b.type !== "text" || !isTaskNotificationText(b.text)) continue;
      const parsed = parseTaskNotification(b.text);
      if (!parsed?.status) continue;
      // s836 point K: a background SHELL command reports through the same envelope; not an agent.
      if (!isAgentNotification(parsed.summary)) continue;
      const outcome = agentOutcome(parsed.status);
      // s836 point K: every id the notification names (an end-of-session record names several).
      for (const id of taskNotificationIds(b.text)) {
        // A repeated notification for the same agent (it can be resumed): the newest wins.
        out.set(id, { status: parsed.status, outcome, atMs: m.timestamp });
      }
    }
  }
  return out;
}

/**
 * s836 point K - what a notification's `<status>` says. MEASURED statuses: `completed`, `failed`,
 * `killed`, `stopped`. Only `completed` is a finish; `failed` has its own mark; anything else
 * (including unknown) is `stopped` - a record exists, so it is not "still running".
 */
export function agentOutcome(status: string): AgentOutcome {
  // M11: the one status reading, so the tray and the report card cannot disagree.
  const s = subagentStateFromReport(status);
  return s === "finished" || s === "failed" ? s : "stopped";
}

/**
 * Live subagents, oldest-first. s835: for `run_in_background` a result is the launch ack, not the end;
 * only the notification (or a non-ack result) closes it.
 */
export function deriveActiveSubagents(messages: RenderedMessage[]): ActiveSubagent[] {
  const live: ActiveSubagent[] = [];
  const finished = finishedBackgroundDispatches(messages);
  for (const m of messages) {
    for (const b of m.contentBlocks) {
      if (b.type !== "tool_use") continue;
      if (!AGENT_TOOL_NAMES.has(b.toolName)) continue;
      const background =
        ((b.input ?? {}) as Record<string, unknown>).run_in_background === true ||
        isAsyncLaunchAck(b.result?.content);
      if (background) {
        // Finished: its notification arrived, or the result is a real answer, not the launch ack.
        if (finished.has(b.toolUseId)) continue;
        if (b.result && !isAsyncLaunchAck(b.result.content)) continue;
      } else if (b.result) {
        // Synchronous: a result (success OR error) means it finished.
        continue;
      }
      const input = (b.input ?? {}) as Record<string, unknown>;
      const title =
        typeof input.description === "string" && input.description.trim()
          ? input.description.trim()
          : "(subagent)";
      const subagentType =
        typeof input.subagent_type === "string" && input.subagent_type.trim()
          ? input.subagent_type.trim()
          : null;
      const model =
        typeof input.model === "string" && input.model.trim() ? input.model.trim() : null;
      const effort =
        typeof input.effort === "string" && input.effort.trim() ? input.effort.trim().toLowerCase() : null;
      live.push({
        id: b.toolUseId,
        title,
        subagentType,
        model,
        effort,
        startedAt: m.timestamp,
        depth: 0,
        background,
      });
    }
  }
  return live.sort((a, b) => a.startedAt - b.startedAt);
}

/**
 * s837 point 19 - one report map from the rendered window and the history restored on resume.
 * Later sources win, so a fresh live record overrides the restored one.
 */
export function mergeAgentReports(
  ...sources: (Map<string, AgentReport> | undefined)[]
): Map<string, AgentReport> {
  const out = new Map<string, AgentReport>();
  for (const src of sources) {
    if (!src) continue;
    for (const [id, report] of src) out.set(id, report);
  }
  return out;
}

/** One row of Claude Code's agents strip, reduced to what the match needs. */
export interface StripRowLike {
  type: string;
  activity: string;
}

/** Does this strip row describe this dispatch? CC prints no id, so match type + description, and the
 *  description is truncated to the strip's width, hence the prefix comparison. */
export function stripRowMatchesDispatch(row: StripRowLike, agent: ActiveSubagent): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const rowType = norm(row.type);
  const agentType = norm(agent.subagentType ?? "");
  if (agentType && rowType && agentType !== rowType) return false;
  const rowActivity = norm(row.activity);
  const title = norm(agent.title);
  if (!rowActivity || !title) return Boolean(agentType) && agentType === rowType;
  const shorter = rowActivity.length <= title.length ? rowActivity : title;
  const longer = rowActivity.length <= title.length ? title : rowActivity;
  return longer.startsWith(shorter);
}

