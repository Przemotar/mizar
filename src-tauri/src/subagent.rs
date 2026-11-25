//! Subagent live usage (s813). MEASURED on ~1,220 subagent transcripts: a subagent (`Agent`/`Task`)
//! writes under the PARENT session:
//!
//! ```text
//! ~/.claude/projects/<sanitized-cwd>/<PARENT_SESSION_ID>/subagents/agent-<hash>.jsonl
//! ~/.claude/projects/<sanitized-cwd>/<PARENT_SESSION_ID>/subagents/agent-<hash>.meta.json
//! ```
//!
//! The `.meta.json` sidecar is the only reliable link to the dispatch (the child `.jsonl` reuses the
//! parent's `sessionId`):
//!
//! ```json
//! {"agentType":"general-purpose","description":"…","toolUseId":"toolu_…","spawnDepth":1,"model":"opus"}
//! ```
//!
//! `toolUseId` == the `id` of the parent's `Agent`/`Task` `tool_use`; `subagent_usage` resolves on it.
//!
//! * **child_session_id** = `agentId` (the `agent-<hash>` stem); every line carries the parent's id.
//! * **Nesting**: subagents of ANY depth live FLAT in the same `subagents/` dir; a depth-2 agent's
//!   `meta.toolUseId` is a `tool_use` id emitted inside a depth-1 transcript. `child_count` = the
//!   metas whose `toolUseId` is one of the child's own dispatches (0 = a leaf).
//! * **model**: `meta.model` is only the spawn alias; the last `"model":"claude-…"` in the child
//!   transcript is preferred.

use serde::Serialize;
use std::path::{Path, PathBuf};

/// Live usage for one dispatched subagent. `subagent_usage` returns `None` (not `Err`) when the
/// child transcript cannot be found yet — a just-dispatched subagent may not have written one.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SubagentUsage {
    /// The subagent's `agentId` (the `agent-<hash>` filename stem). NOT a distinct session id — the
    /// child transcript reuses the parent's `sessionId`; this is the only per-child identifier.
    pub child_session_id: Option<String>,
    /// Input side summed over every assistant `usage` block (input + cache_read + cache_creation):
    /// "tokens processed", dominated by cache reads.
    pub input_tokens: u64,
    /// Σ `output_tokens` — the tokens the subagent actually generated (the least ambiguous figure).
    pub output_tokens: u64,
    /// Breakdown of the input side, so the frontend can render any slice honestly.
    pub cache_read_tokens: u64,
    pub cache_creation_tokens: u64,
    /// s836 point 7 / F4: what is in the CONTEXT WINDOW now - the LAST `usage` block's input side.
    /// The tray once printed the summed figure (524.3k) beside a card reading 27.0k.
    pub context_tokens: u64,
    /// Real running model id (`claude-…`) from the child transcript tail; falls back to the coarse
    /// `meta.model` spawn alias (`opus`/`sonnet`/`haiku`) when the transcript has none yet.
    pub model: Option<String>,
    /// s836 point G: the subagent's effort. MEASURED (four live transcripts): every assistant row
    /// has a TOP-LEVEL `"effort":"medium"`; the `meta.json` has none. `None` = no effort row yet; the
    /// frontend then shows the parent's, marked "(inherited)", or nothing. Never guessed.
    pub effort: Option<String>,
    /// Last activity, Unix epoch MILLIS, from the newest `timestamp` in the child transcript.
    pub last_activity_ms: u64,
    /// `meta.agentType` (e.g. `general-purpose`, `claude-code-guide`).
    pub agent_type: Option<String>,
    /// `meta.spawnDepth` (1 = dispatched from the top session).
    pub spawn_depth: u32,
    /// Number of this subagent's OWN live children (reliably derived — see the module doc). 0 = leaf.
    pub child_count: u32,
    /// s835: the newest tool call, "<Tool> <target>" ([`last_tool_action`]), from the transcript
    /// only (the launcher assumes no worktree or harness convention). `None` = no tool call yet.
    pub last_action: Option<String>,
    /// s836 point 10: tool calls made; a FINISHED row says "report · N tools".
    pub tool_calls: u32,
}

/// s836 point 10: count the `tool_use` blocks, assistant side only (`user` lines are the results).
pub fn count_tool_calls(content: &str) -> u32 {
    let mut n = 0u32;
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
            continue;
        }
        let Some(blocks) = v
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_array())
        else {
            continue;
        };
        for b in blocks {
            if b.get("type").and_then(|t| t.as_str()) == Some("tool_use") {
                n += 1;
            }
        }
    }
    n
}

/// s835: the newest tool call as "<Tool> <primary target>", assistant side only (`user` lines are
/// tool RESULTS). The target per tool:
///   Bash        -> `description` when present, else the first 60 chars of `command`
///   Edit/Write/Read/NotebookEdit -> the file's basename
///   Agent/Task  -> its `description`
///   anything else -> the tool name alone (an invented target would be worse than none)
pub fn last_tool_action(content: &str) -> Option<String> {
    let mut found: Option<String> = None;
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
            continue;
        }
        let Some(blocks) = v
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_array())
        else {
            continue;
        };
        for b in blocks {
            if b.get("type").and_then(|t| t.as_str()) != Some("tool_use") {
                continue;
            }
            let Some(name) = b.get("name").and_then(|x| x.as_str()).filter(|n| !n.is_empty()) else {
                continue;
            };
            let input = b.get("input");
            let field = |key: &str| -> Option<String> {
                input
                    .and_then(|i| i.get(key))
                    .and_then(|x| x.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
            };
            let target = match name {
                "Bash" => field("description").or_else(|| {
                    field("command").map(|c| {
                        let one_line = c.split('\n').next().unwrap_or("").trim().to_string();
                        if one_line.chars().count() > 60 {
                            format!("{}…", one_line.chars().take(60).collect::<String>())
                        } else {
                            one_line
                        }
                    })
                }),
                "Edit" | "Write" | "Read" | "NotebookEdit" => field("file_path")
                    .or_else(|| field("notebook_path"))
                    .map(|p| p.rsplit(['/', '\\']).next().unwrap_or(&p).to_string()),
                "Agent" | "Task" => field("description"),
                _ => None,
            };
            found = Some(match target {
                Some(t) if !t.is_empty() => format!("{name} {t}"),
                _ => name.to_string(),
            });
        }
    }
    found
}

/// One `agent-<hash>.meta.json` sidecar.
#[derive(Debug, serde::Deserialize)]
struct MetaJson {
    #[serde(rename = "toolUseId")]
    tool_use_id: Option<String>,
    #[serde(rename = "agentType")]
    agent_type: Option<String>,
    #[serde(rename = "spawnDepth")]
    spawn_depth: Option<u32>,
    model: Option<String>,
    /// T1736: the dispatch's short title (absent on older runs).
    description: Option<String>,
    /// T1746: `"stoppedByUser": true` or nothing ("killed by the operator" vs no claim).
    #[serde(rename = "stoppedByUser")]
    stopped_by_user: Option<bool>,
    /// B495: CC 2.1.319 writes `"finished": true` into a finished agent's sidecar (19 of 19 in a
    /// measured session), also for a plugin-steered agent that never wrote a transcript.
    finished: Option<bool>,
    /// s836 point G: present on every dispatch with a worktree, absent otherwise (then "unknown").
    #[serde(rename = "worktreePath")]
    worktree_path: Option<String>,
}

#[tauri::command]
pub async fn subagent_usage(
    parent_session_id: String,
    tool_use_id: String,
) -> Result<Option<SubagentUsage>, String> {
    // IO (a projects-root scan + a transcript parse) must not run on the main thread — see
    // `tests/command_threading.rs`. Mirrors `resume::read_resume_transcript`.
    tauri::async_runtime::spawn_blocking(move || subagent_usage_blocking(&parent_session_id, &tool_use_id))
        .await
        .map_err(|e| format!("spawn_blocking join: {e}"))?
}

fn subagent_usage_blocking(
    parent_session_id: &str,
    tool_use_id: &str,
) -> Result<Option<SubagentUsage>, String> {
    let home = dirs::home_dir().ok_or_else(|| "no home dir".to_string())?;
    let projects_root = home.join(".claude").join("projects");
    // B483: a pane that followed `/clear` dispatches into its current conversation; a row drawn
    // before the clear still finds its subagent under the pane's own id.
    let current = crate::transcript_follow::current(parent_session_id);
    if current != parent_session_id {
        if let Some(u) = subagent_usage_in_root(&projects_root, &current, tool_use_id)? {
            return Ok(Some(u));
        }
    }
    subagent_usage_in_root(&projects_root, parent_session_id, tool_use_id)
}

/// Resolution against an explicit `~/.claude/projects` root. The IO seam — the command wraps this
/// with the real home dir; tests point it at a fixture tree.
pub fn subagent_usage_in_root(
    projects_root: &Path,
    parent_session_id: &str,
    tool_use_id: &str,
) -> Result<Option<SubagentUsage>, String> {
    // `parent_session_id` is joined into a filesystem path — reject traversal (the frontend supplies
    // a real session UUID, but the id crosses the IPC boundary as an opaque string).
    crate::path::reject_unsafe_component(parent_session_id, "parent session id")?;
    let Some(subagents_dir) = find_subagents_dir(projects_root, parent_session_id) else {
        // No `subagents/` dir for this session anywhere → nothing dispatched yet (or wrong session).
        return Ok(None);
    };
    Ok(resolve_in_subagents_dir(&subagents_dir, tool_use_id))
}

/// Locate `~/.claude/projects/*/<parent_session_id>/subagents/` by probing every project dir (the
/// command gets no cwd; session ids are UUIDs). R05: remembered per session (`subagents_dir_cached`).
fn find_subagents_dir(projects_root: &Path, parent_session_id: &str) -> Option<PathBuf> {
    subagents_dir_cached(projects_root, parent_session_id)
}

/// In a `subagents/` dir, the child with `meta.toolUseId == tool_use_id`: its usage and its own
/// children. `None` when no meta matches or the transcript is missing.
fn resolve_in_subagents_dir(subagents_dir: &Path, tool_use_id: &str) -> Option<SubagentUsage> {
    let metas = read_metas(subagents_dir);
    // Find the meta whose dispatch tool_use id matches.
    let (jsonl_path, agent_id, meta) = metas.iter().find_map(|(stem, _path, meta)| {
        if meta.tool_use_id.as_deref() == Some(tool_use_id) {
            let jsonl = subagents_dir.join(format!("{stem}.jsonl"));
            let agent_id = stem.strip_prefix("agent-").unwrap_or(stem).to_string();
            Some((jsonl, agent_id, meta))
        } else {
            None
        }
    })?;

    // Missing transcript = just dispatched: None, not zeros. R05: parsed once per file change.
    let parsed = parsed_transcript(&jsonl_path)?;
    let acc = parsed.acc.clone();
    // Real model from the transcript tail wins over the coarse spawn alias in meta.
    let model = acc.last_model.or_else(|| meta.model.clone());

    // Nesting: the tool_use ids this subagent itself dispatched, matched against sibling metas in the
    // SAME flat dir (all descendants of the top session live here regardless of depth).
    let spawned = &parsed.spawned;
    let child_count = metas
        .iter()
        .filter(|(_, _, m)| {
            m.tool_use_id
                .as_deref()
                .is_some_and(|id| spawned.iter().any(|s| s == id))
        })
        .count() as u32;

    Some(SubagentUsage {
        child_session_id: Some(agent_id),
        input_tokens: acc.input_tokens + acc.cache_read_tokens + acc.cache_creation_tokens,
        output_tokens: acc.output_tokens,
        cache_read_tokens: acc.cache_read_tokens,
        cache_creation_tokens: acc.cache_creation_tokens,
        context_tokens: acc.last_context_tokens,
        model,
        effort: acc.last_effort,
        last_activity_ms: acc.last_activity_ms,
        agent_type: meta.agent_type.clone(),
        spawn_depth: meta.spawn_depth.unwrap_or(0),
        child_count,
        last_action: parsed.last_action.clone(),
        tool_calls: parsed.tool_calls,
    })
}

/// Read every `agent-*.meta.json` in a subagents dir → (filename-stem, path, parsed meta).
/// The stem is `agent-<hash>` (no extension), used to derive both the `.jsonl` name and the agentId.
fn read_metas(subagents_dir: &Path) -> Vec<(String, PathBuf, MetaJson)> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(subagents_dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(stem) = name.strip_suffix(".meta.json") else {
            continue;
        };
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(meta) = serde_json::from_str::<MetaJson>(&text) else {
            continue;
        };
        out.push((stem.to_string(), path, meta));
    }
    out
}

// ---- R05: the subagent panel's poll ---------------------------------------------------------
//
// Every pane polls `list_subagents` every 3 s plus one `subagent_usage` per agent; each swept
// `~/.claude/projects` and parsed every transcript in full (MEASURED with 10 agents: ~2.5 s per
// pane per poll). Two bounded caches: the session's project dir (found once) and each transcript's
// parse keyed by (length, mtime).

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

const CACHE_CAP: usize = 512;

/// Everything the panel reads from one transcript, computed in one go.
#[derive(Debug)]
struct ParsedTranscript {
    acc: UsageAccum,
    last_line: Option<String>,
    last_action: Option<String>,
    tool_calls: u32,
    spawned: Vec<String>,
}

type ParseKey = (u64, Option<std::time::SystemTime>);

type ParseCache = Mutex<HashMap<PathBuf, (ParseKey, Arc<ParsedTranscript>)>>;

fn parse_cache() -> &'static ParseCache {
    static C: OnceLock<ParseCache> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The transcript's parse, re-read only when its length or mtime changed. `None` = no file yet.
fn parsed_transcript(path: &Path) -> Option<Arc<ParsedTranscript>> {
    let md = std::fs::metadata(path).ok()?;
    let key: ParseKey = (md.len(), md.modified().ok());
    if let Some((k, p)) = parse_cache().lock().ok()?.get(path) {
        if *k == key {
            return Some(p.clone());
        }
    }
    let content = std::fs::read_to_string(path).ok()?;
    let parsed = Arc::new(ParsedTranscript {
        acc: sum_usage_from_jsonl(&content),
        last_line: last_activity_line(&content),
        last_action: last_tool_action(&content),
        tool_calls: count_tool_calls(&content),
        spawned: collect_spawned_tool_use_ids(&content),
    });
    if let Ok(mut c) = parse_cache().lock() {
        if c.len() >= CACHE_CAP {
            c.clear();
        }
        c.insert(path.to_path_buf(), (key, parsed.clone()));
    }
    Some(parsed)
}

fn dir_cache() -> &'static Mutex<HashMap<(PathBuf, String), PathBuf>> {
    static C: OnceLock<Mutex<HashMap<(PathBuf, String), PathBuf>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

/// `<project dir>/<session>/subagents`, the project dir found once per session (by `<sid>.jsonl` or
/// `<sid>/`); before either exists the sweep repeats.
fn subagents_dir_cached(projects_root: &Path, parent_session_id: &str) -> Option<PathBuf> {
    let key = (projects_root.to_path_buf(), parent_session_id.to_string());
    let cached = dir_cache().lock().ok().and_then(|c| c.get(&key).cloned());
    let project = match cached {
        Some(p) => p,
        None => {
            let found = std::fs::read_dir(projects_root)
                .ok()?
                .flatten()
                .map(|e| e.path())
                .find(|p| {
                    p.join(format!("{parent_session_id}.jsonl")).is_file()
                        || p.join(parent_session_id).is_dir()
                })?;
            if let Ok(mut c) = dir_cache().lock() {
                if c.len() >= CACHE_CAP {
                    c.clear();
                }
                c.insert(key, found.clone());
            }
            found
        }
    };
    let dir = project.join(parent_session_id).join("subagents");
    dir.is_dir().then_some(dir)
}

/// Accumulated usage from a child transcript.
#[derive(Debug, Default, PartialEq, Clone)]
struct UsageAccum {
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    cache_creation_tokens: u64,
    /// s836 point 7 / F4: the LAST usage block's input side, overwritten (a level, not a total).
    last_context_tokens: u64,
    last_activity_ms: u64,
    /// s835: the OLDEST timestamp - when the agent started ("started 7m ago"; the last write's age
    /// resets on every write). 0 = unknown, never rendered as elapsed.
    first_activity_ms: u64,
    last_model: Option<String>,
    /// s836 point G: the newest top-level `effort` value in the transcript (see `SubagentUsage`).
    last_effort: Option<String>,
}

/// Sum usage over the assistant `message.usage` blocks, track the newest `timestamp` (ms) and the
/// last real `claude-*` model. Pure. A live transcript's last line can be truncated: an
/// unparseable line is skipped.
///
/// Claude Code writes one record per content block of a message (thinking, text, tool_use), each
/// repeating that message's `usage`: a `message.id` counts once, its LAST record's usage winning
/// (the same rule as `subagent_context::context_breakdown` and `usage-rounds.ts`, the T1745 class).
/// A record without an id (old shapes) is counted on its own.
fn sum_usage_from_jsonl(content: &str) -> UsageAccum {
    use std::collections::HashMap;
    let mut acc = UsageAccum::default();
    // message.id -> the usage already added for it (input, output, cache read, cache creation).
    let mut counted: HashMap<String, (u64, u64, u64, u64)> = HashMap::new();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if let Some(ts) = v.get("timestamp").and_then(|t| t.as_str()) {
            if let Some(ms) = parse_rfc3339_millis(ts) {
                if ms > acc.last_activity_ms {
                    acc.last_activity_ms = ms;
                }
                if acc.first_activity_ms == 0 || ms < acc.first_activity_ms {
                    acc.first_activity_ms = ms;
                }
            }
        }
        // s836 point G: `effort` is at the TOP level of an assistant row.
        if let Some(e) = v.get("effort").and_then(|e| e.as_str()) {
            if !e.is_empty() {
                acc.last_effort = Some(e.to_string());
            }
        }
        let Some(msg) = v.get("message") else { continue };
        if let Some(m) = msg.get("model").and_then(|m| m.as_str()) {
            // Skip CC's `<synthetic>` marker — a stamp, not a model (mirrors resume::parse_last_model).
            if !m.is_empty() && !m.starts_with('<') {
                acc.last_model = Some(m.to_string());
            }
        }
        if let Some(u) = msg.get("usage") {
            let input = u.get("input_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
            let cache_read = u
                .get("cache_read_input_tokens")
                .and_then(|x| x.as_u64())
                .unwrap_or(0);
            let cache_creation = u
                .get("cache_creation_input_tokens")
                .and_then(|x| x.as_u64())
                .unwrap_or(0);
            let output = u.get("output_tokens").and_then(|x| x.as_u64()).unwrap_or(0);
            let row = (input, output, cache_read, cache_creation);
            if let Some(id) = msg.get("id").and_then(|i| i.as_str()).filter(|i| !i.is_empty()) {
                if let Some(prev) = counted.insert(id.to_string(), row) {
                    // A repeat of a message already counted: take its earlier figures back out.
                    acc.input_tokens -= prev.0;
                    acc.output_tokens -= prev.1;
                    acc.cache_read_tokens -= prev.2;
                    acc.cache_creation_tokens -= prev.3;
                }
            }
            acc.input_tokens += input;
            acc.output_tokens += output;
            acc.cache_read_tokens += cache_read;
            acc.cache_creation_tokens += cache_creation;
            // s836 point 7 / F4: the newest block wins (a level, not a sum).
            acc.last_context_tokens = input + cache_read + cache_creation;
        }
    }
    acc
}

/// The `id`s of every `Agent`/`Task` `tool_use` block a transcript emitted — i.e. the subagents it
/// itself dispatched. Pure. Used to count nested children against sibling `meta.toolUseId`s.
fn collect_spawned_tool_use_ids(content: &str) -> Vec<String> {
    let mut ids = Vec::new();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let Some(blocks) = v
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_array())
        else {
            continue;
        };
        for b in blocks {
            if b.get("type").and_then(|t| t.as_str()) != Some("tool_use") {
                continue;
            }
            let name = b.get("name").and_then(|n| n.as_str()).unwrap_or("");
            if name == "Agent" || name == "Task" {
                if let Some(id) = b.get("id").and_then(|i| i.as_str()) {
                    ids.push(id.to_string());
                }
            }
        }
    }
    ids
}

/// RFC-3339 (with millis, e.g. `2026-08-03T15:08:47.406Z`) → Unix epoch millis. Pure.
fn parse_rfc3339_millis(iso: &str) -> Option<u64> {
    chrono::DateTime::parse_from_rfc3339(iso)
        .ok()
        .map(|dt| dt.timestamp_millis().max(0) as u64)
}

// ─────────────────────────────────────────────────────────────────────────────
// T1736: the SUBAGENT VIEWER's data layer. MEASURED (CC 2.1.269): each subagent writes a full
// JSONL with a meta.json sidecar (12 of 12 `Agent`/`Task` ids resolved through `toolUseId`); the
// parent transcript carried `isSidechain:true` on 0 of 1488 lines, so the per-agent file is the
// only source. Lines land within ~1 s of the dispatch and PER TURN (gaps up to 417 s): the viewer
// shows turns appearing, never a token stream.
/// One dispatched subagent of a session, as the `subagents/` dir knows it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SubagentEntry {
    /// `agent-<hash>` filename stem minus the prefix — the only per-child identifier
    /// (the child transcript reuses the PARENT's `sessionId`).
    pub agent_id: String,
    /// `meta.toolUseId` — the `Agent`/`Task` `tool_use` id in the parent transcript.
    pub tool_use_id: Option<String>,
    pub agent_type: Option<String>,
    /// `meta.description` — the dispatch's short title, the same string the TUI strip prints.
    pub description: Option<String>,
    /// `meta.model` spawn alias (`opus`/`sonnet`), overridden by the real running id when the
    /// transcript names one.
    pub model: Option<String>,
    pub spawn_depth: u32,
    /// Newest `timestamp` in the child transcript, epoch millis. `None` = the transcript has
    /// none yet (it is NOT rendered as 0 — unknown is not zero).
    pub last_activity_ms: Option<u64>,
    /// s835: OLDEST `timestamp`, epoch ms (when it started); `None` = unknown.
    pub first_activity_ms: Option<u64>,
    /// False when the sidecar exists but `agent-<hash>.jsonl` does not (just dispatched).
    pub has_transcript: bool,
    /// Last thing the agent did, from the transcript tail — see [`last_activity_line`].
    pub last_line: Option<String>,
    /// `meta.stoppedByUser` — true when the operator stopped this agent. `false` is NOT "still
    /// running": the sidecar simply makes no claim, and the UI says so.
    pub stopped_by_user: bool,
    /// B495: `meta.finished` — Claude Code's own record that this agent ended. `false` = no claim.
    pub finished: bool,
    /// s836 point G: `meta.worktreePath`, for the model tooltip; `None` without a worktree.
    pub working_dir: Option<String>,
}

/// One subagent's conversation, parsed with the SAME parser the main pane replays.
#[derive(Debug, Clone, Serialize)]
pub struct SubagentTranscript {
    pub agent_id: String,
    /// Absolute path actually read — pasted into the UI's "where this comes from" tooltip so the
    /// operator can check the claim himself.
    pub path: String,
    pub messages: Vec<crate::TranscriptMessage>,
    pub agent_type: Option<String>,
    pub description: Option<String>,
    pub model: Option<String>,
    /// T1873: the newest top-level `effort` ("Opus 5.5 · med" in the header); `None` before the first call.
    pub effort: Option<String>,
    pub last_activity_ms: Option<u64>,
    /// B63: the task the main session gave this subagent (the transcript's FIRST record), read
    /// whatever `tail` cut. `None` when that record is not a plain-text user turn.
    pub brief: Option<String>,
}

/// B63: the brief is line 1, past a 200-line tail. Read on its own: a user turn with no `isMeta` and
/// no non-human origin, its text as written (a string, or text blocks only).
pub(crate) fn first_record_brief(content: &str) -> Option<String> {
    let line = content.lines().find(|l| !l.trim().is_empty())?;
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    if v.get("type").and_then(|t| t.as_str()) != Some("user") {
        return None;
    }
    if v.get("isMeta").and_then(|b| b.as_bool()) == Some(true) {
        return None;
    }
    if let Some(kind) = v
        .get("origin")
        .and_then(|o| o.get("kind"))
        .and_then(|k| k.as_str())
    {
        if kind != "human" {
            return None;
        }
    }
    let content = v.get("message")?.get("content")?;
    let text = match content {
        serde_json::Value::String(t) => t.clone(),
        serde_json::Value::Array(blocks) => {
            let mut parts = Vec::new();
            for b in blocks {
                if b.get("type").and_then(|t| t.as_str()) != Some("text") {
                    return None;
                }
                parts.push(b.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string());
            }
            parts.join("\n\n")
        }
        _ => return None,
    };
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// Every subagent dispatched by `parent_session_id`, oldest first by last activity. Empty = none
/// dispatched yet (not an error; the `subagents/` dir appears with the first dispatch).
#[tauri::command]
pub async fn list_subagents(parent_session_id: String) -> Result<Vec<SubagentEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = dirs::home_dir().ok_or_else(|| "no home dir".to_string())?;
        // B483: the subagents of the conversation the pane shows now (after `/clear`, the new one's).
        let current = crate::transcript_follow::current(&parent_session_id);
        list_subagents_in_root(&home.join(".claude").join("projects"), &current)
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

/// The IO seam for [`list_subagents`] — tests point it at a fixture tree.
pub fn list_subagents_in_root(
    projects_root: &Path,
    parent_session_id: &str,
) -> Result<Vec<SubagentEntry>, String> {
    crate::path::reject_unsafe_component(parent_session_id, "parent session id")?;
    let Some(dir) = find_subagents_dir(projects_root, parent_session_id) else {
        return Ok(Vec::new());
    };
    let mut out: Vec<SubagentEntry> = read_metas(&dir)
        .into_iter()
        .map(|(stem, _path, meta)| {
            let agent_id = stem.strip_prefix("agent-").unwrap_or(&stem).to_string();
            let jsonl = dir.join(format!("{stem}.jsonl"));
            // R05: one cached parse per transcript change.
            let parsed = parsed_transcript(&jsonl);
            let acc = parsed.as_ref().map(|p| &p.acc);
            SubagentEntry {
                agent_id,
                tool_use_id: meta.tool_use_id.clone(),
                agent_type: meta.agent_type.clone(),
                description: meta.description.clone(),
                model: acc
                    .and_then(|a| a.last_model.clone())
                    .or_else(|| meta.model.clone()),
                spawn_depth: meta.spawn_depth.unwrap_or(0),
                // 0 from the accumulator means "no parseable timestamp", which is unknown, not
                // "1970" — it crosses the IPC boundary as null so the UI can render `?`.
                last_activity_ms: acc.map(|a| a.last_activity_ms).filter(|ms| *ms > 0),
                first_activity_ms: acc.map(|a| a.first_activity_ms).filter(|ms| *ms > 0),
                has_transcript: parsed.is_some(),
                last_line: parsed.as_ref().and_then(|p| p.last_line.clone()),
                stopped_by_user: meta.stopped_by_user.unwrap_or(false),
                finished: meta.finished.unwrap_or(false),
                working_dir: meta.worktree_path.clone(),
            }
        })
        .collect();
    out.sort_by(|a, b| {
        a.last_activity_ms
            .unwrap_or(0)
            .cmp(&b.last_activity_ms.unwrap_or(0))
            .then_with(|| a.agent_id.cmp(&b.agent_id))
    });
    Ok(out)
}

/// One subagent's transcript, by `agent_id` (the `agent-<hash>` stem). `tail` trims to the newest N
/// messages BEFORE serialisation (a running worker's transcript MEASURED 2.8 MB).
#[tauri::command]
pub async fn subagent_transcript(
    parent_session_id: String,
    agent_id: String,
    tail: Option<usize>,
) -> Result<SubagentTranscript, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = dirs::home_dir().ok_or_else(|| "no home dir".to_string())?;
        let root = home.join(".claude").join("projects");
        // B483: the current conversation first (after `/clear`), then the pane's own id, where a
        // subagent opened before the clear lives.
        let current = crate::transcript_follow::current(&parent_session_id);
        if current != parent_session_id {
            if let Ok(t) = subagent_transcript_in_root(&root, &current, &agent_id, tail) {
                return Ok(t);
            }
        }
        subagent_transcript_in_root(&root, &parent_session_id, &agent_id, tail)
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

/// s835: the last `n` lines, or all. A line is at most one message, so the last N lines hold the
/// last N messages; a queue-operation -> user pair split by the cut renders as "no pending text".
fn tail_lines(content: &str, n: Option<usize>) -> Vec<String> {
    let all: Vec<&str> = content.lines().collect();
    let start = match n {
        Some(n) if all.len() > n => all.len() - n,
        _ => 0,
    };
    all[start..].iter().map(|s| s.to_string()).collect()
}

/// Prefix for "no transcript on disk yet" (mirrors `resume::TRANSCRIPT_NOT_FOUND`), so the UI tells
/// it from an empty conversation without matching prose.
pub const SUBAGENT_TRANSCRIPT_NOT_FOUND: &str = "SUBAGENT_TRANSCRIPT_NOT_FOUND:";

/// The IO seam for [`subagent_transcript`] — tests point it at a fixture tree.
pub fn subagent_transcript_in_root(
    projects_root: &Path,
    parent_session_id: &str,
    agent_id: &str,
    tail: Option<usize>,
) -> Result<SubagentTranscript, String> {
    crate::path::reject_unsafe_component(parent_session_id, "parent session id")?;
    // `agent_id` is joined into a path too — the frontend supplies a value that came from
    // `list_subagents`, but it crosses the IPC boundary as an opaque string.
    crate::path::reject_unsafe_component(agent_id, "agent id")?;
    let dir = find_subagents_dir(projects_root, parent_session_id).ok_or_else(|| {
        format!("{SUBAGENT_TRANSCRIPT_NOT_FOUND} session {parent_session_id} has no subagents dir")
    })?;
    let stem = format!("agent-{agent_id}");
    let jsonl = dir.join(format!("{stem}.jsonl"));
    if !jsonl.exists() {
        return Err(format!(
            "{SUBAGENT_TRANSCRIPT_NOT_FOUND} no transcript at {}",
            jsonl.display()
        ));
    }
    let meta = read_metas(&dir)
        .into_iter()
        .find(|(s, _, _)| *s == stem)
        .map(|(_, _, m)| m);
    // s835: ONE read, and with a tail only the last N lines are parsed (the viewer polls every 2 s and
    // a working transcript passes 1 MB in minutes). Same answer, bounded work.
    let content = std::fs::read_to_string(&jsonl).map_err(|e| format!("read {jsonl:?}: {e}"))?;
    let acc = sum_usage_from_jsonl(&content);
    let messages = crate::resume::parse_transcript_lines(tail_lines(&content, tail).into_iter().map(Ok))?;
    let messages = match tail {
        Some(n) if messages.len() > n => messages[messages.len() - n..].to_vec(),
        _ => messages,
    };
    Ok(SubagentTranscript {
        agent_id: agent_id.to_string(),
        path: jsonl.to_string_lossy().to_string(),
        messages,
        agent_type: meta.as_ref().and_then(|m| m.agent_type.clone()),
        description: meta.as_ref().and_then(|m| m.description.clone()),
        model: acc
            .last_model
            .clone()
            .or_else(|| meta.as_ref().and_then(|m| m.model.clone())),
        effort: acc.last_effort.clone(),
        last_activity_ms: Some(acc.last_activity_ms).filter(|ms| *ms > 0),
        brief: first_record_brief(&content),
    })
}

/// T1888: one subagent's transcript path and its working dir (`meta.worktreePath`), with the path
/// checks of [`subagent_transcript_in_root`].
pub(crate) fn subagent_jsonl_in_root(
    projects_root: &Path,
    parent_session_id: &str,
    agent_id: &str,
) -> Result<(PathBuf, Option<String>), String> {
    crate::path::reject_unsafe_component(parent_session_id, "parent session id")?;
    crate::path::reject_unsafe_component(agent_id, "agent id")?;
    let dir = find_subagents_dir(projects_root, parent_session_id).ok_or_else(|| {
        format!("{SUBAGENT_TRANSCRIPT_NOT_FOUND} session {parent_session_id} has no subagents dir")
    })?;
    let stem = format!("agent-{agent_id}");
    let jsonl = dir.join(format!("{stem}.jsonl"));
    if !jsonl.exists() {
        return Err(format!(
            "{SUBAGENT_TRANSCRIPT_NOT_FOUND} no transcript at {}",
            jsonl.display()
        ));
    }
    let worktree = read_metas(&dir)
        .into_iter()
        .find(|(s, _, _)| *s == stem)
        .and_then(|(_, _, m)| m.worktree_path);
    Ok((jsonl, worktree))
}

/// What the agent is doing now, from the transcript tail: the LAST content block wins - assistant
/// text as its first line, a `tool_use` as the tool name. `None` = nothing yet (shown as `?`).
pub fn last_activity_line(content: &str) -> Option<String> {
    let mut found: Option<String> = None;
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        // Only the ASSISTANT side: `user` lines are tool RESULTS fed back.
        if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
            continue;
        }
        let Some(blocks) = v
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_array())
        else {
            continue;
        };
        for b in blocks {
            match b.get("type").and_then(|t| t.as_str()) {
                Some("text") => {
                    let t = b.get("text").and_then(|x| x.as_str()).unwrap_or("").trim();
                    if let Some(first) = t.lines().find(|l| !l.trim().is_empty()) {
                        found = Some(crate::resume::truncate_120(first.trim()));
                    }
                }
                Some("tool_use") => {
                    if let Some(name) = b.get("name").and_then(|x| x.as_str()) {
                        if !name.is_empty() {
                            found = Some(name.to_string());
                        }
                    }
                }
                _ => {}
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// R05: the parse cache must never serve a stale answer - a transcript that grew is re-read.
    #[test]
    fn parsed_transcript_rereads_a_grown_file() {
        let dir = std::env::temp_dir().join(format!("lc-r05-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("agent-x.jsonl");
        let row = |n: u64| {
            format!(
                "{{\"type\":\"assistant\",\"timestamp\":\"2026-09-29T10:00:0{n}Z\",\"message\":{{\"model\":\"claude-opus-5-5\",\"usage\":{{\"input_tokens\":{n},\"output_tokens\":1}}}}}}\n"
            )
        };
        std::fs::write(&path, row(1)).unwrap();
        assert_eq!(parsed_transcript(&path).unwrap().acc.input_tokens, 1);
        // Same file again: served from the cache, same answer.
        assert_eq!(parsed_transcript(&path).unwrap().acc.input_tokens, 1);
        let mut body = row(1);
        body.push_str(&row(2));
        std::fs::write(&path, body).unwrap();
        assert_eq!(
            parsed_transcript(&path).unwrap().acc.input_tokens,
            3,
            "a grown transcript must be re-read"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// R05 probe against the real `~/.claude/projects`:
    /// `R05_SESSION=<parent session id> cargo test --lib r05_probe -- --ignored --nocapture`.
    /// One poll = one `list_subagents` + one `subagent_usage` per agent.
    #[test]
    #[ignore]
    fn r05_probe() {
        let Ok(sid) = std::env::var("R05_SESSION") else {
            return;
        };
        let root = dirs::home_dir().unwrap().join(".claude").join("projects");
        for round in 0..3 {
            let t = std::time::Instant::now();
            let entries = list_subagents_in_root(&root, &sid).unwrap();
            let list_ms = t.elapsed().as_secs_f64() * 1000.0;
            let t = std::time::Instant::now();
            for e in &entries {
                if let Some(id) = &e.tool_use_id {
                    let _ = subagent_usage_in_root(&root, &sid, id);
                }
            }
            let usage_ms = t.elapsed().as_secs_f64() * 1000.0;
            println!(
                "r05 round {round}: {} agents, list {list_ms:.1} ms, usage x{} {usage_ms:.1} ms",
                entries.len(),
                entries.len()
            );
        }
    }

    static SEQ: AtomicU32 = AtomicU32::new(0);

    fn scratch(tag: &str) -> PathBuf {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("lct-subagent-{tag}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    // ── pure usage summing ──

    /// s835: elapsed since the agent STARTED needs the oldest timestamp.
    #[test]
    fn the_accumulator_also_reports_when_the_transcript_started() {
        let c = concat!(
            r#"{"type":"user","timestamp":"2026-08-03T15:04:00.000Z","message":{"role":"user","content":"hi"}}"#,
            "\n",
            r#"{"type":"assistant","timestamp":"2026-08-03T15:08:47.406Z","message":{"model":"claude-opus-5"}}"#,
            "\n",
        );
        let acc = sum_usage_from_jsonl(c);
        assert_eq!(
            acc.first_activity_ms,
            parse_rfc3339_millis("2026-08-03T15:04:00.000Z").unwrap()
        );
        assert_eq!(
            acc.last_activity_ms,
            parse_rfc3339_millis("2026-08-03T15:08:47.406Z").unwrap()
        );
        assert!(acc.first_activity_ms < acc.last_activity_ms);
    }

    #[test]
    fn a_transcript_with_no_parseable_timestamp_reports_zero_which_the_ui_renders_as_unknown() {
        // 0 crosses the IPC boundary as null (`.filter(|ms| *ms > 0)`), never as 1970.
        let acc = sum_usage_from_jsonl(r#"{"type":"assistant","message":{"model":"claude-opus-5"}}"#);
        assert_eq!(acc.first_activity_ms, 0);
        assert_eq!(acc.last_activity_ms, 0);
    }

    #[test]
    fn lines_out_of_order_still_give_the_earliest_start() {
        let c = concat!(
            r#"{"timestamp":"2026-08-03T15:08:00.000Z"}"#,
            "\n",
            r#"{"timestamp":"2026-08-03T15:01:00.000Z"}"#,
            "\n",
        );
        let acc = sum_usage_from_jsonl(c);
        assert_eq!(
            acc.first_activity_ms,
            parse_rfc3339_millis("2026-08-03T15:01:00.000Z").unwrap()
        );
    }

    #[test]
    fn sums_input_output_and_cache_across_assistant_events() {
        // Line shapes copied from a real subagent transcript on this machine.
        let c = concat!(
            r#"{"type":"user","timestamp":"2026-08-03T15:04:00.000Z","message":{"role":"user","content":"hi"}}"#,
            "\n",
            r#"{"type":"assistant","timestamp":"2026-08-03T15:05:00.000Z","message":{"model":"claude-opus-4-8","usage":{"input_tokens":2,"cache_creation_input_tokens":52307,"cache_read_input_tokens":0,"output_tokens":5}}}"#,
            "\n",
            r#"{"type":"assistant","timestamp":"2026-08-03T15:08:47.406Z","message":{"model":"claude-opus-4-8","usage":{"input_tokens":3,"cache_creation_input_tokens":0,"cache_read_input_tokens":100000,"output_tokens":7403}}}"#,
            "\n",
        );
        let acc = sum_usage_from_jsonl(c);
        assert_eq!(acc.input_tokens, 5);
        // s836 point 7 / F4: the LAST block's input side (3 + 100000 + 0), never the sum.
        assert_eq!(acc.last_context_tokens, 3 + 100_000);
        assert_eq!(acc.output_tokens, 7408);
        assert_eq!(acc.cache_creation_tokens, 52307);
        assert_eq!(acc.cache_read_tokens, 100000);
        assert_eq!(acc.last_model.as_deref(), Some("claude-opus-4-8"));
        // 2026-08-03T15:08:47.406Z
        assert_eq!(
            acc.last_activity_ms,
            parse_rfc3339_millis("2026-08-03T15:08:47.406Z").unwrap()
        );
    }

    /// B278 P1: Claude Code writes one record per content block, each repeating the message's
    /// usage under the same `message.id`; summing every record inflated the figures 2-3x.
    #[test]
    fn a_message_id_repeated_over_its_content_block_records_counts_once() {
        let rec = |id: &str, block: &str, out: u64| {
            format!(
                r#"{{"type":"assistant","message":{{"id":"{id}","model":"claude-opus-5","usage":{{"input_tokens":4,"cache_creation_input_tokens":100,"cache_read_input_tokens":2000,"output_tokens":{out}}},"content":[{{"type":"{block}"}}]}}}}"#
            )
        };
        let c = [
            rec("msg_a", "thinking", 30),
            rec("msg_a", "text", 30),
            rec("msg_a", "tool_use", 30),
            r#"{"type":"user","message":{"role":"user","content":"tool result"}}"#.to_string(),
            rec("msg_b", "text", 5),
            // A later record of the same message may carry the final output count: it wins.
            rec("msg_b", "tool_use", 9),
        ]
        .join("\n");
        let acc = sum_usage_from_jsonl(&c);
        assert_eq!(acc.input_tokens, 8);
        assert_eq!(acc.output_tokens, 30 + 9);
        assert_eq!(acc.cache_creation_tokens, 200);
        assert_eq!(acc.cache_read_tokens, 4000);
        assert_eq!(acc.last_context_tokens, 4 + 100 + 2000);
    }

    #[test]
    fn a_truncated_last_line_is_tolerated_not_fatal() {
        let c = concat!(
            r#"{"type":"assistant","message":{"usage":{"output_tokens":10}}}"#,
            "\n",
            r#"{"type":"assistant","message":{"usage":{"output_"#, // live writer cut mid-line
        );
        let acc = sum_usage_from_jsonl(c);
        assert_eq!(acc.output_tokens, 10);
    }

    #[test]
    fn synthetic_model_stamp_is_ignored() {
        let c = concat!(
            r#"{"message":{"model":"claude-sonnet-4-5"}}"#,
            "\n",
            r#"{"message":{"model":"<synthetic>"}}"#,
            "\n",
        );
        assert_eq!(
            sum_usage_from_jsonl(c).last_model.as_deref(),
            Some("claude-sonnet-4-5")
        );
    }

    #[test]
    fn collects_only_agent_and_task_dispatch_ids() {
        let c = concat!(
            r#"{"message":{"content":[{"type":"tool_use","name":"Agent","id":"toolu_child_a"},{"type":"tool_use","name":"Bash","id":"toolu_bash"}]}}"#,
            "\n",
            r#"{"message":{"content":[{"type":"tool_use","name":"Task","id":"toolu_child_b"}]}}"#,
            "\n",
        );
        let ids = collect_spawned_tool_use_ids(c);
        assert_eq!(
            ids,
            vec!["toolu_child_a".to_string(), "toolu_child_b".to_string()]
        );
    }

    // ── end-to-end over a fixture projects tree ──

    /// A `<projects_root>/<project>/<session>/subagents/` tree, resolved via `find_subagents_dir` +
    /// `resolve_in_subagents_dir`.
    fn write_agent(dir: &Path, stem: &str, meta: &str, jsonl: Option<&str>) {
        std::fs::write(dir.join(format!("{stem}.meta.json")), meta).unwrap();
        if let Some(body) = jsonl {
            std::fs::write(dir.join(format!("{stem}.jsonl")), body).unwrap();
        }
    }

    #[test]
    fn resolves_a_dispatched_subagent_by_tool_use_id_and_derives_a_nested_child() {
        let root = scratch("e2e");
        let session = "ca8f2864-6ef8-45c5-9356-e937b2a17504";
        let subagents = root
            .join("C--Repo-projects-alpha")
            .join(session)
            .join("subagents");
        std::fs::create_dir_all(&subagents).unwrap();

        // depth-1 agent, dispatched by toolu_PARENT, which itself dispatches toolu_CHILD.
        write_agent(
            &subagents,
            "agent-aaa111",
            r#"{"agentType":"general-purpose","description":"x","toolUseId":"toolu_PARENT","spawnDepth":1,"model":"opus"}"#,
            Some(concat!(
                r#"{"type":"assistant","timestamp":"2026-08-03T15:05:00.000Z","message":{"model":"claude-opus-4-8","usage":{"input_tokens":10,"cache_read_input_tokens":90,"cache_creation_input_tokens":900,"output_tokens":40}}}"#,
                "\n",
                r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Agent","id":"toolu_CHILD"}]}}"#,
                "\n",
            )),
        );
        // depth-2 child, dispatched by toolu_CHILD — lives FLAT in the same dir.
        write_agent(
            &subagents,
            "agent-bbb222",
            r#"{"agentType":"general-purpose","description":"y","toolUseId":"toolu_CHILD","spawnDepth":2}"#,
            Some(r#"{"type":"assistant","message":{"usage":{"output_tokens":5}}}"#),
        );

        let dir =
            find_subagents_dir(&root, session).expect("subagents dir must be discoverable by session id");
        let u = resolve_in_subagents_dir(&dir, "toolu_PARENT").expect("dispatched subagent must resolve");

        assert_eq!(u.child_session_id.as_deref(), Some("aaa111"));
        assert_eq!(u.output_tokens, 40);
        assert_eq!(u.input_tokens, 10 + 90 + 900);
        // s836 point 7 / F4: the LAST block's input side.
        assert_eq!(u.context_tokens, 10 + 90 + 900);
        assert_eq!(u.cache_read_tokens, 90);
        assert_eq!(u.cache_creation_tokens, 900);
        assert_eq!(u.model.as_deref(), Some("claude-opus-4-8")); // transcript wins over meta "opus"
        assert_eq!(u.agent_type.as_deref(), Some("general-purpose"));
        assert_eq!(u.spawn_depth, 1);
        assert_eq!(u.child_count, 1); // the nested toolu_CHILD agent
    }

    #[test]
    fn unknown_tool_use_id_resolves_to_none() {
        let root = scratch("none");
        let session = "11111111-1111-4111-8111-111111111111";
        let subagents = root.join("proj").join(session).join("subagents");
        std::fs::create_dir_all(&subagents).unwrap();
        write_agent(
            &subagents,
            "agent-ccc333",
            r#"{"agentType":"general-purpose","toolUseId":"toolu_OTHER","spawnDepth":1}"#,
            Some(r#"{"type":"assistant","message":{"usage":{"output_tokens":1}}}"#),
        );
        let dir = find_subagents_dir(&root, session).unwrap();
        assert_eq!(resolve_in_subagents_dir(&dir, "toolu_NOPE"), None);
    }

    #[test]
    fn meta_present_but_transcript_not_written_yet_is_none() {
        // The "just dispatched" case the command contract cares about: Ok(None), not Err, not zeros.
        let root = scratch("pending");
        let session = "22222222-2222-4222-8222-222222222222";
        let subagents = root.join("proj").join(session).join("subagents");
        std::fs::create_dir_all(&subagents).unwrap();
        write_agent(
            &subagents,
            "agent-ddd444",
            r#"{"agentType":"general-purpose","toolUseId":"toolu_PENDING","spawnDepth":1}"#,
            None, // no .jsonl yet
        );
        let dir = find_subagents_dir(&root, session).unwrap();
        assert_eq!(resolve_in_subagents_dir(&dir, "toolu_PENDING"), None);
    }

    #[test]
    fn no_subagents_dir_anywhere_is_none() {
        let root = scratch("empty");
        std::fs::create_dir_all(root.join("proj")).unwrap();
        assert!(find_subagents_dir(&root, "does-not-exist").is_none());
    }

    #[test]
    fn a_leaf_subagent_reports_zero_children() {
        let root = scratch("leaf");
        let session = "33333333-3333-4333-8333-333333333333";
        let subagents = root.join("proj").join(session).join("subagents");
        std::fs::create_dir_all(&subagents).unwrap();
        write_agent(
            &subagents,
            "agent-eee555",
            r#"{"agentType":"general-purpose","toolUseId":"toolu_LEAF","spawnDepth":1}"#,
            Some(
                r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","id":"toolu_b"}],"usage":{"output_tokens":3}}}"#,
            ),
        );
        let dir = find_subagents_dir(&root, session).unwrap();
        let u = resolve_in_subagents_dir(&dir, "toolu_LEAF").unwrap();
        assert_eq!(u.child_count, 0);
        assert_eq!(u.output_tokens, 3);
    }

    // ── T1736: the viewer's list + transcript reads ──

    /// One tree with the four states together: running · finished · failed · not written yet.
    fn viewer_fixture() -> (PathBuf, &'static str) {
        let root = scratch("viewer");
        let session = "33333333-3333-4333-8333-333333333333";
        let subagents = root.join("proj").join(session).join("subagents");
        std::fs::create_dir_all(&subagents).unwrap();

        // RUNNING — last thing it did is a tool call.
        write_agent(
            &subagents,
            "agent-run01",
            r#"{"agentType":"general-purpose","description":"Worker J: subagent viewer","toolUseId":"toolu_RUN","spawnDepth":1,"model":"opus"}"#,
            Some(concat!(
                r#"{"type":"user","timestamp":"2026-09-12T19:00:00.000Z","message":{"role":"user","content":"go"}}"#,
                "\n",
                r#"{"type":"assistant","timestamp":"2026-09-12T19:00:05.000Z","message":{"model":"claude-opus-5","content":[{"type":"text","text":"Reading the card.\nsecond line"}],"usage":{"output_tokens":9}}}"#,
                "\n",
                r#"{"type":"assistant","timestamp":"2026-09-12T19:00:09.000Z","message":{"model":"claude-opus-5","content":[{"type":"tool_use","name":"Bash","id":"toolu_X","input":{"command":"ls"}}]}}"#,
                "\n",
            )),
        );
        // FINISHED — last block is prose.
        write_agent(
            &subagents,
            "agent-fin02",
            r#"{"agentType":"Explore","description":"Map backlog","toolUseId":"toolu_FIN","spawnDepth":1}"#,
            Some(concat!(
                r#"{"type":"assistant","timestamp":"2026-09-12T18:00:00.000Z","message":{"model":"claude-opus-5","content":[{"type":"text","text":"Done: 12 rows."}],"usage":{"output_tokens":4}}}"#,
                "\n",
            )),
        );
        // FAILED — a transcript that stops after a tool call, and a LAST LINE TRUNCATED mid-write
        // (the live-append shape): the parser must not choke.
        write_agent(
            &subagents,
            "agent-err03",
            r#"{"agentType":"general-purpose","description":"Broken worker","toolUseId":"toolu_ERR","spawnDepth":1}"#,
            Some(concat!(
                r#"{"type":"assistant","timestamp":"2026-09-12T17:00:00.000Z","message":{"model":"claude-opus-5","content":[{"type":"tool_use","name":"Edit","id":"toolu_Y"}]}}"#,
                "\n",
                r#"{"type":"assistant","timestamp":"2026-09-12T17:00:01.0"#,
            )),
        );
        // NO TRANSCRIPT YET — sidecar only.
        write_agent(
            &subagents,
            "agent-new04",
            r#"{"agentType":"ui-worker","description":"Just dispatched","toolUseId":"toolu_NEW","spawnDepth":1}"#,
            None,
        );
        (root, session)
    }

    #[test]
    fn list_subagents_covers_running_finished_failed_and_not_written_yet() {
        let (root, session) = viewer_fixture();
        let rows = list_subagents_in_root(&root, session).unwrap();
        assert_eq!(rows.len(), 4);

        let by = |id: &str| rows.iter().find(|r| r.agent_id == id).unwrap().clone();

        // running: newest block is the tool call, so THAT is the activity line.
        let run = by("run01");
        assert_eq!(run.last_line.as_deref(), Some("Bash"));
        assert_eq!(run.description.as_deref(), Some("Worker J: subagent viewer"));
        assert_eq!(run.tool_use_id.as_deref(), Some("toolu_RUN"));
        assert_eq!(run.model.as_deref(), Some("claude-opus-5")); // transcript beats meta "opus"
        assert!(run.has_transcript);
        assert!(run.last_activity_ms.unwrap() > 0);

        // finished: prose, first non-empty line only.
        assert_eq!(by("fin02").last_line.as_deref(), Some("Done: 12 rows."));

        // failed/truncated: the half-written last line is skipped, the good one still reported.
        assert_eq!(by("err03").last_line.as_deref(), Some("Edit"));

        // not written yet: UNKNOWN, and unknown is not zero — both fields are None, not 0/"".
        let new = by("new04");
        assert!(!new.has_transcript);
        assert_eq!(new.last_line, None);
        assert_eq!(new.last_activity_ms, None);

        // oldest-first by last activity; the transcript-less row sorts first (unknown = 0).
        let order: Vec<&str> = rows.iter().map(|r| r.agent_id.as_str()).collect();
        assert_eq!(order, vec!["new04", "err03", "fin02", "run01"]);
    }

    #[test]
    fn b495_a_sidecar_that_says_finished_is_finished_even_without_a_transcript() {
        let (root, session) = viewer_fixture();
        let subagents = root.join("proj").join(session).join("subagents");
        write_agent(
            &subagents,
            "agent-judge05",
            r#"{"agentType":"general-purpose","pluginSteered":true,"description":"quality judge","toolUseId":"toolu_plugin_x","finished":true}"#,
            None,
        );
        let rows = list_subagents_in_root(&root, session).unwrap();
        let judge = rows.iter().find(|r| r.agent_id == "judge05").unwrap();
        assert!(judge.finished);
        assert!(!judge.has_transcript);
        assert!(!rows.iter().find(|r| r.agent_id == "new04").unwrap().finished);
    }

    #[test]
    fn list_subagents_for_a_session_that_dispatched_none_is_empty_not_an_error() {
        let root = scratch("empty");
        std::fs::create_dir_all(root.join("proj")).unwrap();
        let rows = list_subagents_in_root(&root, "44444444-4444-4444-8444-444444444444").unwrap();
        assert!(rows.is_empty());
    }

    #[test]
    fn subagent_transcript_parses_with_the_main_parser_and_reports_its_path() {
        let (root, session) = viewer_fixture();
        let t = subagent_transcript_in_root(&root, session, "run01", None).unwrap();
        assert_eq!(t.agent_id, "run01");
        assert!(t.path.ends_with("agent-run01.jsonl"), "path was {}", t.path);
        // user + 2 assistant turns survive the shared parser.
        assert_eq!(t.messages.len(), 3);
        assert_eq!(t.messages[0].role, "user");
        assert_eq!(t.messages[2].blocks[0].kind, "tool_use");
        assert_eq!(t.messages[2].blocks[0].tool_name.as_deref(), Some("Bash"));
        assert_eq!(t.description.as_deref(), Some("Worker J: subagent viewer"));
        assert_eq!(t.agent_type.as_deref(), Some("general-purpose"));
    }

    /// B63: the brief is line 1, and it survives a tail that cut line 1.
    #[test]
    fn the_brief_is_read_from_line_one_whatever_the_tail() {
        let (root, session) = viewer_fixture();
        let subagents = root.join("proj").join(session).join("subagents");
        let mut body = String::from(
            r#"{"type":"user","timestamp":"2026-09-12T19:00:00.000Z","message":{"role":"user","content":"You run a zero-base review. Write verdicts."}}"#,
        );
        body.push('\n');
        for i in 0..300 {
            body.push_str(&format!(
                r#"{{"type":"assistant","timestamp":"2026-09-12T19:00:05.000Z","message":{{"model":"claude-opus-5","content":[{{"type":"text","text":"step {i}"}}]}}}}"#
            ));
            body.push('\n');
        }
        write_agent(
            &subagents,
            "agent-long3",
            r#"{"agentType":"general-purpose","description":"Long"}"#,
            Some(&body),
        );
        let t = subagent_transcript_in_root(&root, session, "long3", Some(200)).unwrap();
        assert!(t.messages.iter().all(|m| m.role != "user"), "the tail cut line 1");
        assert_eq!(
            t.brief.as_deref(),
            Some("You run a zero-base review. Write verdicts.")
        );
        // the short fixture: line 1 is "go", inside the window too
        let short = subagent_transcript_in_root(&root, session, "run01", Some(200)).unwrap();
        assert_eq!(short.brief.as_deref(), Some("go"));
    }

    #[test]
    fn a_first_record_that_is_no_plain_brief_gives_none() {
        assert_eq!(first_record_brief(""), None);
        assert_eq!(
            first_record_brief(r#"{"type":"assistant","message":{"content":"x"}}"#),
            None
        );
        assert_eq!(
            first_record_brief(r#"{"type":"user","isMeta":true,"message":{"content":"x"}}"#),
            None
        );
        assert_eq!(
            first_record_brief(
                r#"{"type":"user","origin":{"kind":"task-notification"},"message":{"content":"x"}}"#
            ),
            None
        );
        assert_eq!(
            first_record_brief(
                r#"{"type":"user","message":{"content":[{"type":"text","text":"a"},{"type":"image"}]}}"#
            ),
            None
        );
        assert_eq!(
            first_record_brief(r#"{"type":"user","message":{"content":[{"type":"text","text":"a"},{"type":"text","text":"b"}]}}"#)
                .as_deref(),
            Some("a\n\nb")
        );
    }

    /// T1873: the header prints the transcript's newest effort ("Opus 5.5 · med").
    #[test]
    fn subagent_transcript_reports_the_newest_effort_and_none_before_a_call() {
        let (root, session) = viewer_fixture();
        let subagents = root.join("proj").join(session).join("subagents");
        write_agent(
            &subagents,
            "agent-eff05",
            r#"{"agentType":"ui-worker","description":"Effort","toolUseId":"toolu_EFF","spawnDepth":1}"#,
            Some(concat!(
                r#"{"type":"assistant","effort":"high","timestamp":"2026-09-12T19:00:05.000Z","message":{"model":"claude-opus-5-5","content":[{"type":"text","text":"a"}]}}"#,
                "\n",
                r#"{"type":"assistant","effort":"medium","timestamp":"2026-09-12T19:00:06.000Z","message":{"model":"claude-opus-5-5","content":[{"type":"text","text":"b"}]}}"#,
                "\n",
            )),
        );
        let t = subagent_transcript_in_root(&root, session, "eff05", None).unwrap();
        assert_eq!(t.effort.as_deref(), Some("medium"));
        // The run01 fixture carries no effort: unknown stays None, never a default.
        let t = subagent_transcript_in_root(&root, session, "run01", None).unwrap();
        assert_eq!(t.effort, None);
    }

    #[test]
    fn subagent_transcript_tail_keeps_the_newest_messages() {
        let (root, session) = viewer_fixture();
        let t = subagent_transcript_in_root(&root, session, "run01", Some(1)).unwrap();
        assert_eq!(t.messages.len(), 1);
        assert_eq!(t.messages[0].blocks[0].tool_name.as_deref(), Some("Bash"));
    }

    #[test]
    fn subagent_transcript_not_written_yet_is_a_typed_error_not_an_empty_conversation() {
        let (root, session) = viewer_fixture();
        let err = subagent_transcript_in_root(&root, session, "new04", None).unwrap_err();
        assert!(
            err.starts_with(SUBAGENT_TRANSCRIPT_NOT_FOUND),
            "caller must branch on the prefix, got: {err}"
        );
    }

    #[test]
    fn subagent_transcript_rejects_a_traversing_agent_id() {
        let (root, session) = viewer_fixture();
        assert!(subagent_transcript_in_root(&root, session, "../../etc/passwd", None).is_err());
        assert!(subagent_transcript_in_root(&root, "..", "run01", None).is_err());
    }

    // ── s835: the viewer's open cost ──

    /// A tail parse returns EXACTLY what a whole-file parse returns for the same window.
    #[test]
    fn a_tail_parse_returns_the_same_messages_as_the_full_parse() {
        let dir = scratch("tail-equivalence");
        let path = dir.join("big.jsonl");
        let mut body = String::new();
        for i in 0..5_000 {
            body.push_str(&format!(
                r#"{{"type":"assistant","timestamp":"2026-08-03T15:04:00.000Z","message":{{"role":"assistant","content":[{{"type":"text","text":"line {i}"}}]}}}}"#
            ));
            body.push('\n');
        }
        std::fs::write(&path, &body).unwrap();

        let full = crate::resume::parse_transcript_file(&path).unwrap();
        let tailed =
            crate::resume::parse_transcript_lines(tail_lines(&body, Some(200)).into_iter().map(Ok)).unwrap();
        assert_eq!(tailed.len(), 200);
        // TranscriptMessage has no PartialEq — compare the rendered shape, which is what the UI
        // consumes anyway.
        let shape = |ms: &[crate::TranscriptMessage]| format!("{ms:?}");
        assert_eq!(shape(&tailed), shape(&full[full.len() - 200..]));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The cost half. Not a wall-clock threshold (that would be a flaky test on a shared machine):
    /// the claim is the RATIO — parsing 200 lines must be materially cheaper than parsing 5 000.
    #[test]
    fn parsing_the_tail_costs_much_less_than_parsing_the_whole_file() {
        let mut body = String::new();
        for i in 0..5_000 {
            body.push_str(&format!(
                r#"{{"type":"assistant","timestamp":"2026-08-03T15:04:00.000Z","message":{{"role":"assistant","content":[{{"type":"text","text":"a reasonably long assistant line number {i} with some padding so the json is not trivial"}}]}}}}"#
            ));
            body.push('\n');
        }
        let whole = std::time::Instant::now();
        let full =
            crate::resume::parse_transcript_lines(tail_lines(&body, None).into_iter().map(Ok)).unwrap();
        let whole = whole.elapsed();
        let part = std::time::Instant::now();
        let tailed =
            crate::resume::parse_transcript_lines(tail_lines(&body, Some(200)).into_iter().map(Ok)).unwrap();
        let part = part.elapsed();
        assert_eq!(full.len(), 5_000);
        assert_eq!(tailed.len(), 200);
        println!("s835 parse cost: whole={whole:?} tail200={part:?}");
        assert!(
            part * 4 < whole,
            "the tail parse should be far cheaper: whole={whole:?} tail={part:?}"
        );
    }

    #[test]
    fn tail_lines_keeps_everything_when_no_tail_is_asked_for_and_never_over_reads() {
        let body = "a\nb\nc\n";
        assert_eq!(tail_lines(body, None), vec!["a", "b", "c"]);
        assert_eq!(tail_lines(body, Some(2)), vec!["b", "c"]);
        assert_eq!(tail_lines(body, Some(99)), vec!["a", "b", "c"]);
        assert!(tail_lines("", Some(5)).is_empty());
    }

    /// s835: both strip rows come from the child transcript only.
    #[test]
    fn the_last_action_names_the_tool_and_its_primary_target() {
        let c = concat!(
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/repo/src/routes/PtyDebugWindow.tsx"}}]}}"#,
            "\n",
            r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"…"}]}}"#,
            "\n",
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/repo/src/routes/PtyDebugWindow.tsx"}}]}}"#,
            "\n",
        );
        assert_eq!(last_tool_action(c).as_deref(), Some("Edit PtyDebugWindow.tsx"));
    }

    #[test]
    fn a_bash_action_prefers_its_description_and_truncates_a_bare_command() {
        let described = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"cargo test --lib","description":"Run the Rust suite"}}]}}"#;
        assert_eq!(
            last_tool_action(described).as_deref(),
            Some("Bash Run the Rust suite")
        );

        let long = "a".repeat(200);
        let bare = format!(
            r#"{{"type":"assistant","message":{{"content":[{{"type":"tool_use","name":"Bash","input":{{"command":"{long}"}}}}]}}}}"#
        );
        let out = last_tool_action(&bare).unwrap();
        assert!(out.starts_with("Bash "), "{out}");
        assert!(out.ends_with('…'), "truncated: {out}");
        assert!(out.chars().count() < 80, "kept short: {}", out.chars().count());
    }

    #[test]
    fn an_unmapped_tool_is_named_without_an_invented_target() {
        let c = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"WebSearch","input":{"query":"anything"}}]}}"#;
        assert_eq!(last_tool_action(c).as_deref(), Some("WebSearch"));
    }

    #[test]
    fn a_transcript_with_no_tool_call_and_the_user_side_report_nothing() {
        // The `user` side of a subagent transcript is tool RESULTS being fed back — reporting one
        // as "what the agent is doing" is the mouth-stuffing failure `last_activity_line` records.
        let only_prose = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"thinking"}]}}"#;
        assert_eq!(last_tool_action(only_prose), None);
        let user_side = r#"{"type":"user","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/x/y.rs"}}]}}"#;
        assert_eq!(last_tool_action(user_side), None);
        assert_eq!(last_tool_action(""), None);
    }

    #[test]
    fn last_activity_line_ignores_the_user_side() {
        // `user` lines are the harness talking TO the agent: tool results, and system reminders as a
        // `user` line with a TEXT block, which a block-kind filter alone misses - hence the role guard
        // (a `tool_result` fixture stayed green with the guard deleted).
        let c = concat!(
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Working on it"}]}}"#,
            "\n",
            r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"total 64032"}]}}"#,
            "\n",
            r#"{"type":"user","isMeta":true,"message":{"content":[{"type":"text","text":"<system-reminder>do not do that</system-reminder>"}]}}"#,
            "\n",
        );
        assert_eq!(last_activity_line(c).as_deref(), Some("Working on it"));
        assert_eq!(last_activity_line(""), None);
    }
}
