// T1736 - the frontend half of the subagent viewer's data layer. MEASURED on CC 2.1.269:
//
//   <claude config>/projects/<sanitized-cwd>/<PARENT_SESSION_UUID>/subagents/agent-<hash>.jsonl
//   <claude config>/projects/<sanitized-cwd>/<PARENT_SESSION_UUID>/subagents/agent-<hash>.meta.json
//
// Each subagent writes its OWN transcript there in the main conversation's JSONL shape, so the viewer
// reuses `Messages`. The sidecar's `toolUseId` keys back to the parent's `Agent`/`Task` dispatch
// (12/12). `isSidechain:true` entries in the parent do not exist on this version (0/1488 lines).
// Limit: the transcript is flushed PER TURN (inter-line gap median 0.1 s, p90 3.2 s, max 417 s), so
// a long tool call shows as "working…", not as a stream.

import { invoke } from "@tauri-apps/api/core";
import type { ObservabilityEvent, TranscriptMessage } from "@/lib/tauri";

/** One dispatched subagent, as the `subagents/` dir knows it (Rust `SubagentEntry`). */
export interface SubagentEntry {
  /** `agent-<hash>` stem minus the prefix — the only per-child identifier. */
  agent_id: string;
  /** the `Agent`/`Task` `tool_use` id that dispatched it. */
  tool_use_id: string | null;
  agent_type: string | null;
  description: string | null;
  model: string | null;
  spawn_depth: number;
  /** newest transcript timestamp, epoch ms. `null` = UNKNOWN (never rendered as 0). */
  last_activity_ms: number | null;
  /** s835: OLDEST transcript timestamp, epoch ms — when it started. `null` = UNKNOWN. */
  first_activity_ms?: number | null;
  /** false = the sidecar exists but no `.jsonl` yet (just dispatched). */
  has_transcript: boolean;
  /** last thing the agent did, from the transcript tail. `null` = nothing renderable yet. */
  last_line: string | null;
  /** T1746 item 14: `meta.stoppedByUser`. `false` means the sidecar makes NO claim, not "running". */
  stopped_by_user: boolean;
  /** B495: `meta.finished`, Claude Code's record that the agent ended. Absent / false = no claim. */
  finished?: boolean;
  /** s836 point G: `meta.worktreePath`, the subagent's working directory; absent = no worktree. */
  working_dir?: string | null;
}

/** One subagent's conversation (Rust `SubagentTranscript`). */
export interface SubagentTranscriptPayload {
  agent_id: string;
  /** the absolute file actually read — shown in the viewer's source tooltip. */
  path: string;
  messages: TranscriptMessage[];
  agent_type: string | null;
  description: string | null;
  model: string | null;
  /** T1873 item 5: the newest effort in the transcript; absent before the first call. */
  effort?: string | null;
  last_activity_ms: number | null;
  /** B63: the task the main session gave it - line 1 of the transcript, whatever the tail cut. */
  brief?: string | null;
}

/** Backend prefix for "no transcript written yet" — branch on THIS, never on the prose after it. */
export const SUBAGENT_TRANSCRIPT_NOT_FOUND = "SUBAGENT_TRANSCRIPT_NOT_FOUND:";

export async function listSubagents(parentSessionId: string): Promise<SubagentEntry[]> {
  return invoke<SubagentEntry[]>("list_subagents", { parentSessionId });
}

export async function subagentTranscript(
  parentSessionId: string,
  agentId: string,
  tail?: number,
): Promise<SubagentTranscriptPayload> {
  return invoke<SubagentTranscriptPayload>("subagent_transcript", {
    parentSessionId,
    agentId,
    tail: tail ?? null,
  });
}

/**
 * T1888: what fills a subagent's context, from its own transcript (Rust `subagent_context.rs`).
 * `null` = the transcript does not carry the figure: the UI shows "unknown", never 0.
 */
export interface SubagentContextBreakdown {
  api_calls: number;
  current: number | null;
  peak: number | null;
  /** the first call's context: system prompt + tools + instruction files + the brief */
  start: number | null;
  cache_writes: number;
  output_tokens: number;
  text_chars: number;
  thinking_chars: number | null;
  tool_input_chars: number;
  tool_results: Array<{ tool: string; chars: number; count: number }>;
  tool_result_chars: number;
  images: number;
  image_tokens_est: number | null;
  images_unsized: number;
  brief_chars: number | null;
  growth: Array<{ ts_ms: number | null; context: number }>;
}

export interface SubagentObservabilityPayload {
  /** `subagent:<agent_id>` - the key the events are stamped with (the viewer's Messages key). */
  session_key: string;
  events: ObservabilityEvent[];
  context: SubagentContextBreakdown;
}

export async function subagentObservability(parentSessionId: string, agentId: string): Promise<SubagentObservabilityPayload> {
  return invoke<SubagentObservabilityPayload>("subagent_observability", { parentSessionId, agentId });
}

/** T1888: the whole transcript is parsed for the numbers, so they refresh slower than the stream. */
export const SUBAGENT_USAGE_POLL_MS = 5000;

/** Is this error the typed "nothing written yet" answer rather than a real failure? */
export function isTranscriptNotFound(err: unknown): boolean {
  return String(err).includes(SUBAGENT_TRANSCRIPT_NOT_FOUND);
}

/**
 * How often the viewer re-reads the transcript: 2 s, just under the MEASURED p90 inter-line gap
 * (3.2 s); faster would re-read the same bytes (the writer flushes per turn).
 */
export const SUBAGENT_POLL_MS = 2000;

/**
 * Messages fetched per poll. A mid-run worker's transcript measured 2.8 MB, so only the newest 200
 * cross IPC every 2 s; below the main pane's RESUME_PARSE_CAP (400) - a live tail, not a replay.
 */
export const SUBAGENT_TAIL = 200;

/**
 * The "you are inside a subagent" accent (s829): NOT amber, the session's own accent everywhere;
 * blue is already a semantic colour of the palette. One constant for the overlay and the window.
 */
export const SUBAGENT_ACCENT = "var(--subagent)"; // R52: a per-theme token (styles.css)

/** What a strip row / viewer header should say about a subagent's state. */
export type SubagentState = "running" | "finished" | "stopped" | "failed" | "no-transcript";

/**
 * M11: the ONE status of a subagent, from the `<task-notification>` its parent received (`status`,
 * e.g. `completed`); no report yet = running. The report card and both viewers go through this.
 */
export function subagentStateFromReport(status: string | null | undefined): SubagentState {
  if (!status) return "running";
  const s = status.trim().toLowerCase();
  if (s === "completed") return "finished";
  if (s === "failed" || s === "error") return "failed";
  return "stopped";
}

/** A detached viewer asks for its agent's state when it opens (`{ parentSessionId, agentId }`). */
export const SUBAGENT_STATE_REQUEST_EVENT = "subagent-state-request";

/** The main window announces a subagent's state here; its detached window listens (M11). */
export function subagentStateEvent(agentId: string): string {
  return `subagent-state:${agentId}`;
}

/**
 * Classify a subagent from the PARENT's record of the dispatch (a `tool_result` = returned, `isError`
 * = failed) and whether the child has written anything. NOT from the child's silence: a stopped
 * transcript looks like a long tool call (measured max gap 417 s).
 */
export function classifySubagent(args: {
  /** the dispatch's `tool_result`, if the parent transcript has one yet. */
  result?: { isError: boolean } | null;
  hasTranscript: boolean;
}): SubagentState {
  if (args.result) return args.result.isError ? "failed" : "finished";
  return args.hasTranscript ? "running" : "no-transcript";
}

/** Human label per state — one home, so the strip and the viewer header cannot drift apart. */
export const SUBAGENT_STATE_LABEL: Record<SubagentState, string> = {
  running: "running",
  finished: "finished",
  stopped: "stopped",
  failed: "failed",
  "no-transcript": "no transcript yet",
};

/**
 * Match a row of CC's OWN agents strip (type + activity text, no id) to a subagent file. `null`
 * unless unambiguous: a wrong match would open someone else's transcript; the row stays inert.
 */
export function matchTuiRowToEntry(
  row: { type: string; activity: string },
  entries: SubagentEntry[],
): SubagentEntry | null {
  const activity = row.activity.trim();
  if (!activity) return null;
  // CC truncates the description to the strip's width: compare by prefix in both directions.
  const candidates = entries.filter((e) => {
    if (e.agent_type && e.agent_type !== row.type) return false;
    const d = (e.description ?? "").trim();
    if (!d) return false;
    return d.startsWith(activity) || activity.startsWith(d);
  });
  return candidates.length === 1 ? candidates[0]! : null;
}
