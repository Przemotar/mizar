// T320: types for `claude --output-format stream-json` (one NDJSON line per event over stdout).

// Event types emitted in an NDJSON line (parsed with JSON.parse(line))
export type StreamJsonEvent =
  | SystemInitEvent
  | SystemApiRetryEvent
  | SystemPluginInstallEvent
  | AssistantEvent
  | UserEvent
  | StreamPartialEvent
  | ResultEvent
  // s790: the system subtypes CC really emits (see below).
  | SystemModelFallbackEvent
  | SystemApiErrorEvent
  | SystemInformationalEvent
  | SystemScheduledTaskFireEvent
  | SystemOtherKnownEvent;

export interface SystemInitEvent {
  type: "system";
  subtype: "init";
  session_id: string;
  model: string;
  tools?: string[];
  mcp_servers?: string[];
  plugins?: string[];
  plugin_errors?: string[];
}

export interface SystemApiRetryEvent {
  type: "system";
  subtype: "api_retry";
  attempt: number;
  max_retries: number;
  retry_delay_ms: number;
  error_status?: string;
  error?: string;
  uuid: string;
  session_id: string;
}

export interface SystemPluginInstallEvent {
  type: "system";
  subtype: "plugin_install";
  status: "started" | "installed" | "failed" | "completed";
  name: string;
  error?: string;
}

/**
 * s790 - MEASURED on CC 2.1.220 (531 transcripts): the `system` subtypes that actually occur.
 * `api_retry` and `plugin_install` above occur zero times. Counts: turn_duration 5 217 ·
 * stop_hook_summary 3 958 · away_summary 1 238 · scheduled_task_fire 190 · local_command 88 ·
 * api_error 23 · informational 7 · model_consent_fallback 1 · model_refusal_fallback 1.
 */
export interface SystemModelFallbackEvent {
  type: "system";
  subtype: "model_consent_fallback" | "model_refusal_fallback";
  /** e.g. "claude-fable-5" */
  originalModel?: string;
  /** e.g. "claude-opus-4-8" — the model the session is ACTUALLY running from now on. */
  fallbackModel?: string;
  /** true when CC also made the fallback the stored default. */
  persistedAsDefault?: boolean;
  /** Human sentence, e.g. "Fable 5 requires usage credits". */
  content?: string;
  level?: string;
  session_id?: string;
}

/** `level: "error"` - an API call failed (s790). */
export interface SystemApiErrorEvent {
  type: "system";
  subtype: "api_error";
  status?: number;
  error?: { message?: string };
  message?: string;
  retryAttempt?: number;
  maxRetries?: number;
  retryInMs?: number;
  level?: string;
  session_id?: string;
}

/** `level: "warning"` — e.g. "Backgrounding after the current tool finishes…". */
export interface SystemInformationalEvent {
  type: "system";
  subtype: "informational";
  content?: string;
  message?: string;
  level?: string;
  session_id?: string;
}

/** A cron / `/loop` wakeup fired. */
export interface SystemScheduledTaskFireEvent {
  type: "system";
  subtype: "scheduled_task_fire";
  name?: string;
  session_id?: string;
}

/**
 * Real subtypes deliberately not modelled field-by-field (consumed elsewhere or not rendered). Listed
 * so an UNLISTED subtype is provably new, which keeps the drift warning meaningful.
 */
export interface SystemOtherKnownEvent {
  type: "system";
  subtype:
    | "turn_duration"
    | "stop_hook_summary"
    | "away_summary"
    | "local_command"
    | "task_started"
    | "task_notification"
    | "hook_started"
    | "hook_response";
  [key: string]: unknown;
}

export interface AssistantEvent {
  type: "assistant";
  message: {
    id: string;
    role: "assistant";
    model: string;
    content: AssistantContentBlock[];
    stop_reason?: string;
    usage?: TokenUsage;
  };
}

export type AssistantContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "thinking"; thinking: string; signature?: string };

export interface UserEvent {
  type: "user";
  message: {
    role: "user";
    content:
      | string
      | Array<
          | { type: "text"; text: string }
          | { type: "tool_result"; tool_use_id: string; content: string | unknown[]; is_error?: boolean }
        >;
  };
}

export type UserContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_result"; tool_use_id: string; content: string | unknown[]; is_error?: boolean };

/**
 * s827 - a user row's `message.content` is a STRING for some of CC's own rows. MEASURED on CC 2.1.263:
 * `{"type":"user","message":{"role":"user","content":"<bash-input>echo hello</bash-input>"}}`
 * (`!` bash mode). Normalized here so the live path and the resume reader read the same shape.
 */
export function userContentBlocks(content: unknown): UserContentBlock[] {
  if (typeof content === "string") {
    return content.length ? [{ type: "text", text: content }] : [];
  }
  return Array.isArray(content) ? (content as UserContentBlock[]) : [];
}

export interface StreamPartialEvent {
  type: "stream_event";
  message_id: string;
  event: {
    delta?: {
      type: "text_delta" | "input_json_delta" | "thinking_delta" | "signature_delta";
      text?: string;
      partial_json?: string;
      thinking?: string;
      signature?: string;
    };
    index?: number;
  };
}

export interface ResultEvent {
  type: "result";
  result?: string;
  total_cost_usd?: number;
  usage?: TokenUsage;
  duration_ms?: number;
  session_id: string;
}

export interface TokenUsage {
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens?: number;
}

/**
 * Top-level NDJSON event types the StreamView dispatch handles (T607 #5): a valid JSON line with a
 * `type` outside this set is a protocol-drift signal and is surfaced, not dropped.
 */
export const KNOWN_STREAM_EVENT_TYPES = [
  "system",
  "assistant",
  "user",
  "stream_event",
  "result",
  // s668 (CC 2.1.206): per-request rate-limit telemetry, consumed silently.
  "rate_limit_event",
  // s790: forwarded by the Rust transcript filter. `permission-mode` is written on every mode change.
  "permission-mode",
  // `attachment`: forwarded SELECTIVELY (hook_blocking_error, hook_non_blocking_error,
  // read_truncation_notice, edited_text_file); the rest is prompt plumbing CC's TUI does not render.
  "attachment",
  // s825 N5-a: `{"type":"ai-title","aiTitle":"…"}`, so a LIVE pane takes the title CC generated;
  // B346: a /rename (custom-title) arrives in the same shape.
  "ai-title",
  // T1748: `queue-operation`, forwarded for `enqueue` only - a message typed WHILE the agent works;
  // CC writes no `user` record for it.
  "queue-operation",
] as const;

const KNOWN_STREAM_EVENT_TYPE_SET = new Set<string>(KNOWN_STREAM_EVENT_TYPES);

/** True when `type` is a top-level event the dispatch handles. Defensive: nullish → false. */
export function isKnownStreamEventType(type: string | null | undefined): boolean {
  return typeof type === "string" && KNOWN_STREAM_EVENT_TYPE_SET.has(type);
}

/** `system` subtypes deliberately NOT rendered, each for a stated reason. Absent from the list raises
 *  the "protocol drift?" warn row (s825 F4). */
const SILENT_SYSTEM_SUBTYPES = new Set<string>([
  "turn_duration", // consumed on the Rust side to synthesize a `result`
  // T1748: `stop_hook_summary` and `away_summary` are rendered now (see tool-result-extras).
  "hook_started", // the paired hook_response carries the outcome
  "hook_response", // folded into the per-turn hook summary
  // B529 (d): a refusal with no fallback model - the same turn's informational line and its API-error
  // reply already say it (MEASURED on 2.1.322); the record itself carries nothing new to draw.
  "model_refusal_no_fallback",
  // `not_ready_warning` is the launcher's own warning (sessions.rs) and is rendered (R04).
]);

/** True when a `system` subtype is knowingly consumed without rendering. */
export function isSilentSystemSubtype(subtype: string | null | undefined): boolean {
  return typeof subtype === "string" && SILENT_SYSTEM_SUBTYPES.has(subtype);
}

/** Parse one NDJSON line into a typed event; null on parse failure (the caller logs and skips). */
export function parseStreamLine(line: string): StreamJsonEvent | null {
  if (!line.trim()) return null;
  try {
    const parsed = JSON.parse(line) as StreamJsonEvent;
    return parsed;
  } catch (e) {
    console.warn("parseStreamLine failed:", e, line.slice(0, 200));
    return null;
  }
}
