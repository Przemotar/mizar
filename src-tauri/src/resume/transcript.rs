//! A session's transcript: where it is (moved worktrees included), and its records parsed into messages for the pane.
//! B83: split out of `resume.rs`; every item is re-exported from `crate::resume`.

use super::*;

/// B1: the prefix of "this session has no transcript on disk". A missing file used to answer
/// `Ok(vec![])`, the same as an empty conversation, and a resumed pane rendered BLANK with no error.
/// Callers branch on the PREFIX, never on the prose after it (the resolved path, free to change).
pub const TRANSCRIPT_NOT_FOUND: &str = "TRANSCRIPT_NOT_FOUND:";

/// B2: `async` + `spawn_blocking` because a sync Tauri command runs ON THE MAIN THREAD, and parsing
/// a 19 MB transcript there freezes the window.
#[tauri::command]
pub async fn read_resume_transcript(
    working_dir: String,
    uuid: String,
    tail: Option<usize>,
) -> Result<Vec<TranscriptMessage>, String> {
    tauri::async_runtime::spawn_blocking(move || read_resume_transcript_blocking(&working_dir, &uuid, tail))
        .await
        .map_err(|e| format!("spawn_blocking join: {e}"))?
}

/// B462: what a watching pane reads; `messages` is `None` when the file has not grown since `seen_len`.
#[derive(serde::Serialize)]
pub struct WatchRead {
    pub len: u64,
    pub messages: Option<Vec<TranscriptMessage>>,
}

/// B462: a transcript of a session another program runs. Only reads the file, and only parses it when
/// it grew: a watching pane looks every few seconds and a transcript runs to tens of megabytes.
#[tauri::command]
pub async fn read_watch_transcript(
    working_dir: String,
    uuid: String,
    seen_len: u64,
    tail: usize,
) -> Result<WatchRead, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = transcript_path(&working_dir, &uuid)?;
        let len = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
        if len == seen_len {
            return Ok(WatchRead { len, messages: None });
        }
        Ok(WatchRead {
            len,
            messages: Some(tail_n(parse_transcript_file(&path)?, Some(tail))),
        })
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

/// s829: the `<uuid>.jsonl` path for a session, or the typed not-found error (shared with the
/// backfill, which needs the RAW file: context loads ride `attachment` rows the parser drops).
pub(crate) fn transcript_path(working_dir: &str, uuid: &str) -> Result<std::path::PathBuf, String> {
    // `uuid` is joined into the transcript path — reject traversal so a crafted value can't
    // read a `.jsonl` outside the projects dir (the resume list supplies real session ids).
    crate::path::reject_unsafe_component(uuid, "session uuid")?;
    transcript_path_in(&projects_root()?, working_dir, uuid)
}

/// Where Claude Code keeps every project's transcripts.
fn projects_root() -> Result<std::path::PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "no home dir".to_string())?;
    Ok(home.join(".claude").join("projects"))
}

/// The name of the folder Claude Code keeps a working dir's transcripts in, and that dir's real path.
fn project_slug_in(projects_root: &std::path::Path, working_dir: &str) -> (String, String) {
    // B328: the real path, as Claude Code files it (a symlinked working dir has another slug).
    let abs_path = crate::path::claude_cwd_in(projects_root, &resolve_working_dir(working_dir));
    let abs_str = abs_path.to_string_lossy().to_string();
    (sanitize_claude_project_dir(&abs_str), abs_str)
}

/// B872: the folder that holds every transcript of a working dir (it may not exist yet).
pub(crate) fn project_transcripts_dir(working_dir: &str) -> Result<std::path::PathBuf, String> {
    let root = projects_root()?;
    let (slug, _) = project_slug_in(&root, working_dir);
    Ok(root.join(slug))
}

/// The IO seam of [`transcript_path`]: tests point it at a fixture projects root.
pub(crate) fn transcript_path_in(
    projects_root: &std::path::Path,
    working_dir: &str,
    uuid: &str,
) -> Result<std::path::PathBuf, String> {
    let (sanitized, abs_str) = project_slug_in(projects_root, working_dir);
    crate::path::locate_transcript(projects_root, &sanitized, uuid).ok_or_else(|| {
        format!(
            "{TRANSCRIPT_NOT_FOUND} no transcript for {uuid} under {} (working_dir={working_dir:?} → {abs_str:?})",
            projects_root.display()
        )
    })
}

pub(crate) fn read_resume_transcript_blocking(
    working_dir: &str,
    uuid: &str,
    tail: Option<usize>,
) -> Result<Vec<TranscriptMessage>, String> {
    let jsonl_path = transcript_path(working_dir, uuid)?;
    log::info!("read_resume_transcript: path={jsonl_path:?} tail={tail:?}");
    let messages = parse_transcript_file(&jsonl_path)?;
    // T757: a resumed pane renders only the newest RESUME_RENDER_CAP messages, yet all of them
    // crossed IPC (19 MB, 1766 messages: >1 s of JSON + transform). `tail` trims BEFORE serialising;
    // the frontend fetches the full history (tail=None) on demand.
    Ok(tail_n(messages, tail))
}

/// The last `n` items in their order when `tail = Some(n)`, all with `None` (`n >= len` -> all,
/// `n == 0` -> empty). The s398 resume trim, unit-tested: a bug shows the WRONG messages.
pub(super) fn tail_n<T>(mut items: Vec<T>, tail: Option<usize>) -> Vec<T> {
    if let Some(n) = tail {
        if items.len() > n {
            items = items.split_off(items.len() - n);
        }
    }
    items
}

/// Placeholder text for an `image` block with no decodable or carriable source. Shared so the
/// queue-text merge (fix #9) can tell it from user-typed text: an image-only message must not count
/// as "has text", or a queued prompt's text is dropped.
pub(super) const IMAGE_PLACEHOLDER_TEXT: &str = "📎 _[Attached image]_";

/// The biggest inline picture carried to the UI, in base64 characters (~6 MB): one pathological
/// row must not push tens of megabytes through IPC; past it, the placeholder.
pub(super) const MAX_INLINE_IMAGE_B64: usize = 8 * 1024 * 1024;

/// `data:<media type>;base64,<data>` for an `image` block, or None. CC writes
/// `{source:{type:"base64",media_type,data}}`; a missing media type defaults to PNG.
pub(super) fn image_data_url(blk: &serde_json::Value) -> Option<String> {
    let source = blk.get("source")?;
    let data = source.get("data").and_then(|v| v.as_str())?;
    if data.is_empty() || data.len() > MAX_INLINE_IMAGE_B64 {
        return None;
    }
    let media = source
        .get("media_type")
        .and_then(|v| v.as_str())
        .filter(|m| m.starts_with("image/"))
        .unwrap_or("image/png");
    Some(format!("data:{media};base64,{data}"))
}

/// B5: prefix of the placeholder for a content block this build cannot render
/// ([`unsupported_block_placeholder`]).
pub(crate) const UNSUPPORTED_BLOCK_PREFIX: &str = "⚠ unsupported content block";

/// A message whose blocks are ALL of unknown types used to vanish from the replay; CC ships new
/// block types regularly (`server_tool_use`, `redacted_thinking`, `document`…). The placeholder is
/// made ONLY when the message would otherwise be deleted (one per unknown block would add noise rows).
pub(super) fn unsupported_block_placeholder(kinds: &[String]) -> TranscriptBlock {
    let list = kinds.join(", ");
    TranscriptBlock {
        kind: "text".to_string(),
        text: Some(format!(
            "{UNSUPPORTED_BLOCK_PREFIX}: \"{list}\" — this launcher build cannot render it \
             (possible Claude Code protocol change). The message is kept so the conversation \
             stays complete."
        )),
        tool_use_id: None,
        tool_name: None,
        tool_input: None,
        tool_result_content: None,
        is_error: None,
        signature: None,
    }
}

/// A genuine user-written text block, not one of the parser's placeholders (image, unsupported
/// block). The queue-text merge depends on it: s421 dropped a queued prompt over a placeholder.
pub(super) fn is_real_text_block(b: &TranscriptBlock) -> bool {
    if b.kind != "text" {
        return false;
    }
    match b.text.as_deref() {
        None => false,
        Some(t) => t != IMAGE_PLACEHOLDER_TEXT && !t.starts_with(UNSUPPORTED_BLOCK_PREFIX),
    }
}

pub(crate) fn parse_transcript_file(jsonl_path: &std::path::Path) -> Result<Vec<TranscriptMessage>, String> {
    use std::io::{BufRead, BufReader};
    let file = std::fs::File::open(jsonl_path).map_err(|e| e.to_string())?;
    // B710: a rewind the pane noted and Claude Code has not recorded yet
    let uuid = jsonl_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_string();
    if let Some(mark) = super::rewind_mark::read_mark(&uuid) {
        let lines: Vec<std::io::Result<String>> = BufReader::new(file).lines().collect();
        return match super::rewind_mark::rewound_lines(&lines, &mark) {
            Some(drop) => parse_transcript_lines(
                lines
                    .into_iter()
                    .enumerate()
                    .filter(|(i, _)| !drop.contains(i))
                    .map(|(_, l)| l),
            ),
            None => {
                super::rewind_mark::clear_mark(&uuid);
                parse_transcript_lines(lines.into_iter())
            }
        };
    }
    parse_transcript_lines(BufReader::new(file).lines())
}

/// s835: the parser over ANY source of lines, so a caller wanting the last N messages hands over
/// the last N lines (the subagent viewer polls every 2 s). `parse_transcript_file` is this over the
/// whole file.
pub(crate) fn parse_transcript_lines<I>(lines: I) -> Result<Vec<TranscriptMessage>, String>
where
    I: Iterator<Item = std::io::Result<String>>,
{
    // B633: a branch Claude Code's /rewind left behind is not part of the conversation (its own
    // resume follows the parent chain); those lines are dropped before the messages are built.
    let lines: Vec<std::io::Result<String>> = lines.collect();
    let abandoned = super::branches::abandoned_branch_lines(&lines);
    parse_kept_lines(
        lines
            .into_iter()
            .enumerate()
            .filter(|(i, _)| !abandoned.contains(i))
            .map(|(_, l)| l),
    )
}

/// B833: a message sent while a turn ran, and taken into that turn, leaves no user row: only a
/// `queued_command` attachment (MEASURED on 2.1.332, 45 days of transcripts: none of 1 521 such
/// messages has a row of its own, and Claude Code removes it from its queue in the line before).
/// The attachment is that message, so it becomes the row; any other record passes unchanged.
fn absorbed_message_row(v: serde_json::Value) -> serde_json::Value {
    let att = v.get("attachment").filter(|a| {
        v.get("type").and_then(|t| t.as_str()) == Some("attachment")
            && a.get("type").and_then(|t| t.as_str()) == Some("queued_command")
            // a background command's or a subagent's notice is no message of his: what it reports is
            // read from its own records (resume/state.rs), and its row would fold the turn it came in
            && a.get("commandMode").and_then(|m| m.as_str()) != Some("task-notification")
    });
    let Some(prompt) = att.and_then(|a| a.get("prompt")) else {
        return v;
    };
    let of = |k: &str| att.and_then(|a| a.get(k)).cloned().unwrap_or_default();
    let timestamp = v.get("timestamp").cloned().unwrap_or_else(|| of("timestamp"));
    serde_json::json!({
        "type": "user",
        "timestamp": timestamp,
        "isMeta": of("isMeta"),
        "origin": of("origin"),
        "midTurn": true,
        "message": { "role": "user", "content": prompt },
    })
}

fn parse_kept_lines<I>(lines: I) -> Result<Vec<TranscriptMessage>, String>
where
    I: Iterator<Item = std::io::Result<String>>,
{
    let mut messages: Vec<TranscriptMessage> = Vec::new();
    let mut skipped_roles: std::collections::HashMap<String, u32> = std::collections::HashMap::new();
    // T350 fix #9: CC splits a prompt with an attachment over 3 lines (a queue-operation with the
    // text, an attachment record, an image-only user message): the queue text is prepended to the
    // next user message with no text block.
    let mut pending_queue_text: Option<String> = None;
    for (line_no, line_res) in lines.enumerate() {
        // B5: a LIVE transcript can end mid-line or carry invalid UTF-8; the line is skipped and
        // COUNTED.
        let Ok(line) = line_res else {
            *skipped_roles.entry("io_or_utf8_error".to_string()).or_insert(0) += 1;
            continue;
        };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
            *skipped_roles.entry("parse_error".to_string()).or_insert(0) += 1;
            continue;
        };
        let v = absorbed_message_row(v);
        let line_type = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
        // Internal protocol lines - capture the queue text for the merge, ignore the rest.
        if line_type == "queue-operation" {
            let op = v.get("operation").and_then(|v| v.as_str()).unwrap_or("");
            if op == "enqueue" {
                if let Some(content_str) = v.get("content").and_then(|v| v.as_str()) {
                    pending_queue_text = Some(content_str.to_string());
                }
            }
            continue;
        }
        if line_type == "last-prompt" {
            continue;
        }
        // B493: Claude Code's end-of-turn record carries no content; its duration and time ride on
        // the message before it, so the replay draws the turn's done line (`✻ … for 3m 2s · done …`).
        // B493 review: Claude Code also writes one for each SUB-turn while it waits for background
        // agents (`pendingBackgroundAgentCount` > 0; the live path draws no done line for those), so
        // only a real turn's record attaches, and a second record with no message between does not
        // overwrite the first. A float `durationMs` is read too.
        if line_type == "system" && v.get("subtype").and_then(|t| t.as_str()) == Some("turn_duration") {
            let pending = v
                .get("pendingBackgroundAgentCount")
                .and_then(|x| x.as_f64())
                .unwrap_or(0.0);
            let ms = v
                .get("durationMs")
                .and_then(|x| x.as_f64())
                .filter(|x| x.is_finite() && *x >= 0.0)
                .map(|x| x.round() as u64);
            // B585 review (4): a sub-turn's record leaves the wait on the message before it (the
            // live pane draws Claude Code's waiting row there); the first such record wins.
            if pending > 0.0 {
                if let Some(last) = messages.last_mut() {
                    if last.turn_waiting_agents.is_none() && last.turn_duration_ms.is_none() {
                        last.turn_waiting_agents = Some(pending.round() as u64);
                    }
                }
            }
            if let (true, Some(ms), Some(last)) = (pending <= 0.0, ms, messages.last_mut()) {
                if last.turn_duration_ms.is_none() {
                    last.turn_duration_ms = Some(ms);
                    last.turn_ended_at = v.get("timestamp").and_then(|t| t.as_str()).map(|s| s.to_string());
                }
            }
            continue;
        }
        if line_type == "attachment" {
            continue;
        }
        // B208: 2.1.300's request records (a blob copies a message) are not part of the conversation.
        if crate::transcript_records::is_api_request_record(&v) {
            *skipped_roles.entry("skip:api-request".to_string()).or_insert(0) += 1;
            continue;
        }
        // T350 fix #8: the role is a top-level "role" (older), a top-level "type" (stream-json), or
        // message.role (newer, most user prompts).
        let raw_role = v
            .get("role")
            .or_else(|| v.get("type"))
            .or_else(|| v.get("message").and_then(|m| m.get("role")))
            .and_then(|r| r.as_str())
            .unwrap_or("");
        // Normalize aliases: "human" -> "user" (some SDKs use that).
        let role = match raw_role {
            "human" => "user",
            other => other,
        };
        // Skip meta-only lines (system events with no body, summary blocks and the like).
        if role.is_empty() || role == "summary" || role == "result" {
            *skipped_roles.entry(format!("skip:{role}")).or_insert(0) += 1;
            log::debug!("read_resume_transcript line {line_no} skipped: role={role:?}");
            continue;
        }
        let timestamp = v.get("timestamp").and_then(|t| t.as_str()).map(|s| s.to_string());
        let content = v
            .get("message")
            .and_then(|m| m.get("content"))
            .or_else(|| v.get("content"));
        let mut blocks = match content {
            Some(c) if c.is_string() => {
                // Plain string content (rare, older format): single text block.
                vec![TranscriptBlock {
                    kind: "text".to_string(),
                    text: Some(c.as_str().unwrap_or("").to_string()),
                    tool_use_id: None,
                    tool_name: None,
                    tool_input: None,
                    tool_result_content: None,
                    is_error: None,
                    signature: None,
                }]
            }
            Some(c) if c.is_array() => {
                let mut blks: Vec<TranscriptBlock> = Vec::new();
                // B5: the types we could not render, so an all-unknown message says what it was.
                let mut unknown_kinds: Vec<String> = Vec::new();
                for blk in c.as_array().unwrap() {
                    let blk_type = blk.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    match blk_type {
                        "text" => {
                            if let Some(t) = blk.get("text").and_then(|v| v.as_str()) {
                                blks.push(TranscriptBlock {
                                    kind: "text".to_string(),
                                    text: Some(t.to_string()),
                                    tool_use_id: None,
                                    tool_name: None,
                                    tool_input: None,
                                    tool_result_content: None,
                                    is_error: None,
                                    signature: None,
                                });
                            }
                        }
                        "thinking" => {
                            if let Some(t) = blk.get("thinking").and_then(|v| v.as_str()) {
                                blks.push(TranscriptBlock {
                                    kind: "thinking".to_string(),
                                    text: Some(t.to_string()),
                                    tool_use_id: None,
                                    tool_name: None,
                                    tool_input: None,
                                    tool_result_content: None,
                                    is_error: None,
                                    // T1797: the signature marks an Opus 5.5 progress note; the UI reads it.
                                    signature: blk
                                        .get("signature")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string()),
                                });
                            }
                        }
                        "tool_use" => {
                            let id = blk.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let name = blk.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let input = blk.get("input").cloned();
                            blks.push(TranscriptBlock {
                                kind: "tool_use".to_string(),
                                text: None,
                                tool_use_id: if id.is_empty() { None } else { Some(id) },
                                tool_name: if name.is_empty() { None } else { Some(name) },
                                tool_input: input,
                                tool_result_content: None,
                                is_error: None,
                                signature: None,
                            });
                        }
                        "image" => {
                            // T1790: the bytes travel, so a RESUMED session shows the picture (MEASURED:
                            // user image blocks are 9 rows in 26 694, already parsed in memory). The
                            // placeholder stays for no decodable source and a picture past the ceiling.
                            match image_data_url(blk) {
                                Some(url) => blks.push(TranscriptBlock {
                                    kind: "image".to_string(),
                                    text: Some(url),
                                    tool_use_id: None,
                                    tool_name: None,
                                    tool_input: None,
                                    tool_result_content: None,
                                    is_error: None,
                                    signature: None,
                                }),
                                None => blks.push(TranscriptBlock {
                                    kind: "text".to_string(),
                                    text: Some(IMAGE_PLACEHOLDER_TEXT.to_string()),
                                    tool_use_id: None,
                                    tool_name: None,
                                    tool_input: None,
                                    tool_result_content: None,
                                    is_error: None,
                                    signature: None,
                                }),
                            }
                        }
                        "tool_result" => {
                            let id = blk
                                .get("tool_use_id")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let result_content = blk.get("content").map(|v| {
                                if let Some(s) = v.as_str() {
                                    s.to_string()
                                } else if let Some(arr) = v.as_array() {
                                    arr.iter()
                                        .filter_map(|item| {
                                            item.get("text").and_then(|t| t.as_str()).map(|s| s.to_string())
                                        })
                                        .collect::<Vec<String>>()
                                        .join("\n")
                                } else {
                                    v.to_string()
                                }
                            });
                            let is_error = blk.get("is_error").and_then(|v| v.as_bool());
                            let tool_use_id = if id.is_empty() { None } else { Some(id) };
                            blks.push(TranscriptBlock {
                                kind: "tool_result".to_string(),
                                text: None,
                                tool_use_id: tool_use_id.clone(),
                                tool_name: None,
                                tool_input: None,
                                tool_result_content: result_content,
                                is_error,
                                signature: None,
                            });
                            // T1904: an image part of a tool result (an MCP screenshot) travels as its
                            // own block right after it, a data URL like T1790's; the UI folds it back.
                            // A sibling block, so other readers skip it as an unknown kind.
                            if let Some(arr) = blk.get("content").and_then(|v| v.as_array()) {
                                for part in arr {
                                    if part.get("type").and_then(|t| t.as_str()) != Some("image") {
                                        continue;
                                    }
                                    if let Some(url) = image_data_url(part) {
                                        blks.push(TranscriptBlock {
                                            kind: "tool_result_image".to_string(),
                                            text: Some(url),
                                            tool_use_id: tool_use_id.clone(),
                                            tool_name: None,
                                            tool_input: None,
                                            tool_result_content: None,
                                            is_error: None,
                                            signature: None,
                                        });
                                    }
                                }
                            }
                        }
                        other => {
                            // Unknown/absent block type. Record it; only materialize a placeholder
                            // if nothing else in this message renders (see below).
                            let label = if other.is_empty() { "(no type)" } else { other };
                            if !unknown_kinds.iter().any(|k| k == label) {
                                unknown_kinds.push(label.to_string());
                            }
                        }
                    }
                }
                if blks.is_empty() && !unknown_kinds.is_empty() {
                    log::warn!(
                        "parse_transcript_file line {line_no}: message has only unrenderable block \
                         types {unknown_kinds:?} — rendering a drift placeholder instead of dropping it"
                    );
                    blks.push(unsupported_block_placeholder(&unknown_kinds));
                }
                blks
            }
            _ => Vec::new(),
        };
        // T350 fix #9: an image-only user message with a pending queue text gets it prepended. B833: a
        // tool's result is no message of his: the words it used to take come in their own row.
        let tool_result_row = blocks.iter().any(|b| b.kind == "tool_result");
        if role == "user" && !tool_result_row && pending_queue_text.is_some() {
            // s421: the image block is not user text (`is_real_text_block`), else the queued text
            // was dropped.
            let has_real_text = blocks.iter().any(is_real_text_block);
            if !has_real_text {
                blocks.insert(
                    0,
                    TranscriptBlock {
                        kind: "text".to_string(),
                        text: pending_queue_text.take(),
                        tool_use_id: None,
                        tool_name: None,
                        tool_input: None,
                        tool_result_content: None,
                        is_error: None,
                        signature: None,
                    },
                );
            } else {
                // User message HAS text block — queue-op was duplicate, drop it.
                pending_queue_text = None;
            }
        } else if role == "assistant" {
            // Assistant turn started — queue text from before is stale. Drop.
            pending_queue_text = None;
        }
        if blocks.is_empty() {
            *skipped_roles.entry(format!("empty_blocks:{role}")).or_insert(0) += 1;
            log::debug!("read_resume_transcript line {line_no} role={role} skipped: empty blocks");
            continue;
        }
        // s811: the outer-line origin markers, so the replay labels non-human user turns (live
        // parity with s797).
        let is_meta = v.get("isMeta").and_then(|b| b.as_bool());
        let origin_kind = v
            .get("origin")
            .and_then(|o| o.get("kind"))
            .and_then(|k| k.as_str())
            .map(|s| s.to_string());
        // T1710: `message.usage` of assistant lines, so a resumed history shows `+tok`; the same
        // arithmetic as `extract_context_growth_events` (non-cached input + cache creation).
        let usage = if role == "assistant" {
            v.get("message").and_then(|m| m.get("usage"))
        } else {
            None
        };
        let un = |k: &str| usage.and_then(|u| u.get(k)).and_then(|x| x.as_u64());
        let utier = |k: &str| {
            usage
                .and_then(|u| u.get("cache_creation"))
                .and_then(|c| c.get(k))
                .and_then(|x| x.as_u64())
        };
        let usage_fresh_tokens = usage.and_then(|u| {
            let n = |k: &str| u.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
            match n("input_tokens") + n("cache_creation_input_tokens") {
                0 => None,
                fresh => Some(fresh),
            }
        });
        // T1745: the full breakdown + the API-call id that deduplicates the block records.
        let usage_cache_creation = un("cache_creation_input_tokens");
        let usage_cache_creation_5m = utier("ephemeral_5m_input_tokens");
        let usage_cache_creation_1h = utier("ephemeral_1h_input_tokens");
        let usage_cache_read = un("cache_read_input_tokens");
        let usage_input = un("input_tokens");
        let usage_output = un("output_tokens");
        let api_call_id = if role == "assistant" {
            v.get("message")
                .and_then(|m| m.get("id"))
                .and_then(|x| x.as_str())
                .map(|x| x.to_string())
        } else {
            None
        };
        let thinking_duration_ms = if role == "assistant" {
            v.get("thinkingDurationMs").and_then(|x| x.as_u64())
        } else {
            None
        };
        messages.push(TranscriptMessage {
            role: role.to_string(),
            blocks,
            timestamp,
            is_meta,
            origin_kind,
            usage_fresh_tokens,
            usage_cache_creation,
            usage_cache_creation_5m,
            usage_cache_creation_1h,
            usage_cache_read,
            usage_input,
            usage_output,
            api_call_id,
            thinking_duration_ms,
            subtype: if role == "system" {
                v.get("subtype").and_then(|t| t.as_str()).map(|s| s.to_string())
            } else {
                None
            },
            turn_duration_ms: None,
            turn_ended_at: None,
            turn_waiting_agents: None,
            mid_turn: v.get("midTurn").and_then(|b| b.as_bool()),
            // B493: only the answers map (slim), only on a line that carries one; its notes with it.
            tool_answers: if role == "user" {
                v.get("toolUseResult")
                    .and_then(|r| r.get("answers"))
                    .filter(|a| a.is_object())
                    .cloned()
            } else {
                None
            },
            tool_annotations: if role == "user" {
                v.get("toolUseResult")
                    .and_then(|r| r.get("annotations"))
                    .filter(|a| a.is_object())
                    .cloned()
            } else {
                None
            },
        });
    }
    log::info!(
        "read_resume_transcript: returned {} messages, skipped: {:?}",
        messages.len(),
        skipped_roles
    );
    Ok(messages)
}

// ── resume-session listing (list_resumable_sessions + helpers) ──

#[cfg(test)]
mod not_found_contract_tests {
    //! B1: "no transcript on disk" is an ERROR the UI can branch on, never an empty conversation.
    use super::{read_resume_transcript_blocking, TRANSCRIPT_NOT_FOUND};

    #[test]
    fn a_missing_transcript_is_a_typed_error_not_an_empty_list() {
        let err = read_resume_transcript_blocking(
            "projects/definitely-not-a-real-agent-s813",
            "00000000-0000-4000-8000-000000000000",
            None,
        )
        .expect_err("a missing transcript must not look like an empty conversation");
        assert!(err.starts_with(TRANSCRIPT_NOT_FOUND), "got: {err}");
    }

    #[test]
    fn the_error_carries_the_resolved_path_for_diagnosis() {
        // The whole point of the blank-pane bug was that nothing said WHICH path was consulted —
        // the wrong-dir case (lost working_dir_override) is invisible without it.
        let err = read_resume_transcript_blocking(
            "projects/definitely-not-a-real-agent-s813",
            "00000000-0000-4000-8000-000000000000",
            None,
        )
        .unwrap_err();
        assert!(err.contains("00000000-0000-4000-8000-000000000000"), "got: {err}");
        assert!(err.contains("definitely-not-a-real-agent-s813"), "got: {err}");
    }

    #[test]
    fn path_traversal_is_still_rejected_before_any_io() {
        let err = read_resume_transcript_blocking("projects/x", "../../../etc/passwd", None).unwrap_err();
        assert!(
            !err.starts_with(TRANSCRIPT_NOT_FOUND),
            "traversal must not read as not-found: {err}"
        );
    }
}

#[cfg(test)]
mod moved_transcript_tests {
    //! T1907: EnterWorktree moved `<uuid>.jsonl` from the project's dir to the worktree's.
    use super::{list_resumable_sessions_in, transcript_path_in};
    use crate::path::sanitize_claude_project_dir;

    const UUID: &str = "705f6791-9ba7-4679-8c1a-45b89689f00a";

    /// A repo with a project dir and a worktree at the repo root, plus a projects root holding the
    /// session's transcript under the WORKTREE's slug (first cwd = the project, later = worktree).
    fn fixture() -> (
        std::path::PathBuf,
        std::path::PathBuf,
        std::path::PathBuf,
        std::path::PathBuf,
    ) {
        let base = std::env::temp_dir().join(format!("t1907-resume-{}", uuid::Uuid::new_v4()));
        let repo = base.join("repo");
        let project = repo.join("agents").join("a");
        let wt = repo.join(".claude").join("worktrees").join("wt1");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&wt).unwrap();
        let projects = base.join("projects");
        let wt_dir = projects.join(sanitize_claude_project_dir(&wt.to_string_lossy()));
        std::fs::create_dir_all(&wt_dir).unwrap();
        std::fs::create_dir_all(projects.join(sanitize_claude_project_dir(&project.to_string_lossy())))
            .unwrap();
        let row = |cwd: &std::path::Path, text: &str| {
            serde_json::json!({"type": "user", "cwd": cwd.to_string_lossy(), "timestamp": "2026-09-27T16:00:00Z",
                "message": {"role": "user", "content": text}})
            .to_string()
        };
        let body = format!("{}\n{}\n", row(&project, "hello"), row(&wt, "in the worktree"));
        std::fs::write(wt_dir.join(format!("{UUID}.jsonl")), body).unwrap();
        (base, projects, project, wt)
    }

    #[test]
    fn the_transcript_of_a_session_that_entered_a_worktree_is_found_from_its_project() {
        let (base, projects, project, _) = fixture();
        let p = transcript_path_in(&projects, &project.to_string_lossy(), UUID).expect("found by uuid");
        assert!(p.is_file(), "{p:?}");
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn a_session_that_entered_a_worktree_stays_in_its_projects_resume_list() {
        let (base, projects, project, wt) = fixture();
        let abs = project.to_string_lossy().to_string();
        let list =
            list_resumable_sessions_in(&projects, &abs, &abs, &sanitize_claude_project_dir(&abs)).unwrap();
        let s = list
            .iter()
            .find(|s| s.uuid == UUID)
            .expect("moved session listed for its original project");
        assert_eq!(
            s.cwd.as_deref(),
            Some(wt.to_string_lossy().as_ref()),
            "resumes where CC files it now"
        );
        // Worktree removed → unresumable → not listed.
        std::fs::remove_dir_all(&wt).unwrap();
        let list =
            list_resumable_sessions_in(&projects, &abs, &abs, &sanitize_claude_project_dir(&abs)).unwrap();
        assert!(list.iter().all(|s| s.uuid != UUID));
        std::fs::remove_dir_all(&base).ok();
    }

    /// B458: a project that IS its repo root; `sub` is a transcript filed under a subfolder of the
    /// worktree, which is some other project's.
    fn repo_root_fixture() -> (
        std::path::PathBuf,
        std::path::PathBuf,
        std::path::PathBuf,
        std::path::PathBuf,
    ) {
        let base = std::env::temp_dir().join(format!("b458-{}", uuid::Uuid::new_v4()));
        let projects = base.join("projects");
        let repo = base.join("repo");
        let wt = repo.join(".claude").join("worktrees").join("phone_1");
        let sub = wt.join("packages").join("alpha");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(
            wt.join(".git"),
            "gitdir: elsewhere
",
        )
        .unwrap();
        for (cwd, id) in [(&wt, UUID), (&sub, "b458-sub")] {
            let dir = projects.join(sanitize_claude_project_dir(&cwd.to_string_lossy()));
            std::fs::create_dir_all(&dir).unwrap();
            let line = serde_json::json!({"type": "user", "cwd": cwd.to_string_lossy(), "message": {"role": "user", "content": "hi"}});
            // Claude Code's first records carry no cwd: the scan must not stop at them.
            std::fs::write(
                dir.join(format!("{id}.jsonl")),
                format!(
                    "{{\"type\":\"session-owner\"}}
{line}
"
                ),
            )
            .unwrap();
        }
        (base, projects, repo, wt)
    }

    #[test]
    fn a_session_started_in_a_worktree_of_a_repo_root_project_is_in_its_resume_list() {
        let (base, projects, repo, wt) = repo_root_fixture();
        let abs = repo.to_string_lossy().to_string();
        let list =
            list_resumable_sessions_in(&projects, &abs, &abs, &sanitize_claude_project_dir(&abs)).unwrap();
        let s = list
            .iter()
            .find(|s| s.uuid == UUID)
            .expect("the worktree's session is listed");
        assert_eq!(s.cwd.as_deref(), Some(wt.to_string_lossy().as_ref()));
        assert!(
            list.iter().all(|s| s.uuid != "b458-sub"),
            "a subfolder of the worktree is not this project's"
        );
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn a_project_below_the_repo_root_does_not_take_a_session_started_in_a_worktree() {
        let (base, projects, repo, _) = repo_root_fixture();
        let project = repo.join("packages").join("beta");
        std::fs::create_dir_all(&project).unwrap();
        let abs = project.to_string_lossy().to_string();
        let list =
            list_resumable_sessions_in(&projects, &abs, &abs, &sanitize_claude_project_dir(&abs)).unwrap();
        assert!(
            list.iter().all(|s| s.uuid != UUID),
            "{:?}",
            list.iter().map(|s| &s.uuid).collect::<Vec<_>>()
        );
        std::fs::remove_dir_all(&base).ok();
    }
}

#[cfg(test)]
mod transcript_tests {
    //! `parse_transcript_file`, the resume-rendering core, asserted on temp JSONL fixtures: content
    //! forms, role resolution, the queue-text merge, skips.
    use super::parse_transcript_file;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SEQ: AtomicU32 = AtomicU32::new(0);

    fn parse(lines: &[&str]) -> Vec<super::TranscriptMessage> {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("lct-transcript-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.jsonl");
        std::fs::write(&path, lines.join("\n")).unwrap();
        let out = parse_transcript_file(&path).expect("parse ok");
        let _ = std::fs::remove_dir_all(&dir);
        out
    }

    #[test]
    fn string_content_becomes_one_text_block() {
        let msgs = parse(&[r#"{"role":"user","content":"hello there"}"#]);
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].role, "user");
        assert_eq!(msgs[0].blocks.len(), 1);
        assert_eq!(msgs[0].blocks[0].kind, "text");
        assert_eq!(msgs[0].blocks[0].text.as_deref(), Some("hello there"));
    }

    #[test]
    fn array_content_text_thinking_tool_use_in_order() {
        let msgs = parse(&[
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"hi"},{"type":"thinking","thinking":"hmm"},{"type":"tool_use","id":"tu1","name":"Bash","input":{"command":"ls"}}]}}"#,
        ]);
        assert_eq!(msgs.len(), 1);
        let b = &msgs[0].blocks;
        assert_eq!(b.len(), 3);
        assert_eq!((b[0].kind.as_str(), b[0].text.as_deref()), ("text", Some("hi")));
        assert_eq!(
            (b[1].kind.as_str(), b[1].text.as_deref()),
            ("thinking", Some("hmm"))
        );
        assert_eq!(b[2].kind, "tool_use");
        assert_eq!(b[2].tool_use_id.as_deref(), Some("tu1"));
        assert_eq!(b[2].tool_name.as_deref(), Some("Bash"));
        assert!(b[2].tool_input.is_some());
        assert_eq!(b[1].signature, None);
    }

    /// T1797: the thinking signature reaches the UI, which reads the progress-note marker in it.
    #[test]
    fn thinking_signature_is_carried() {
        let msgs = parse(&[
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":"note","signature":"CAQS"}]}}"#,
        ]);
        assert_eq!(msgs[0].blocks[0].signature.as_deref(), Some("CAQS"));
    }

    #[test]
    fn tool_result_string_content_and_is_error() {
        let msgs = parse(&[
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu1","content":"the output","is_error":true}]}}"#,
        ]);
        let blk = &msgs[0].blocks[0];
        assert_eq!(blk.kind, "tool_result");
        assert_eq!(blk.tool_use_id.as_deref(), Some("tu1"));
        assert_eq!(blk.tool_result_content.as_deref(), Some("the output"));
        assert_eq!(blk.is_error, Some(true));
    }

    #[test]
    fn tool_result_array_content_is_joined_by_newline() {
        let msgs = parse(&[
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":[{"type":"text","text":"l1"},{"type":"text","text":"l2"}]}]}}"#,
        ]);
        assert_eq!(msgs[0].blocks[0].tool_result_content.as_deref(), Some("l1\nl2"));
    }

    #[test]
    fn an_mcp_tool_result_image_survives_the_resume() {
        // T1904: an MCP screenshot tool's result, a text part and an image part.
        let msgs = parse(&[
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tu9","name":"mcp__browser__screenshot","input":{}}]}}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu9","content":[{"type":"text","text":"Screenshot taken"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0K"}}]}]}}"#,
        ]);
        let blocks = &msgs[1].blocks;
        assert_eq!(blocks[0].kind, "tool_result");
        assert_eq!(blocks[0].tool_result_content.as_deref(), Some("Screenshot taken"));
        let img = blocks
            .iter()
            .find(|b| b.kind == "tool_result_image")
            .expect("image part carried");
        assert_eq!(img.tool_use_id.as_deref(), Some("tu9"));
        assert_eq!(img.text.as_deref(), Some("data:image/png;base64,iVBORw0K"));
    }

    #[test]
    fn image_block_carries_its_bytes_to_the_ui() {
        // T1790: the bytes travel (this once asserted the placeholder).
        let msgs = parse(&[
            r#"{"type":"user","message":{"role":"user","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"AAAA"}}]}}"#,
        ]);
        assert_eq!(msgs[0].blocks[0].kind, "image");
        assert_eq!(
            msgs[0].blocks[0].text.as_deref(),
            Some("data:image/png;base64,AAAA")
        );
    }

    #[test]
    fn the_image_marker_and_its_bytes_are_one_message() {
        // The shape Claude Code writes for a pasted screenshot with a caption: its own
        // `[Image #N]` marker as text, then the bytes. One row in, one message out.
        let msgs = parse(&[
            r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Image #1]look at this"},{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":"QUJD"}}]}}"#,
        ]);
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].blocks.len(), 2);
        assert_eq!(msgs[0].blocks[0].kind, "text");
        assert_eq!(msgs[0].blocks[1].kind, "image");
        assert_eq!(
            msgs[0].blocks[1].text.as_deref(),
            Some("data:image/jpeg;base64,QUJD")
        );
    }

    #[test]
    fn an_image_the_reader_cannot_show_still_says_so() {
        // The two honest placeholder cases: nothing decodable, and past the ceiling. A picture
        // that cannot be drawn must not become silence.
        let no_data = parse(&[
            r#"{"type":"user","message":{"role":"user","content":[{"type":"image","source":{"type":"url","url":"https://x/y.png"}}]}}"#,
        ]);
        assert_eq!(no_data[0].blocks[0].kind, "text");
        assert!(no_data[0].blocks[0]
            .text
            .as_deref()
            .unwrap()
            .contains("Attached image"));

        let huge = format!(
            r#"{{"type":"user","message":{{"role":"user","content":[{{"type":"image","source":{{"data":"{}"}}}}]}}}}"#,
            "A".repeat(super::MAX_INLINE_IMAGE_B64 + 1)
        );
        let over = parse(&[huge.as_str()]);
        assert_eq!(over[0].blocks[0].kind, "text");
        assert!(over[0].blocks[0]
            .text
            .as_deref()
            .unwrap()
            .contains("Attached image"));
    }

    #[test]
    fn role_human_alias_and_top_level_role() {
        let msgs = parse(&[r#"{"role":"human","content":"yo"}"#]);
        assert_eq!(msgs[0].role, "user");
    }

    #[test]
    fn nested_message_role_and_content_newer_format() {
        let msgs = parse(&[
            r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"nested"}]}}"#,
        ]);
        assert_eq!(msgs[0].role, "user");
        assert_eq!(msgs[0].blocks[0].text.as_deref(), Some("nested"));
    }

    #[test]
    fn meta_roles_blank_lines_and_parse_errors_are_skipped() {
        let msgs = parse(&[
            r#"{"role":"summary","content":"x"}"#,
            r#"{"role":"result","content":"y"}"#,
            "",
            "   ",
            "not json at all",
            r#"{"content":"no role"}"#,
            r#"{"role":"user","content":"kept"}"#,
        ]);
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].blocks[0].text.as_deref(), Some("kept"));
    }

    // --- B5: schema drift must never DELETE a message; an all-unknown message is kept with a
    // placeholder naming the type ---

    #[test]
    fn a_message_of_only_unknown_block_types_is_kept_with_a_placeholder() {
        let msgs = parse(&[r#"{"role":"user","content":[{"type":"unknown_kind","x":1}]}"#]);
        assert_eq!(
            msgs.len(),
            1,
            "the message must survive, not vanish from the replay"
        );
        assert_eq!(msgs[0].blocks.len(), 1);
        let t = msgs[0].blocks[0].text.as_deref().unwrap();
        assert!(t.starts_with(super::UNSUPPORTED_BLOCK_PREFIX), "got: {t}");
        assert!(
            t.contains("unknown_kind"),
            "the placeholder must NAME the drifted type: {t}"
        );
    }

    #[test]
    fn future_cc_block_types_survive_by_name() {
        // The concrete drift risk: CC block types that exist today and this build does not render.
        for kind in [
            "server_tool_use",
            "web_search_tool_result",
            "redacted_thinking",
            "document",
        ] {
            let line = format!(r#"{{"role":"assistant","content":[{{"type":"{kind}"}}]}}"#);
            let msgs = parse(&[line.as_str()]);
            assert_eq!(msgs.len(), 1, "{kind} message was dropped");
            assert!(msgs[0].blocks[0].text.as_deref().unwrap().contains(kind));
        }
    }

    #[test]
    fn a_renderable_block_suppresses_the_placeholder_entirely() {
        // Narrowness guarantee: the placeholder is a LAST RESORT, not a per-unknown-block row —
        // a message that renders anything at all is byte-identical to before this change.
        let msgs = parse(&[
            r#"{"role":"assistant","content":[{"type":"text","text":"real"},{"type":"server_tool_use"}]}"#,
        ]);
        assert_eq!(msgs[0].blocks.len(), 1);
        assert_eq!(msgs[0].blocks[0].text.as_deref(), Some("real"));
    }

    #[test]
    fn several_unknown_types_are_listed_once_each() {
        let msgs =
            parse(&[r#"{"role":"user","content":[{"type":"alpha"},{"type":"beta"},{"type":"alpha"}]}"#]);
        let t = msgs[0].blocks[0].text.as_deref().unwrap();
        assert!(t.contains("alpha") && t.contains("beta"));
        assert_eq!(
            t.matches("alpha").count(),
            1,
            "duplicate types must be deduped: {t}"
        );
    }

    #[test]
    fn an_unsupported_placeholder_does_not_swallow_a_queued_prompt() {
        // As s421: the placeholder is kind:"text" but must count as machinery, or the queued
        // prompt is dropped.
        let msgs = parse(&[
            r#"{"type":"queue-operation","operation":"enqueue","content":"my real prompt"}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"server_tool_use"}]}}"#,
        ]);
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].blocks[0].text.as_deref(), Some("my real prompt"));
        assert!(msgs[0].blocks[1]
            .text
            .as_deref()
            .unwrap()
            .starts_with(super::UNSUPPORTED_BLOCK_PREFIX));
    }

    #[test]
    fn a_message_with_no_content_at_all_is_still_skipped() {
        // The placeholder is for DRIFT (blocks we saw but can't render), not for genuinely
        // contentless protocol lines — those must stay skipped or every meta line becomes a row.
        assert!(parse(&[r#"{"role":"user"}"#]).is_empty());
        assert!(parse(&[r#"{"role":"user","content":[]}"#]).is_empty());
    }

    // --- B5: a LIVE transcript's tail is routinely half-written ---

    #[test]
    fn a_file_whose_last_line_is_a_partial_write_keeps_every_complete_line() {
        // The exact shape of a transcript read while claude is writing it: no trailing newline,
        // last line cut mid-object.
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("lct-partial-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.jsonl");
        std::fs::write(
            &path,
            "{\"role\":\"user\",\"content\":\"one\"}\n\
             {\"role\":\"assistant\",\"content\":\"two\"}\n\
             {\"role\":\"user\",\"cont",
        )
        .unwrap();
        let msgs = parse_transcript_file(&path).expect("a partial tail must not fail the parse");
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            msgs.iter()
                .filter_map(|m| m.blocks[0].text.as_deref())
                .collect::<Vec<_>>(),
            vec!["one", "two"]
        );
    }

    #[test]
    fn an_invalid_utf8_line_is_skipped_and_the_rest_of_the_file_survives() {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("lct-utf8-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.jsonl");
        let mut bytes: Vec<u8> = Vec::new();
        bytes.extend_from_slice(br#"{"role":"user","content":"before"}"#);
        bytes.push(b'\n');
        bytes.extend_from_slice(&[0xff, 0xfe, 0x00, 0x9f]); // not valid UTF-8
        bytes.push(b'\n');
        bytes.extend_from_slice(br#"{"role":"user","content":"after"}"#);
        std::fs::write(&path, &bytes).unwrap();
        let msgs = parse_transcript_file(&path).expect("invalid UTF-8 must not fail the parse");
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            msgs.iter()
                .filter_map(|m| m.blocks[0].text.as_deref())
                .collect::<Vec<_>>(),
            vec!["before", "after"]
        );
    }

    #[test]
    fn b493_turn_duration_rides_on_the_message_before_it() {
        let msgs = parse(&[
            r#"{"type":"user","timestamp":"2026-01-01T10:00:00.000Z","message":{"role":"user","content":"hi"}}"#,
            r#"{"type":"assistant","timestamp":"2026-01-01T10:00:05.000Z","message":{"role":"assistant","content":[{"type":"text","text":"hello"}]}}"#,
            r#"{"type":"system","subtype":"stop_hook_summary","timestamp":"2026-01-01T10:00:06.000Z"}"#,
            r#"{"type":"system","subtype":"turn_duration","durationMs":182000,"timestamp":"2026-01-01T10:03:02.000Z"}"#,
        ]);
        assert_eq!(msgs.len(), 2, "the record is not a message of its own");
        assert_eq!(msgs[1].turn_duration_ms, Some(182000));
        assert_eq!(msgs[1].turn_ended_at.as_deref(), Some("2026-01-01T10:03:02.000Z"));
        assert_eq!(msgs[0].turn_duration_ms, None);
    }

    #[test]
    fn b493_a_sub_turn_record_while_background_agents_run_does_not_attach() {
        let msgs = parse(&[
            r#"{"type":"user","timestamp":"2026-01-01T10:00:00.000Z","message":{"role":"user","content":"go"}}"#,
            r#"{"type":"assistant","timestamp":"2026-01-01T10:00:05.000Z","message":{"role":"assistant","content":[{"type":"text","text":"waiting on alpha"}]}}"#,
            r#"{"type":"system","subtype":"turn_duration","durationMs":5000,"pendingBackgroundAgentCount":2,"timestamp":"2026-01-01T10:00:05.500Z"}"#,
            r#"{"type":"system","subtype":"turn_duration","durationMs":61000.4,"pendingBackgroundAgentCount":0,"timestamp":"2026-01-01T10:01:01.000Z"}"#,
            r#"{"type":"system","subtype":"turn_duration","durationMs":99000,"timestamp":"2026-01-01T10:02:00.000Z"}"#,
        ]);
        assert_eq!(msgs.len(), 2);
        assert_eq!(
            msgs[1].turn_duration_ms,
            Some(61000),
            "the real turn's (float) record, not the sub-turn's"
        );
        assert_eq!(msgs[1].turn_ended_at.as_deref(), Some("2026-01-01T10:01:01.000Z"));
        // B585 review (4): the sub-turn's wait rides on the message too
        assert_eq!(msgs[1].turn_waiting_agents, Some(2));
    }

    #[test]
    fn b493_a_record_without_a_timestamp_still_attaches_its_duration() {
        let msgs = parse(&[
            r#"{"type":"assistant","timestamp":"2026-01-01T10:00:05.000Z","message":{"role":"assistant","content":[{"type":"text","text":"done"}]}}"#,
            r#"{"type":"system","subtype":"turn_duration","durationMs":5000}"#,
        ]);
        assert_eq!(msgs[0].turn_duration_ms, Some(5000));
        assert_eq!(msgs[0].turn_ended_at, None);
    }

    #[test]
    fn b493_a_turn_duration_with_nothing_before_it_is_dropped() {
        let msgs = parse(&[
            r#"{"type":"system","subtype":"turn_duration","durationMs":5,"timestamp":"2026-01-01T10:00:00Z"}"#,
        ]);
        assert!(msgs.is_empty());
    }

    #[test]
    fn b493_system_subtype_and_question_answers_are_forwarded() {
        let msgs = parse(&[
            r#"{"type":"system","subtype":"away_summary","content":"alpha did beta","timestamp":"2026-01-01T10:00:00Z"}"#,
            r#"{"type":"user","timestamp":"2026-01-01T10:00:01Z","toolUseResult":{"questions":[],"answers":{"Pick one?":"gamma"},"annotations":{"Pick one?":"beta later"}},"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"ok"}]}}"#,
            r#"{"type":"user","timestamp":"2026-01-01T10:00:02Z","toolUseResult":"Error: x","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_2","content":"x"}]}}"#,
        ]);
        assert_eq!(msgs[0].subtype.as_deref(), Some("away_summary"));
        assert_eq!(
            msgs[1].tool_answers,
            Some(serde_json::json!({"Pick one?":"gamma"}))
        );
        assert_eq!(
            msgs[2].tool_answers, None,
            "a string toolUseResult has no answers"
        );
        assert_eq!(
            msgs[1].tool_annotations,
            Some(serde_json::json!({"Pick one?":"beta later"}))
        );
        assert_eq!(msgs[2].tool_annotations, None);
        assert_eq!(msgs[1].subtype, None);
    }

    #[test]
    fn timestamp_is_captured() {
        let msgs = parse(&[r#"{"role":"user","content":"hi","timestamp":"2026-06-13T20:00:00Z"}"#]);
        assert_eq!(msgs[0].timestamp.as_deref(), Some("2026-06-13T20:00:00Z"));
    }

    #[test]
    fn queue_text_is_never_put_on_a_tool_result() {
        // fix #9 is for an image-only message of his; B833: a tool's result is not one.
        let msgs = parse(&[
            r#"{"type":"queue-operation","operation":"enqueue","content":"restored prompt"}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":"r"}]}}"#,
        ]);
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].blocks.len(), 1);
        assert_eq!(msgs[0].blocks[0].kind, "tool_result");
    }

    /// B833: the 2.1.332 shape of a message sent while a tool ran (enqueue, remove, attachment; no
    /// user row), then the reply. `attachment` is the record's own body.
    fn absorbed(attachment: serde_json::Value) -> Vec<crate::TranscriptMessage> {
        let att = serde_json::json!({"type": "attachment", "uuid": "m1", "parentUuid": "r1",
            "timestamp": "2026-12-10T10:00:05Z", "attachment": attachment})
        .to_string();
        parse(&[
            r#"{"type":"user","message":{"role":"user","content":"run the tests"}}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t","name":"Bash","input":{}}]}}"#,
            r#"{"type":"queue-operation","operation":"enqueue","content":"and the docs too"}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":"ok"}]}}"#,
            r#"{"type":"queue-operation","operation":"remove","content":"and the docs too","reason":"absorbed_mid_turn"}"#,
            &att,
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Both done."}]}}"#,
        ])
    }

    #[test]
    fn b833_a_message_taken_into_a_running_turn_is_in_the_history_once() {
        let msgs = absorbed(
            serde_json::json!({"type": "queued_command", "prompt": "and the docs too",
            "commandMode": "prompt", "origin": {"kind": "human"}, "humanTurn": true}),
        );
        let roles: Vec<&str> = msgs.iter().map(|m| m.role.as_str()).collect();
        assert_eq!(roles, ["user", "assistant", "user", "user", "assistant"]);
        assert_eq!(msgs[2].blocks[0].kind, "tool_result");
        let m = &msgs[3];
        assert_eq!(m.blocks.len(), 1);
        assert_eq!(m.blocks[0].text.as_deref(), Some("and the docs too"));
        assert_eq!(m.mid_turn, Some(true));
        assert_eq!(m.timestamp.as_deref(), Some("2026-12-10T10:00:05Z"));
        assert_eq!(m.origin_kind.as_deref(), Some("human"));
        // it runs inside the turn: no new turn for the per-turn history
        assert!(!crate::observability::starts_a_turn(m));
        assert!(msgs
            .iter()
            .enumerate()
            .all(|(i, m)| i == 3 || m.mid_turn.is_none()));
    }

    #[test]
    fn b833_a_background_notice_taken_into_a_turn_stays_out() {
        let msgs = absorbed(
            serde_json::json!({"type": "queued_command", "commandMode": "task-notification",
            "prompt": "<task-notification><task-id>b1</task-id></task-notification>", "origin": {"kind": "task-notification"}}),
        );
        assert!(msgs.iter().all(|m| m.mid_turn.is_none()), "{msgs:?}");
        assert_eq!(msgs.len(), 4);
    }

    #[test]
    fn b833_a_picture_sent_mid_turn_keeps_its_words_and_bytes() {
        let msgs = absorbed(
            serde_json::json!({"type": "queued_command", "commandMode": "prompt",
            "prompt": [{"type": "text", "text": "and the docs too"},
                       {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "x"}}]}),
        );
        let m = &msgs[3];
        assert_eq!(m.blocks[0].text.as_deref(), Some("and the docs too"));
        assert_eq!(m.blocks[1].kind, "image");
        assert_eq!(m.blocks.len(), 2);
    }

    #[test]
    fn queue_text_dropped_when_user_message_already_has_text() {
        let msgs = parse(&[
            r#"{"type":"queue-operation","operation":"enqueue","content":"dup"}"#,
            r#"{"role":"user","content":[{"type":"text","text":"actual"}]}"#,
        ]);
        assert_eq!(msgs[0].blocks.len(), 1);
        assert_eq!(msgs[0].blocks[0].text.as_deref(), Some("actual"));
    }

    #[test]
    fn assistant_turn_drops_stale_queue_text() {
        let msgs = parse(&[
            r#"{"type":"queue-operation","operation":"enqueue","content":"stale"}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"response"}]}}"#,
        ]);
        assert_eq!(msgs[0].blocks.len(), 1);
        assert_eq!(msgs[0].blocks[0].text.as_deref(), Some("response"));
    }

    // --- A real transcript can be truncated mid-write or carry odd shapes: skip the bad line, keep
    // the rest, never panic ---

    #[test]
    fn a_truncated_json_line_is_skipped_and_surrounding_lines_survive() {
        let msgs = parse(&[
            r#"{"role":"user","content":"before"}"#,
            r#"{"role":"user","content":"trunc"#, // truncated — invalid JSON
            r#"{"role":"user","content":"after"}"#,
        ]);
        assert_eq!(
            msgs.iter()
                .filter_map(|m| m.blocks[0].text.as_deref())
                .collect::<Vec<_>>(),
            vec!["before", "after"]
        );
    }

    #[test]
    fn content_of_wrong_scalar_type_yields_empty_blocks_and_is_skipped_no_panic() {
        // content is a number / bool / null → not string, not array → no blocks → message dropped.
        let msgs = parse(&[
            r#"{"role":"user","content":42}"#,
            r#"{"role":"user","content":true}"#,
            r#"{"role":"user","content":null}"#,
            r#"{"role":"user","content":"survivor"}"#,
        ]);
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].blocks[0].text.as_deref(), Some("survivor"));
    }

    #[test]
    fn array_content_with_garbage_blocks_keeps_only_valid_ones_no_panic() {
        // A block with no "type", a block of unknown type, a text block missing "text",
        // and a tool_use missing id/name — only the genuinely-valid blocks survive, no panic.
        let msgs = parse(&[
            r#"{"role":"assistant","content":[{"foo":1},{"type":"mystery"},{"type":"text"},{"type":"text","text":"ok"},{"type":"tool_use","input":{}}]}"#,
        ]);
        assert_eq!(msgs.len(), 1);
        // valid text "ok" + the tool_use (id/name empty → None, but it's still a tool_use block).
        let kinds: Vec<&str> = msgs[0].blocks.iter().map(|b| b.kind.as_str()).collect();
        assert!(kinds.contains(&"text"));
        assert!(kinds.contains(&"tool_use"));
        assert_eq!(
            msgs[0]
                .blocks
                .iter()
                .find(|b| b.kind == "text")
                .unwrap()
                .text
                .as_deref(),
            Some("ok")
        );
    }

    #[test]
    fn tool_result_content_as_object_does_not_panic() {
        // tool_result content that is neither string nor array (an object) → falls back to
        // its JSON string form rather than panicking.
        let msgs = parse(&[
            r#"{"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":{"nested":{"deep":true}}}]}"#,
        ]);
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].blocks[0].kind, "tool_result");
        assert!(msgs[0].blocks[0].tool_result_content.is_some());
    }

    #[test]
    fn empty_file_and_whitespace_only_file_return_no_messages() {
        assert!(parse(&[]).is_empty());
        assert!(parse(&["", "   ", "\t"]).is_empty());
    }

    #[test]
    fn non_ascii_and_emoji_text_survive_round_trip() {
        let msgs = parse(&[r#"{"role":"user","content":"éèêë àâçü 😀 — café"}"#]);
        assert_eq!(msgs[0].blocks[0].text.as_deref(), Some("éèêë àâçü 😀 — café"));
    }

    // --- tail_n: the s398 resume-replay trim (which messages show on resume) ---
    use super::tail_n;

    #[test]
    fn tail_none_returns_all() {
        assert_eq!(tail_n(vec![1, 2, 3], None), vec![1, 2, 3]);
    }

    #[test]
    fn tail_keeps_the_last_n_in_order() {
        assert_eq!(tail_n(vec![1, 2, 3, 4, 5], Some(2)), vec![4, 5]);
    }

    #[test]
    fn tail_larger_than_len_returns_all() {
        assert_eq!(tail_n(vec![1, 2, 3], Some(10)), vec![1, 2, 3]);
    }

    #[test]
    fn tail_zero_returns_empty() {
        assert_eq!(tail_n(vec![1, 2, 3], Some(0)), Vec::<i32>::new());
    }

    #[test]
    fn tail_equal_to_len_returns_all() {
        assert_eq!(tail_n(vec![1, 2, 3], Some(3)), vec![1, 2, 3]);
    }

    #[test]
    fn image_only_queued_prompt_restores_queue_text() {
        // s421: an image-only user message with a pending queued prompt RESTORES it (prepended).
        // T1790: the image block carries bytes now; `is_real_text_block` excludes it by KIND.
        let msgs = parse(&[
            r#"{"type":"queue-operation","operation":"enqueue","content":"my real prompt"}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"image","source":{"data":"x"}}]}}"#,
        ]);
        assert_eq!(msgs.len(), 1);
        // Queued prompt restored as the first block; the picture second.
        assert_eq!(msgs[0].blocks.len(), 2);
        assert_eq!(msgs[0].blocks[0].text.as_deref(), Some("my real prompt"));
        assert_eq!(msgs[0].blocks[1].kind, "image");
        assert_eq!(msgs[0].blocks[1].text.as_deref(), Some("data:image/png;base64,x"));
    }

    #[test]
    fn image_plus_real_text_with_queue_drops_the_duplicate_queue_text() {
        // Regression for the fix: when a genuine text block IS present alongside an image, the
        // queued text is still treated as a duplicate and dropped (only the real text + image show).
        let msgs = parse(&[
            r#"{"type":"queue-operation","operation":"enqueue","content":"dup"}"#,
            r#"{"role":"user","content":[{"type":"text","text":"typed it"},{"type":"image","source":{"data":"x"}}]}"#,
        ]);
        assert_eq!(msgs.len(), 1);
        assert!(!msgs[0].blocks.iter().any(|b| b.text.as_deref() == Some("dup")));
        assert_eq!(msgs[0].blocks[0].text.as_deref(), Some("typed it"));
    }
}
