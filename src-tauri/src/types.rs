//! Shared types of the launcher (B412 (3): moved out of lib.rs, re-exported there, so every
//! `crate::X` path stays as it was): the agent config, the session registry and handle, the
//! transcript and search shapes.

use crate::*;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;

// ---------------------------------------------------------------------------
// Agent config (YAML) — read on boot.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentConfig {
    pub id: String,
    pub label: String,
    pub working_dir: String,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub locked_reason: Option<String>,
    // The launcher never duplicates Claude Code's settings: the per-project model / permission /
    // effort / fallback / extra-args keys are gone; a session runs with the project's
    // `.claude/settings.json`. A leftover key in an old agents-config.yaml is ignored
    // (B264: `default_view_mode` too - nothing read it).
    /// T1862: every project is the user's own; the loader sets this true. Kept for old configs and the UI.
    #[serde(default)]
    pub user_added: bool,
    /// T1862: identity colour ("red" | "blue" | ... | "#hex" | "black" = none). Imported once from
    /// a legacy registry; the in-app colour picker's override still wins.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// T1862: slash commands offered in the pane menu (imported once from a legacy registry).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub quick_actions: Vec<String>,
}

// T205: launched from Git Bash / MSYS, PATH arrives in MSYS form (`/c/work/x:/usr/bin`); a Windows
// child inherits it and the DLL loader fails with `0xC0000142 STATUS_DLL_INIT_FAILED` before
// claude.exe prints anything. Only PATH needs rewriting: `/c/work/x` -> `C:\work\x`, joined with `;`
// (`/cygdrive/c/...` too). MSYS PATH = contains `:` and a segment `/<letter>/`; a Windows PATH
// passes unchanged.
pub fn sanitize_env_for_windows(key: &str, value: &str) -> String {
    // Only PATH is known to hurt. Other env vars pass through.
    if !key.eq_ignore_ascii_case("PATH") {
        return value.to_string();
    }
    // Quick bail: if no `:/` and doesn't start with `/`, already Windows form.
    if !value.contains(":/") && !value.starts_with('/') {
        return value.to_string();
    }
    value
        .split(':')
        .filter_map(|seg| {
            let seg = seg.trim();
            if seg.is_empty() {
                return None;
            }
            Some(convert_msys_path(seg))
        })
        .collect::<Vec<_>>()
        .join(";")
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct AgentsFile {
    pub(crate) agents: Vec<AgentConfig>,
    /// T1862: the one-time import of a legacy `agents.toml` registry has run; the registry is
    /// never read again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) registry_imported: bool,
    /// T1753: the machine's PTY host for interactive spawns: `host` (Windows default, T1819),
    /// `direct` (default elsewhere) or `tmux`. Top-level, not per-agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) pty_host: Option<String>,
    /// B104: start interactive sessions with `--remote-control` (they show in claude.ai/code).
    /// B274 (b): opt-in - only `true` turns it on; absent = off (an older install got `true` written
    /// once, `agents::migrate_remote_control`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) remote_control: Option<bool>,
    /// B518 (the maintainer's pick 2026-11-17): new sessions start in Claude Code's own background (`claude --bg`)
    /// and the pane shows them through `claude attach`, so another client (his phone) can join a
    /// working session without ending it. Absent = on; `false` = the session host runs `claude` itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) cc_background: Option<bool>,
    /// The `launcher:` section (`source_agent`, read by `rebuild::configured_source_agent`), kept as
    /// raw YAML so an Add/Remove-project write does not erase it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) launcher: Option<serde_yaml::Value>,
}

// ---------------------------------------------------------------------------
// T1862: a legacy repo-root `agents.toml` registry, read ONCE by the import in `agents.rs` and
// never again. The launcher's own `agents-config.yaml` is the only source of projects.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct RegistryEntry {
    pub(crate) path: String,
    #[serde(default = "registry_default_status")]
    pub(crate) status: String, // "active" | "on-hold" | "disabled"
    #[serde(default = "registry_default_priority")]
    pub(crate) priority: i32,
    #[serde(default)]
    pub(crate) color: Option<String>,
    #[serde(default)]
    pub(crate) quick_actions: Vec<String>,
    // A `[<id>.defaults]` table is ignored since 2026-09-28 (owner principle: Claude Code's own
    // settings decide model, effort and permissions); serde skips the unknown key.
}

pub(crate) fn registry_default_status() -> String {
    "active".into()
}

pub(crate) fn registry_default_priority() -> i32 {
    99
}

// ---------------------------------------------------------------------------
// Session registry. T611: one PTY master per session.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SessionState {
    /// Normal operation — write_session accepts user messages
    Active,
    /// Phase 7.5: an external terminal owned this session and the launcher paused its writes. B264
    /// O8/O12 removed the command that set it ("Open in terminal"); the variant stays for now because
    /// "paused-external" is part of the /orchestrator/sessions wire format.
    PausedExternal,
    /// Child died unexpectedly, awaiting respawn z --resume
    Crashed,
}

/// T611: a session's input, the PTY master writer (raw bytes). Wraps an `Arc`, so `Clone` is
/// cheap. B264: the `-p` (stream-json) pipe variant is gone; every session is a PTY session.
#[derive(Clone)]
pub enum SessionWriter {
    Pty(Arc<crate::pty::PtyWriter>),
}

/// T611: a session's child process. Its portable-pty child is killed on drop (portable-pty has no
/// kill-on-drop).
pub enum SessionChild {
    Pty {
        child: Box<dyn portable_pty::Child + Send + Sync>,
        _master: Box<dyn portable_pty::MasterPty + Send>,
    },
}

impl SessionChild {
    /// B459: the OS pid of what this session spawned, when the PTY layer knows it.
    pub fn pid(&self) -> Option<i32> {
        let SessionChild::Pty { child, .. } = self;
        child.process_id().map(|p| p as i32)
    }

    /// B3: kill the child and say whether it worked. `close_session` removes the registry entry
    /// first, so a silent failed kill left a `claude` nothing could address. `Drop` stays the net.
    pub fn kill_now(&mut self) -> Result<(), String> {
        let SessionChild::Pty { child, .. } = self;
        child.kill().map_err(|e| format!("pty kill: {e}"))
    }
}

impl Drop for SessionChild {
    fn drop(&mut self) {
        let SessionChild::Pty { child, .. } = self;
        // Usually a no-op: `close_session` already killed it explicitly. An error here on a
        // path that did NOT is the orphan case, and it must not be silent (it was).
        if let Err(e) = child.kill() {
            log::warn!(
                "SessionChild::drop — kill failed, a claude process may be orphaned \
                 (it still holds its checkout): {e}"
            );
        }
    }
}

pub struct SessionHandle {
    /// Persistent input writer — raw keystrokes to the PTY.
    pub writer: SessionWriter,
    /// Reader/watcher task — tails the transcript JSONL.
    pub(crate) _reader_handle: tokio::task::JoinHandle<()>,
    /// Child process, killed in SessionChild::drop.
    pub(crate) _child: SessionChild,
    /// Session UUID - used for --resume after crash recovery + Phase 7.5 external resume
    pub session_uuid: String,
    /// State machine: active (normal) / paused-external (P7.5) / crashed (awaiting respawn)
    pub state: Arc<parking_lot::Mutex<SessionState>>,
    /// T1371: identity on the handle, so `list_active_sessions` can enumerate the registry.
    pub agent_id: String,
    pub working_dir: String,
    pub spawned_at: String,
    /// B492: `SessionInfo::process_started_at`, kept so a detached / adopted pane gets the same.
    pub process_started_at: Option<String>,
    /// B433: the session is in Remote Control - started with `--remote-control`, or joined later
    /// from the pane's menu (`mark_session_remote_control`); `list_active_sessions` carries it so an
    /// adopted pane (a detached window, a reload) still shows the mark.
    pub remote_control: bool,
    /// T616: true once the PTY responder saw ESC[?2004h (bracketed paste); gates the paste submit
    /// in `write_session`.
    pub bracketed_paste: Arc<std::sync::atomic::AtomicBool>,
    /// B119: whether the paste markers reach this session's Claude Code, fixed at spawn
    /// (`pty::paste_markers_reach_child`).
    pub paste_markers_reach_child: bool,
    /// T1865: true once Claude Code drew its main prompt (`pty::CcReadyScan`); never cleared.
    /// `write_session` holds a send until then, at most `pty::CC_READY_WAIT_MS`. Always true on
    /// a re-attached session host.
    pub cc_ready: Arc<std::sync::atomic::AtomicBool>,
    /// B541: true from a new `claude attach` (a `--bg` start, or E3 a re-attach) until one submit
    /// showed on Claude Code's input line; while it is, `write_session` pastes again what the
    /// session dropped (SessionStart hooks still running, an attach just begun) and sends the
    /// Enter only once the text shows.
    pub input_unconfirmed: Arc<std::sync::atomic::AtomicBool>,
    /// B656: one echo-confirmed submit at a time per session (a second send pasted while the first
    /// waited for its echo joined the same input line and went in as one message).
    pub echo_gate: Arc<parking_lot::Mutex<()>>,
    /// T1371: capped ring buffer of raw PTY output for late subscribers (a detached window): they
    /// read it with `read_session_backlog`, then apply live events with `seq > last_seq`.
    pub out_backlog: Arc<parking_lot::Mutex<Vec<u8>>>,
    /// T1371: chunk counter paired with `out_backlog`; each `session:` event carries its `seq`.
    pub out_seq: Arc<std::sync::atomic::AtomicU64>,
    /// B655: every byte ever appended to `out_backlog` (the ring drops its oldest bytes at its cap,
    /// so an index into it stops marking a moment once it is full; this total does not).
    pub out_bytes: Arc<std::sync::atomic::AtomicU64>,
    /// Epoch-ms of the last PTY byte (0 = none yet), for the perf HUD and liveness diagnostics.
    pub last_out_ms: Arc<std::sync::atomic::AtomicU64>,
    /// s849: the terminal questions this PTY asked and has not had answered, one answer each across
    /// both responders (`pty::QueryLedger`). `None` = no gating (the session host).
    pub(crate) query_ledger: Option<Arc<parking_lot::Mutex<crate::pty::QueryLedger>>>,
    /// B419 review 1: does this session run with every permission prompt skipped? `Some(true)` /
    /// `Some(false)` as the launcher started it; `None` = it joined a running process (an attach or a
    /// host re-attach) whose mode the launcher has no record of. `/orchestrator/write` reads it.
    pub bypass: Option<bool>,
    /// B448 (2): the grid every parser was last told (`pty::pack_grid`, 0 = never), set before the
    /// PTY itself resizes - `read_session_backlog` reports it, so a pane mounting mid-resize does
    /// not take the PTY's old size after the `pty-size` event gave it the new one.
    pub(crate) grid_size: Arc<std::sync::atomic::AtomicU32>,
    /// B448 (3): one `pty_resize` at a time per session (the visible terminal's resize and the
    /// repaint nudge could interleave their grid / PTY steps).
    pub(crate) resize_gate: Arc<parking_lot::Mutex<()>>,
}

impl SessionHandle {
    /// B459: see [`SessionChild::pid`].
    pub(crate) fn child_pid(&self) -> Option<i32> {
        self._child.pid()
    }

    /// B3: kill this session's child, reporting the outcome ([`SessionChild::kill_now`]).
    pub fn kill_child(&mut self) -> Result<(), String> {
        self._child.kill_now()
    }
}

impl Drop for SessionHandle {
    fn drop(&mut self) {
        // The PTY tail task polls a file forever — abort it on close.
        self._reader_handle.abort();
    }
}

#[derive(Default)]
pub struct SessionRegistry {
    pub sessions: Mutex<HashMap<String, Arc<parking_lot::Mutex<SessionHandle>>>>,
    /// T1411: sessions THIS launcher closed. Their transcripts stay "fresh" for 30 min, so without
    /// this the occupancy guard would block the next spawn into the same checkout.
    pub closed: Mutex<std::collections::HashSet<String>>,
}

#[derive(Debug, Serialize, Clone)]
pub struct SessionInfo {
    pub session_id: String,
    pub agent_id: String,
    pub working_dir: String,
    pub spawned_at: String,
    /// s792: the model this spawn resolved (what went to `--model`), None when claude picks its
    /// default. Returned with the session: the `system/init` event is emitted before the frontend
    /// subscribes, so it never reached the welcome card.
    pub model: Option<String>,
    /// s850: the permission value this spawn resolved (what `permission_args` turned into argv);
    /// the statusline shows this rather than re-deriving it.
    pub permission: Option<String>,
    /// B101: the `--effort` this spawn passed (a launch choice, or on resume the last level).
    /// `None` = no flag. Shown until the first reply.
    pub effort: Option<String>,
    /// B433: the session started with `--remote-control` (it shows in claude.ai/code and the
    /// Claude app); the pane header marks it.
    pub remote_control: bool,
    /// B492: when the Claude Code PROCESS this pane talks to started (RFC 3339): now for a new
    /// process, the host's own start on a session-host re-attach, `None` when it joined a process
    /// whose start is unknown (Claude Code's background job). A background task started before it
    /// belongs to a process that is gone; `None` keeps every start.
    pub process_started_at: Option<String>,
    /// B518: the session keeps running without its pane (Claude Code's background, or a session
    /// host), so the pane's close offers "Keep running in background".
    #[serde(default)]
    pub keepable: bool,
}

// ---------------------------------------------------------------------------
// Shared session types (the command handlers live in sessions.rs / pty.rs).
// ---------------------------------------------------------------------------

/// Per-session overrides passed from the UI: a choice made for ONE launch. A field left None
/// passes no flag, so Claude Code's own settings apply.
#[derive(Debug, Default, Clone, Deserialize)]
pub struct SessionOverrides {
    pub permission: Option<String>,
    pub effort: Option<String>,
    pub model: Option<String>,
    /// T637: `--fallback-model` for this launch. None -> none.
    pub fallback_model: Option<String>,
    /// T328: `--resume <uuid>` instead of `--session-id <new uuid>`.
    pub resume_uuid: Option<String>,
    /// The cwd instead of the agent's working dir; the worktree spawn creates the worktree first
    /// (`create_worktree_for_agent`) and passes its path here.
    pub working_dir_override: Option<String>,
    /// T480: `--system-prompt-file <path>`, relative to the repo root or absolute.
    pub system_prompt_file: Option<String>,
    /// T1902: "append" = `--append-system-prompt-file`; absent or anything else = replace
    /// (`--system-prompt-file`), so older configs keep their behaviour.
    pub system_prompt_mode: Option<String>,
    /// T611 / B264: IGNORED. Every spawn is PTY; the `-p` (stream-json) transport is gone. Kept so
    /// older callers and stored launch options that still send it deserialize.
    pub transport: Option<String>,
    /// T1411: override of the live-session guard, set only after the operator confirms the
    /// occupying session is dead. Absent / false = guard ON (fail-safe).
    pub allow_occupied: Option<bool>,
    /// B419: the spawn came from OUTSIDE the app (`/orchestrator/spawn`, `--spawn`); set only by
    /// `spawn_policy::admit_outside_spawn`, never read from a caller's JSON (`serde(skip)`).
    #[serde(skip)]
    pub external: bool,
}

/// T350: a transcript message for the resume viewer and the StreamView replay.
#[derive(Debug, Clone, serde::Serialize)]
pub struct TranscriptMessage {
    /// "user" | "assistant" | "system" — depends on jsonl shape.
    pub role: String,
    /// Structured content blocks (text/thinking/tool_use/tool_result) - the frontend
    /// maps them 1:1 to RenderedBlock and pairs tool_use <-> tool_result.
    pub blocks: Vec<TranscriptBlock>,
    /// Optional timestamp in ISO-8601 format (when the jsonl line carries a `timestamp` field).
    pub timestamp: Option<String>,
    /// s811: origin markers of the outer jsonl line (`isMeta`), so the replay labels non-human
    /// `user` turns like the live path (classifyUserTurn).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_meta: Option<bool>,
    /// `origin.kind` on the line (e.g. "human", "task-notification").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin_kind: Option<String>,
    /// T1710: MEASURED fresh tokens of an assistant line (`input_tokens + cache_creation_input_tokens`),
    /// so a resumed session's turn dividers show `+N tok`. `None` when absent or zero.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_fresh_tokens: Option<u64>,
    /// T1745: the rest of `message.usage`, for the resumed per-turn breakdown. `None` when absent:
    /// unknown renders as "?", never 0.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_cache_creation: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_cache_creation_5m: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_cache_creation_1h: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_cache_read: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_input: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_output: Option<u64>,
    /// T1745: `message.id`. CC writes one record per content block with the same id + usage, so
    /// this key collapses the repeats into one accounting event.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_call_id: Option<String>,
    /// B69: `thinkingDurationMs` (CC 2.1.287+), so the replayed fold says "Thought for N s".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_duration_ms: Option<u64>,
    /// B493: a `system` line's `subtype` (e.g. `away_summary`, CC's recap), so the replay labels it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtype: Option<String>,
    /// B493: the `system/turn_duration` record that closed the turn after this message (its
    /// `durationMs` and timestamp), so the replay draws the end-of-turn line Claude Code draws.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_ended_at: Option<String>,
    /// B585 review (4): a SUB-turn's record after this message (`pendingBackgroundAgentCount` > 0):
    /// how many agents Claude Code still waited for, so the replay draws its waiting row as the
    /// live pane does.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_waiting_agents: Option<u64>,
    /// B833: a message taken into a running turn (Claude Code wrote no user row for it).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mid_turn: Option<bool>,
    /// B493: `toolUseResult.answers` of an AskUserQuestion result line (question text -> answer),
    /// so a replayed question card shows the answer that was given.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_answers: Option<serde_json::Value>,
    /// B493 review: `toolUseResult.annotations` beside them (the notes the live card shows).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_annotations: Option<serde_json::Value>,
}

/// T350: a block inside a transcript message, tagged by `kind`.
#[derive(Debug, Clone, serde::Serialize)]
pub struct TranscriptBlock {
    /// "text" | "thinking" | "tool_use" | "tool_result"
    pub kind: String,
    /// For text/thinking
    pub text: Option<String>,
    /// For tool_use (own id) and tool_result (a reference to the tool_use)
    pub tool_use_id: Option<String>,
    /// For tool_use
    pub tool_name: Option<String>,
    /// For tool_use - arbitrary JSON input (Edit { path, old_string, ... }, Bash { command }, etc.)
    pub tool_input: Option<serde_json::Value>,
    /// For tool_result
    pub tool_result_content: Option<String>,
    /// For tool_result
    pub is_error: Option<bool>,
    /// For thinking - the opaque block signature (T1797: it marks an Opus 5.5 progress note).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
}

/// T350: a cross-pane search hit (Ctrl+Shift+F); a linear scan over the JSONL, no index.
#[derive(Debug, Clone, serde::Serialize)]
pub struct SearchHit {
    /// Agent id (for filtering in the UI + the agent color).
    pub agent_id: String,
    /// Session UUID.
    pub uuid: String,
    /// The agent's working dir (to open the viewer / spawn with --resume).
    pub working_dir: String,
    /// The session's last-modified time (Unix epoch seconds).
    pub mtime: u64,
    /// Line offset in the jsonl file (debug + a future jump-to-line).
    pub line_no: u32,
    /// "user" | "assistant" | etc.
    pub role: String,
    /// A 3-line snippet (~280 chars) with `<<` / `>>` highlight markers around the match.
    pub snippet: String,
}
