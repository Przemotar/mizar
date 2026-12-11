// IPC wrappers - resuming a session: the list, its transcript and its restored state. Split out of `lib/tauri.ts` (B83); import them from
// `@/lib/tauri`, the barrel that tests mock, not from this file.

import { invoke } from "@tauri-apps/api/core";

/** T328 session 119 polish iter 3b: resumable session entry returned by Rust. */
export interface ResumeSession {
  uuid: string;
  /** Unix epoch seconds — sort newest first. */
  mtime: number;
  /** Truncated first user message (~120 chars), empty if log shape unknown. */
  preview: string;
  /**
   * s790: the title Claude Code generated for this session, when it wrote one
   * (`{"type":"ai-title"}` in the transcript). Prefer it over `preview` for the label —
   * `preview` is the raw first message, which is why four sessions on this machine were
   * all called "Hi". Absent/null on the ~22% of transcripts CC never titled.
   */
  ai_title?: string | null;
  /**
   * s387: absolute cwd the session ran in — set ONLY for worktree-launched sessions
   * (their jsonl lives in a separate `~/.claude/projects/` dir). Pass it as
   * `working_dir_override` on resume + as the transcript viewer's workingDir.
   * null/absent = the agent's own working dir (legacy behavior).
   */
  cwd?: string | null;
  /**
   * B276: what the next request after `--resume` reads again - the last main-thread reply's
   * input + cache creation + cache read tokens. null/absent = unknown (no usage in the tail), never 0.
   */
  context_tokens?: number | null;
  /** B276: the model of that reply, for the share of its context window. */
  model?: string | null;
}

/** T1879: the Resume dialog's per-row stats (Rust `ResumeStats`). */
export interface ResumeStats {
  uuid: string;
  turns: number;
  model: string | null;
  last_message: string | null;
  size_bytes: number;
}

/** T1879: stats for the given (folder, uuid) pairs; an unreadable session is simply absent. */
export async function resumeSessionStats(items: Array<[string, string]>): Promise<ResumeStats[]> {
  return invoke<ResumeStats[]>("resume_session_stats", { items });
}

/** List past sessions for a working_dir from `~/.claude/projects/<sanitized-cwd>/*.jsonl`. */
export async function listResumableSessions(workingDir: string): Promise<ResumeSession[]> {
  return invoke<ResumeSession[]>("list_resumable_sessions", { workingDir });
}

/** T350 session 123: a single block in a transcript message. */
export interface TranscriptBlock {
  /** "text" | "thinking" | "tool_use" | "tool_result" */
  kind: string;
  /** For text/thinking */
  text: string | null;
  /** tool_use own id, or a tool_result reference to a tool_use */
  tool_use_id: string | null;
  /** tool_use */
  tool_name: string | null;
  /** tool_use — arbitrary JSON input */
  tool_input: unknown;
  /** tool_result */
  tool_result_content: string | null;
  /** tool_result */
  is_error: boolean | null;
  /** thinking - the block's opaque signature (T1797: it says whether the block is a progress note). */
  signature?: string | null;
}

/** T350 session 123: structured transcript message (with content blocks). */
export interface TranscriptMessage {
  /** "user" | "assistant" | "system" — depends on jsonl shape. */
  role: string;
  blocks: TranscriptBlock[];
  /** ISO-8601 timestamp when the jsonl carries a `timestamp` field. */
  timestamp: string | null;
  /** s811: outer-line `isMeta` — injected context (skill bodies, system reminders). Absent when false. */
  is_meta?: boolean;
  /** s811: outer-line `origin.kind` — e.g. "human", "task-notification". Absent when unmarked. */
  origin_kind?: string;
  /** B69: the assistant line's `thinkingDurationMs` (Claude Code 2.1.287+). Absent = unknown. */
  thinking_duration_ms?: number;
  /** B493: a `system` line's subtype (`away_summary` = Claude Code's recap). */
  subtype?: string;
  /** B493: the `system/turn_duration` record that closed the turn after this message. */
  turn_duration_ms?: number;
  turn_ended_at?: string;
  /** B585 review (4): a sub-turn's record after this message - the agents Claude Code still waited for. */
  turn_waiting_agents?: number;
  /** B833: a message taken into a running turn (Claude Code wrote no user row for it). */
  mid_turn?: boolean;
  /** B493: `toolUseResult.answers` of an AskUserQuestion result line (question text -> answer). */
  tool_answers?: Record<string, unknown>;
  /** B493 review: `toolUseResult.annotations` (question text -> his note), shown by the card. */
  tool_annotations?: Record<string, unknown>;
}

/** B462: `messages` is absent when the transcript has not grown past `seenLen` bytes. */
export interface WatchRead {
  len: number;
  messages: TranscriptMessage[] | null;
}

export async function readWatchTranscript(workingDir: string, uuid: string, seenLen: number, tail: number): Promise<WatchRead> {
  return invoke<WatchRead>("read_watch_transcript", { workingDir, uuid, seenLen, tail });
}

/** Read a transcript for resume replay / preview. Best-effort parser -- different claude-code
 *  versions have a different JSONL shape. Returns [] when the file does not exist.
 *  s398 (T757): `tail` trims to the last N messages BEFORE the IPC serialization (the
 *  dominant replay cost on multi-MB transcripts). Omit/undefined = full history. */
export async function readResumeTranscript(
  workingDir: string,
  uuid: string,
  tail?: number,
): Promise<TranscriptMessage[]> {
  return invoke<TranscriptMessage[]>("read_resume_transcript", { workingDir, uuid, tail: tail ?? null });
}

/** s837 — one agent's completion record as the parent transcript filed it. */
export interface ResumeAgentReport {
  agent_id: string;
  status: string;
  at_ms: number | null;
}

/** s837 (points 21/19/20) — what a resumed pane restores from the session's FULL history:
 *  whether the last turn closed, when the session last wrote, and which dispatched agents have
 *  already reported. Read by a whole-file scan in Rust, so no transcript crosses the IPC boundary
 *  (the replay's newest-400 window is exactly what hid these facts). */
export interface ResumeState {
  last_turn_closed: boolean;
  last_entry_ts_ms: number | null;
  agent_reports: ResumeAgentReport[];
  /** Dispatch (tool_use) ids a notification has closed — the tray keys its live rows by these. */
  finished_tool_use_ids: string[];
  /** L12 point 1 — the session's OWN effort, read back from its transcript (every assistant record
   *  carries `effort`/`perTurnEffort`; measured on CC 2.1.273). A resume drops the pane's overrides
   *  so Claude Code restores the session's own settings, which left the strip with nothing to show. */
  effort: string | null;
  /** The model that transcript last ran on. Same source, same purpose. */
  model: string | null;
  /** L12 point 2 — agents dispatched before the resume boundary, with the latest card sent to each. */
  agents: RestoredAgent[];
  /** T1820 — context tokens at the end of the history (last main-thread usage row); null = unknown. */
  ctx_tokens?: number | null;
  /** B50 — when the conversation last spoke (last main-thread user/assistant record, ms epoch);
   *  the statusline's `msg` age starts from it. null = unknown. */
  last_message_ts_ms?: number | null;
  /** B343 — the session's title: its newest `/rename` (`custom-title`), else its newest `ai-title`;
   *  null = never titled. */
  ai_title?: string | null;
}

/** L12 point 2 — one agent as the WHOLE resumed transcript knows it (the rendered window is the
 *  newest 150 of a 400-entry parse, so a pre-resume dispatch is invisible to the frontend). */
export interface RestoredAgent {
  agent_id: string;
  tool_use_id: string | null;
  agent_type: string | null;
  description: string | null;
  model: string | null;
  /** First line of the LAST SendMessage to this agent — the card it is on now. */
  latest_card: string | null;
}

export async function readResumeState(workingDir: string, uuid: string): Promise<ResumeState> {
  return invoke<ResumeState>("read_resume_state", { workingDir, uuid });
}

/** mizar-running-list (his pick 27.11, point 4): the first line of each session's last message
 *  (the transcript's tail only, cached by size and time on the Rust side); null = no text yet. */
export interface SessionLastLine {
  uuid: string;
  line: string | null;
  /** B682: the newest main-thread request in the tail (an assistant row with usage), epoch ms */
  last_request_ms?: number | null;
}
export async function sessionLastLines(items: Array<[string, string]>): Promise<SessionLastLine[]> {
  return invoke<SessionLastLine[]>("session_last_lines", { items });
}

/** B710: tell the transcript reader which message a rewind went back to (`note_rewind`), until
 *  Claude Code's next message records the rewind itself. */
export function noteRewindIpc(sessionUuid: string, words: string, sameAfter: number): Promise<void> {
  return invoke("note_rewind", { sessionUuid, words, sameAfter });
}
