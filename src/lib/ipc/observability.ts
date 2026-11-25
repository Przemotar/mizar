// IPC wrappers - observability events, the context ledger and subagent usage (split out B83). Import
// them from `@/lib/tauri`, the barrel that tests mock, not from this file.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

// T501: observability events from the reader loop; mirrors Rust serde (tag=kind, snake_case).
export type ObservabilityEvent =
  | {
      kind: "skill";
      session_id: string;
      tool_use_id: string;
      skill_name: string;
      args: string;
      /** s811: size of the SKILL.md body that gets injected (absent = not resolvable). */
      bytes?: number | null;
      /** 1-indexed conversation turn (T569 #19). */
      turn: number;
      timestamp: number;
    }
  | {
      kind: "file_read";
      session_id: string;
      tool_use_id: string;
      file_path: string;
      offset?: number | null;
      limit?: number | null;
      pages?: string | null;
      /** s841 point 7: WHAT of the file came in ("whole" / "lines 10-40" / "matches only") for a read
       *  recognised inside a Bash command (`bash_reads.rs`); null for the `Read` tool. */
      scope?: string | null;
      /** s702: size on disk in bytes (null = could not stat). */
      bytes?: number | null;
      /** 1-indexed conversation turn (T569 #19). */
      turn: number;
      timestamp: number;
    }
  | {
      /** s702: what the session carries BEFORE turn 1 - the CLAUDE.md chain and a custom system prompt. */
      kind: "context_preload";
      session_id: string;
      file_path: string;
      /** "claude_md" | "user_claude_md" | "system_prompt" */
      role: string;
      bytes?: number | null;
      /** Always 0 — this exists before the first turn. */
      turn: number;
      timestamp: number;
    }
  | {
      kind: "tool";
      session_id: string;
      tool_use_id: string;
      /** Tool name verbatim (Bash / Edit / Write / Grep / Glob / WebFetch / …). */
      tool_name: string;
      /** One-line human summary derived from the tool input. */
      summary: string;
      /** 1-indexed conversation turn (T569 #19). */
      turn: number;
      timestamp: number;
    }
  | {
      /** s811: the RESULT half of a tool call - bytes back into the context; merged into the tool_use
       *  row by tool_use_id, never its own row. */
      kind: "tool_result";
      session_id: string;
      tool_use_id: string;
      /** UTF-8 byte length of the text the model received. */
      bytes: number;
      is_error: boolean;
      turn: number;
      timestamp: number;
    }
  | {
      /** s811: INJECTED user-role content (system-reminders, hook output, skill bodies) with its size. */
      kind: "injected";
      session_id: string;
      /** T1745: the transcript record this came from — the preview fetches its text on click. */
      record_uuid: string;
      /** "system-reminder" | "injected-context" | "system-notification" (s836 point M: a "<file>
       *  changed on disk" note is housekeeping, not context). */
      label: string;
      bytes: number;
      turn: number;
      timestamp: number;
    }
  | {
      /** s825: a context load CC recorded as a transcript `attachment` row - instruction files,
       *  skill / agent / tool catalogues, session context, hook output (`label: "hook"`, `detail` =
       *  hook name), the turn-1 `prompt_snapshot`. Startup families carry `turn: 0`. */
      kind: "context_load";
      session_id: string;
      /** T1745: the transcript record this came from — the preview fetches its text on click. */
      record_uuid: string;
      label: string;
      detail: string;
      bytes: number;
      turn: number;
      timestamp: number;
    }
  | {
      /** s811: MEASURED per-turn context growth from `usage` (input + cache_creation). Summed onto
       *  the turn divider, never a row. Live-capture only. */
      kind: "context_growth";
      session_id: string;
      fresh_tokens: number;
      /** T1745: the full `usage` breakdown, so the row need not blend it into one number. */
      cache_creation_tokens: number;
      cache_creation_5m: number;
      cache_creation_1h: number;
      cache_read_tokens: number;
      input_tokens: number;
      output_tokens: number;
      /** T1745: the API call this usage belongs to; CC repeats one call's usage on every content-block
       *  record, so this key collapses the repeats. */
      api_call_id: string;
      turn: number;
      timestamp: number;
    };

export async function getObservabilityLog(sessionId?: string): Promise<ObservabilityEvent[]> {
  return invoke<ObservabilityEvent[]>("get_observability_log", { sessionId: sessionId ?? null });
}

/**
 * T1745: the FULL text of one context load, fetched on click by its transcript record. `null` = not
 * in the transcript (or no uuid); the caller says so. The store keeps sizes, never payloads.
 */
export async function getContextLoadText(
  workingDir: string,
  uuid: string,
  recordUuid: string,
): Promise<string | null> {
  return invoke<string | null>("get_context_load_text", { workingDir, uuid, recordUuid });
}

// T1838 SPEC v2: the Context panel's per-request ledger (`context_ledger.rs`). Totals and deltas are
// measured (API usage); item tokens are estimates (see `LedgerItem.basis`).
export type LedgerItemKind =
  | "read"
  | "bash"
  | "tool_result"
  | "agent_result"
  | "skill"
  | "hook"
  | "reminder"
  | "user_prompt"
  | "own_output"
  | "image"
  | "compaction";

export interface LedgerItem {
  kind: LedgerItemKind;
  label: string;
  chars: number;
  est_tokens: number;
  /** "chars" = chars / the session's chars-per-token; "output_share" = the previous request's
   *  measured output_tokens split by character share; "image" = width x height / 750. */
  basis: "chars" | "output_share" | "image";
  record_uuid: string;
  path?: string;
}

export interface LedgerRequest {
  idx: number;
  api_call_id: string;
  ts_ms: number | null;
  turn: number;
  input: number;
  cache_read: number;
  cache_creation: number;
  output: number;
  total: number;
  delta: number;
  explained: number;
  items: LedgerItem[];
}

export interface LedgerTurn {
  turn: number;
  ts_ms: number | null;
  first_words: string;
  queued: boolean;
  first_req: number;
  last_req: number;
  requests: number;
  delta: number;
  end_total: number;
}

export interface ContextLedger {
  requests: LedgerRequest[];
  turns: LedgerTurn[];
  startup: {
    total: number;
    instructions_uuid: string;
    files: Array<{ path: string; file_type: string; chars: number; est_tokens: number }>;
    parts: Array<{ group: "skills" | "attachments" | "prompt"; label: string; chars: number; est_tokens: number; record_uuid: string }>;
    system_prompt_chars: number;
    system_prompt_tokens: number;
    residual_lo: number;
    residual_hi: number;
    tool_schemas: Array<{ name: string; chars: number; est_tokens: number }>;
  };
  heavy: Array<{
    kind: LedgerItemKind;
    label: string;
    tokens: number;
    loads: number;
    max: number;
    reqs: number[];
    record_uuid: string;
    path?: string;
  }>;
  calibration: { chars_per_token: number; calibrated: boolean; n: number };
}

export async function getContextLedger(workingDir: string, uuid: string): Promise<ContextLedger> {
  return invoke<ContextLedger>("get_context_ledger", { workingDir, uuid });
}

// B209: what Claude Code sent per request (src-tauri/src/request_log.rs).
export interface RequestRow {
  timestamp: string;
  source: string;
  model: string | null;
  effort: string | null;
  max_tokens: number | null;
  thinking: string | null;
  betas: number;
  version: string | null;
  shape_hash: string | null;
  shape_changed: boolean;
}
export interface RequestShape {
  hash: string;
  system_blocks: number[];
  system_chars: number;
  tools: Array<{ name: string; chars: number }>;
  tools_chars: number;
}
export interface RequestLog {
  total: number;
  recent: RequestRow[];
  by_source: Array<{ source: string; count: number }>;
  shapes: RequestShape[];
}
export async function getRequestLog(workingDir: string, uuid: string): Promise<RequestLog> {
  return invoke<RequestLog>("get_request_log", { workingDir, uuid });
}
export async function getRequestSystemPrompt(workingDir: string, uuid: string, shapeHash: string): Promise<string | null> {
  return invoke<string | null>("get_request_system_prompt", { workingDir, uuid, shapeHash });
}

// T1717: live usage of one dispatched subagent from <parentSession>/subagents/. null = no child
// transcript yet (just dispatched).
export interface SubagentUsage {
  child_session_id: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  /** s836 point 7: what is in the subagent's CONTEXT WINDOW now - the LAST usage block's input +
   *  cache_read + cache_creation (not the sum across calls). */
  context_tokens: number;
  model: string | null;
  /** s836 point G: effort from its OWN transcript (every assistant row carries `effort`, measured).
   *  null = not written yet -> the row falls back to the pane's, "(inherited)". */
  effort?: string | null;
  last_activity_ms: number;
  agent_type: string | null;
  spawn_depth: number;
  child_count: number;
  /** s835: newest tool call in the child transcript, as "<Tool> <target>". null = none yet. */
  last_action?: string | null;
  /** s836 point 10: tool calls made - a FINISHED row shows "report · N tools". */
  tool_calls?: number;
}

export async function subagentUsage(
  parentSessionId: string,
  toolUseId: string,
): Promise<SubagentUsage | null> {
  return invoke<SubagentUsage | null>("subagent_usage", { parentSessionId, toolUseId });
}

/** Subscribe to real-time observability events. Returns unlisten fn. */
export async function listenObservabilityEvents(
  callback: (event: ObservabilityEvent) => void,
): Promise<UnlistenFn> {
  return listen<ObservabilityEvent>("claude:observability-event", (e) => callback(e.payload));
}

/** T595: backfill the observability store from a resumed session's transcript, keyed under the LIVE
 *  session_id. Returns the number of events backfilled. */
export async function backfillObservabilityFromTranscript(
  sessionId: string,
  workingDir: string,
  uuid: string,
): Promise<number> {
  return invoke<number>("backfill_observability_from_transcript", {
    sessionId,
    workingDir,
    uuid,
  });
}
