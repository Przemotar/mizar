//! The observability event: what the reader loop records about a session (skills, reads, tools, injections, context loads).
//! B83: split out of `observability.rs`; every item is re-exported from `crate::observability`.

use super::*;

/// Per-tool event captured z stream-json output.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ObservabilityEvent {
    /// Skill tool invocation - the agent called the Skill tool.
    Skill {
        session_id: String,
        tool_use_id: String,
        /// Skill name (e.g., "non-stop-mode", "superpowers:brainstorming").
        skill_name: String,
        /// Args string (may be empty).
        args: String,
        /// s811: the size of the SKILL.md body that gets injected, stat-ed from
        /// `<cwd>/.claude/skills/<name>/SKILL.md` (fallback `~/.claude/skills/...`); None for
        /// plugin-scoped names or a missing file.
        #[serde(skip_serializing_if = "Option::is_none")]
        bytes: Option<u64>,
        /// 1-indexed conversation turn (incremented per stream-json `result` event).
        turn: u32,
        /// Unix epoch ms.
        timestamp: i64,
    },
    /// Read tool invocation - the agent read a file.
    FileRead {
        session_id: String,
        tool_use_id: String,
        /// Absolute file path (Windows backslashes escaped in the string).
        file_path: String,
        /// Optional offset (1-indexed line start).
        offset: Option<u64>,
        /// Optional limit (lines count).
        limit: Option<u64>,
        /// Optional PDF page range ("1-5", "3", etc.).
        pages: Option<String>,
        /// s841 point 7: WHAT of the file came in ("whole" / "lines 10-40" / "first 50 lines" /
        /// "matches only"), for reads recognised inside a Bash command (`lib/bash_reads`). `None` =
        /// the `Read` tool, whose offset / limit / pages fields say it.
        scope: Option<String>,
        /// s702: the file's size on disk ("is this what is eating my context?"); `None` when it
        /// could not be stat-ed.
        bytes: Option<u64>,
        /// 1-indexed conversation turn (incremented per stream-json `result` event).
        turn: u32,
        /// Unix epoch ms.
        timestamp: i64,
    },
    /// s702: what the session carries BEFORE its first turn (the CLAUDE.md chain for the cwd, the
    /// user-level CLAUDE.md, a custom system prompt). Emitted at spawn with `turn: 0`.
    ContextPreload {
        session_id: String,
        /// Absolute path of the preloaded file.
        file_path: String,
        /// What role it plays: "claude_md" | "user_claude_md" | "system_prompt".
        role: String,
        /// Size on disk in bytes (None = could not stat).
        bytes: Option<u64>,
        /// Always 0 — this is what exists before turn 1.
        turn: u32,
        /// Unix epoch ms.
        timestamp: i64,
    },
    /// Any tool_use not covered by Skill / FileRead (Edit / Write / Bash / Grep / Task / …): the
    /// per-turn activity timeline.
    Tool {
        session_id: String,
        tool_use_id: String,
        /// Tool name verbatim (e.g., "Bash", "Edit", "Grep").
        tool_name: String,
        /// One-line human summary derived from input (command / file_path / pattern / …).
        summary: String,
        /// 1-indexed conversation turn.
        turn: u32,
        /// Unix epoch ms.
        timestamp: i64,
    },
    /// s811: what came BACK from a tool, and its SIZE (what landed in the model's context). Merged
    /// into the tool_use row by `tool_use_id`, never its own row.
    ToolResult {
        session_id: String,
        /// The tool_use this result answers.
        tool_use_id: String,
        /// Size of the result content in bytes (UTF-8 of the text the model receives).
        bytes: u64,
        /// Whether the tool reported an error.
        is_error: bool,
        /// 1-indexed conversation turn.
        turn: u32,
        /// Unix epoch ms.
        timestamp: i64,
    },
    /// s811: INJECTED context - a user-role transcript line the operator did not type
    /// (system-reminders, hook output, skill bodies; `isMeta` or a `<system-reminder>` block), with
    /// its SIZE. On the PTY transport a Skill's body never reaches the JSONL; it shows only as the
    /// file size on the Skill row.
    Injected {
        session_id: String,
        /// T1745: the transcript record's `uuid`, for the on-demand content preview.
        record_uuid: String,
        /// "system-reminder" when the text carries that block, else "injected-context".
        label: String,
        /// UTF-8 byte length of the injected text.
        bytes: u64,
        /// 1-indexed conversation turn.
        turn: u32,
        /// Unix epoch ms.
        timestamp: i64,
    },
    /// s825: CONTEXT LOADS CC records as `attachment` rows and never renders: the instruction files
    /// (`instructions`, one row per file: the CLAUDE.md chain with @-imports and memory), the skill /
    /// agent / tool catalogues, the session context, hook output (`hook_additional_context`) and the
    /// first `prompt_snapshot` (the whole system prompt). MEASURED: the disk guess alone showed 5.6
    /// of 36 kB. Live capture only: the extractor reads the RAW tail line (the forwarder drops these).
    ContextLoad {
        session_id: String,
        /// T1745: the record's `uuid`; the preview fetches the FULL text by it (the store keeps sizes,
        /// never payloads). Empty = not resolvable.
        record_uuid: String,
        /// Family: "instructions" | "hook" | "skill_listing" | "agent_listing" | "deferred_tools" | "mcp_instructions" |
        /// "session_context" | "prompt_snapshot" | the raw attachment type for small metadata.
        label: String,
        /// Human detail: the file path (+ its type), the hook name (+ event), "50 skills", ...
        detail: String,
        /// UTF-8 byte length of the loaded content.
        bytes: u64,
        /// 0 = loaded before turn 1 (startup families); else the 1-indexed turn.
        turn: u32,
        /// Unix epoch ms.
        timestamp: i64,
    },
    /// s811: the MEASURED per-turn context growth, `input_tokens + cache_creation_input_tokens` of an
    /// assistant message's `usage`, summed per turn as "+N tok". Never its own row. Emitted live and
    /// (T1710) by the transcript backfill.
    ContextGrowth {
        session_id: String,
        /// Fresh tokens added by this API call (non-cached input + cache creation).
        fresh_tokens: u64,
        /// T1745: the FULL `usage` breakdown ("+N ctx (cache write) - read R - out M").
        /// `cache_creation_input_tokens`: what this call WROTE into the cache.
        cache_creation_tokens: u64,
        /// 5-minute-tier slice of the cache write (`cache_creation.ephemeral_5m_input_tokens`).
        cache_creation_5m: u64,
        /// 1-hour-tier slice of the cache write (`cache_creation.ephemeral_1h_input_tokens`).
        cache_creation_1h: u64,
        /// `cache_read_input_tokens` - context re-read from cache (cheap, not growth).
        cache_read_tokens: u64,
        /// `input_tokens` - uncached input.
        input_tokens: u64,
        /// `output_tokens` - what the model produced.
        output_tokens: u64,
        /// T1745 (MEASURED): CC writes ONE record per assistant CONTENT BLOCK, each repeating the same
        /// `message.id` and `usage` (156 ids across 278 records), which counted turns x2 / x3. This id
        /// lets `ObservabilityState::append` fold the repeats into one event.
        api_call_id: String,
        /// 1-indexed conversation turn.
        turn: u32,
        /// Unix epoch ms.
        timestamp: i64,
    },
}

impl ObservabilityEvent {
    /// Common accessor: session_id for per-session log routing.
    pub fn session_id(&self) -> &str {
        match self {
            Self::Skill { session_id, .. } => session_id,
            Self::FileRead { session_id, .. } => session_id,
            Self::Tool { session_id, .. } => session_id,
            Self::ContextPreload { session_id, .. } => session_id,
            Self::ToolResult { session_id, .. } => session_id,
            Self::ContextGrowth { session_id, .. } => session_id,
            Self::Injected { session_id, .. } => session_id,
            Self::ContextLoad { session_id, .. } => session_id,
        }
    }

    /// Common accessor: timestamp for chronological sorting.
    pub fn timestamp(&self) -> i64 {
        match self {
            Self::Skill { timestamp, .. } => *timestamp,
            Self::FileRead { timestamp, .. } => *timestamp,
            Self::Tool { timestamp, .. } => *timestamp,
            Self::ContextPreload { timestamp, .. } => *timestamp,
            Self::ToolResult { timestamp, .. } => *timestamp,
            Self::ContextGrowth { timestamp, .. } => *timestamp,
            Self::Injected { timestamp, .. } => *timestamp,
            Self::ContextLoad { timestamp, .. } => *timestamp,
        }
    }

    /// Common accessor: 1-indexed conversation turn (grouping + backfill asserts).
    #[allow(dead_code)] // exercised by the parse/backfill tests below; kept as a stable accessor.
    pub fn turn(&self) -> u32 {
        match self {
            Self::Skill { turn, .. } => *turn,
            Self::FileRead { turn, .. } => *turn,
            Self::Tool { turn, .. } => *turn,
            Self::ContextPreload { turn, .. } => *turn,
            Self::ToolResult { turn, .. } => *turn,
            Self::ContextGrowth { turn, .. } => *turn,
            Self::Injected { turn, .. } => *turn,
            Self::ContextLoad { turn, .. } => *turn,
        }
    }

    /// T1745: a STABLE identity for "the same thing entering the context", so `append_deduped`
    /// ingests idempotently. Two producers read the same records (the live `JsonlTail` and the
    /// backfill StreamView fires on every mount), and CC repeats one call's `usage` per block.
    /// It EXCLUDES the timestamp: a re-read carries another clock and must not create a row.
    pub fn identity(&self) -> String {
        match self {
            Self::Skill {
                session_id,
                tool_use_id,
                skill_name,
                turn,
                ..
            } => {
                format!("skill|{session_id}|{turn}|{tool_use_id}|{skill_name}")
            }
            Self::FileRead {
                session_id,
                tool_use_id,
                file_path,
                turn,
                ..
            } => {
                format!("file_read|{session_id}|{turn}|{tool_use_id}|{file_path}")
            }
            Self::Tool {
                session_id,
                tool_use_id,
                tool_name,
                turn,
                ..
            } => {
                format!("tool|{session_id}|{turn}|{tool_use_id}|{tool_name}")
            }
            Self::ToolResult {
                session_id,
                tool_use_id,
                bytes,
                turn,
                ..
            } => {
                format!("tool_result|{session_id}|{turn}|{tool_use_id}|{bytes}")
            }
            Self::ContextPreload {
                session_id,
                file_path,
                role,
                turn,
                ..
            } => {
                format!("preload|{session_id}|{turn}|{role}|{file_path}")
            }
            Self::Injected {
                session_id,
                label,
                bytes,
                turn,
                ..
            } => {
                format!("injected|{session_id}|{turn}|{label}|{bytes}")
            }
            Self::ContextLoad {
                session_id,
                label,
                detail,
                bytes,
                turn,
                ..
            } => {
                format!("context_load|{session_id}|{turn}|{label}|{detail}|{bytes}")
            }
            // One API call = one growth event, however many block records repeat its usage.
            Self::ContextGrowth {
                session_id,
                api_call_id,
                turn,
                ..
            } => {
                format!("growth|{session_id}|{turn}|{api_call_id}")
            }
        }
    }
}
