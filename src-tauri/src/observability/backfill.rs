//! Rebuilding the events of a resumed session from its transcript, turn by turn.
//! B83: split out of `observability.rs`; every item is re-exported from `crate::observability`.

use super::*;

/// ISO-8601 / RFC-3339 timestamp -> Unix epoch ms. `None` when absent/unparseable (the caller uses
/// a synthetic clock tick).
pub fn parse_iso_to_millis(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

/// Outcome of a transcript backfill walk.
pub struct BackfillResult {
    /// Events reconstructed from the transcript's `tool_use` blocks.
    pub events: Vec<ObservabilityEvent>,
    /// Turn the LIVE session continues from (max historical turn + 1), so it does not reset to 1.
    pub next_turn: u32,
}

/// T1745 (s832): does this transcript message START a new conversation turn? Only a real human
/// prompt does, not records CC writes on the user's behalf. MEASURED over 172 `user` records
/// (kind, isMeta, turnCompanion):
///
///   ("text",        isMeta=false, turnCompanion=false) x 31   <- real prompts
///   ("image",       isMeta=true,  turnCompanion=true ) x 12   <- "[Image: original WxH ...]"
///   ("text",        isMeta=true,  turnCompanion=true ) x  1   <- "Base directory for this skill: ..."
///   ("tool_result", isMeta=false, turnCompanion=false) x 128  <- tool results
///
/// `isMeta` (plus real text, not only a tool_result) separates them; `promptId` does NOT (present on
/// all four). Counting image follow-ups re-parented an agent's loads under the next user message.
pub fn starts_a_turn(msg: &crate::TranscriptMessage) -> bool {
    if msg.role != "user" {
        return false;
    }
    // B833: a message taken into a running turn opens none.
    if msg.is_meta == Some(true) || msg.mid_turn == Some(true) {
        return false;
    }
    // A tool_result-only record is a continuation of the agent's turn, never a prompt.
    if msg.blocks.iter().any(|b| b.kind == "tool_result") {
        return false;
    }
    msg.blocks.iter().any(|b| {
        b.kind == "text"
            && b.text
                .as_deref()
                .map(|t| {
                    let t = t.trim();
                    // Belt-and-braces: CC's image follow-up text, should `isMeta` ever go missing.
                    !t.is_empty() && !t.starts_with("[Image:")
                })
                .unwrap_or(false)
    })
}

/// Rebuild observability events from a parsed transcript with per-turn numbering (see
/// `starts_a_turn`). Assistant `tool_use` blocks become Skill / FileRead / Tool events. Timestamps use
/// the message's real time (a monotonic clock), else a synthetic tick below live `now_unix_ms()`, so
/// history sorts before live events.
pub fn backfill_events_from_messages(
    session_id: &str,
    messages: &[crate::TranscriptMessage],
    cwd: Option<&std::path::Path>,
) -> BackfillResult {
    let mut events = Vec::new();
    let mut turn: u32 = 0;
    let mut clock: i64 = 0;
    for msg in messages {
        if starts_a_turn(msg) {
            turn = turn.saturating_add(1);
        }
        if msg.role != "assistant" && msg.role != "user" {
            continue;
        }
        let msg_ts = match msg.timestamp.as_deref().and_then(parse_iso_to_millis) {
            Some(t) => {
                clock = clock.max(t);
                clock
            }
            None => {
                clock += 1;
                clock
            }
        };
        let stamped_turn = turn.max(1);
        // s811: tool_result blocks ride user-role messages, so a resumed session gets result sizes too.
        if msg.role == "user" {
            // Injected context (isMeta / <system-reminder>) — same detection as live.
            let mut injected_bytes: u64 = 0;
            let mut saw_reminder = false;
            let mut saw_file_note = false;
            for block in &msg.blocks {
                if block.kind == "text" {
                    if let Some(t) = block.text.as_deref() {
                        if t.contains("<system-reminder>") {
                            saw_reminder = true;
                        }
                        if is_file_change_note(t) {
                            saw_file_note = true;
                        }
                        injected_bytes += t.len() as u64;
                    }
                }
            }
            if (msg.is_meta == Some(true) || saw_reminder) && injected_bytes > 0 {
                events.push(ObservabilityEvent::Injected {
                    session_id: session_id.to_string(),
                    // The parser does not carry the record uuid, so a backfilled injected row has no
                    // preview target; empty, and the UI offers no preview.
                    record_uuid: String::new(),
                    label: if saw_file_note {
                        "system-notification"
                    } else if saw_reminder {
                        "system-reminder"
                    } else {
                        "injected-context"
                    }
                    .to_string(),
                    bytes: injected_bytes,
                    turn: stamped_turn,
                    timestamp: msg_ts,
                });
            }
            for block in &msg.blocks {
                if block.kind != "tool_result" {
                    continue;
                }
                let Some(tool_use_id) = block.tool_use_id.as_deref().filter(|s| !s.is_empty()) else {
                    continue;
                };
                events.push(ObservabilityEvent::ToolResult {
                    session_id: session_id.to_string(),
                    tool_use_id: tool_use_id.to_string(),
                    bytes: block
                        .tool_result_content
                        .as_deref()
                        .map(|c| c.len() as u64)
                        .unwrap_or(0),
                    is_error: block.is_error.unwrap_or(false),
                    turn: stamped_turn,
                    timestamp: msg_ts,
                });
            }
            continue;
        }
        // T1710 (s829): history gets the same measured `+N tok` as the live path (usage parsed in resume.rs).
        if let Some(fresh) = msg.usage_fresh_tokens {
            if fresh > 0 {
                events.push(ObservabilityEvent::ContextGrowth {
                    session_id: session_id.to_string(),
                    fresh_tokens: fresh,
                    cache_creation_tokens: msg.usage_cache_creation.unwrap_or(0),
                    cache_creation_5m: msg.usage_cache_creation_5m.unwrap_or(0),
                    cache_creation_1h: msg.usage_cache_creation_1h.unwrap_or(0),
                    cache_read_tokens: msg.usage_cache_read.unwrap_or(0),
                    input_tokens: msg.usage_input.unwrap_or(0),
                    output_tokens: msg.usage_output.unwrap_or(0),
                    // T1745: repeats of one API call collapse in `append_deduped`.
                    api_call_id: msg.api_call_id.clone().unwrap_or_default(),
                    turn: stamped_turn,
                    timestamp: msg_ts,
                });
            }
        }
        for block in &msg.blocks {
            if block.kind != "tool_use" {
                continue;
            }
            let Some(tool_name) = block.tool_name.as_deref() else {
                continue;
            };
            let tool_use_id = block.tool_use_id.as_deref().unwrap_or("");
            if tool_use_id.is_empty() {
                continue;
            }
            events.push(event_from_tool_block(
                session_id,
                tool_name,
                tool_use_id,
                block.tool_input.as_ref(),
                stamped_turn,
                msg_ts,
                cwd,
            ));
        }
    }
    BackfillResult {
        events,
        next_turn: turn.saturating_add(1).max(1),
    }
}

/// Is this stream-json line a turn boundary (a top-level `result` event)? A `contains` gate, then a
/// parse confirms the TOP-LEVEL `type` (a nested `"type":"result"` in tool I/O is not one).
pub fn is_turn_boundary_line(line: &str) -> bool {
    if !line.contains("\"result\"") {
        return false;
    }
    let Ok(parsed): Result<serde_json::Value, _> = serde_json::from_str(line) else {
        return false;
    };
    parsed.get("type").and_then(|t| t.as_str()) == Some("result")
}

// ---------------------------------------------------------------------------
// Tauri commands (T501 / T542), registered full-path in `generate_handler!`.
// ---------------------------------------------------------------------------

/// T595: backfill Trace events from a resumed session's transcript (the live reader sees only the
/// new process). Appends them under the LIVE `session_id` and sets the turn counter so live numbering
/// continues at N+1. Returns the count of events backfilled.
// B2: async - a FULL transcript parse (up to 19 MB) must not run on the main thread.
#[tauri::command]
pub async fn backfill_observability_from_transcript(
    state: State<'_, ObservabilityState>,
    session_id: String,
    working_dir: String,
    uuid: String,
) -> Result<usize, String> {
    // The FULL per-turn history (tail=None): numbering is rebuilt from the session start.
    let wd = working_dir.clone();
    // s829: the uuid is needed twice (parsed messages + the raw file for context loads).
    let uuid_for_loads = uuid.clone();
    let messages = match tauri::async_runtime::spawn_blocking(move || {
        crate::resume::read_resume_transcript_blocking(&wd, &uuid, None)
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
    {
        Ok(m) => m,
        // B1: no transcript on disk = nothing to backfill, a legitimate no-op here (the caller fires
        // this on every resume), so the typed error is absorbed at this seam.
        Err(e) if e.starts_with(crate::resume::TRANSCRIPT_NOT_FOUND) => {
            log::info!("backfill_observability_from_transcript: nothing to backfill — {e}");
            return Ok(0);
        }
        Err(e) => return Err(e),
    };
    let result =
        backfill_events_from_messages(&session_id, &messages, Some(std::path::Path::new(&working_dir)));
    // T1745: idempotent. StreamView fires this on every mount, and a non-resumed session's live tail
    // already read the same records; `append_deduped` stops the doubling.
    let mut count = 0usize;
    for event in result.events {
        if state.append(event) {
            count += 1;
        }
    }
    // s829: context loads ride `attachment` rows the parser drops; read them from the raw file.
    let wd2 = working_dir.clone();
    let uuid2 = uuid_for_loads.clone();
    let sid2 = session_id.clone();
    let loads =
        tauri::async_runtime::spawn_blocking(move || match crate::resume::transcript_path(&wd2, &uuid2) {
            Ok(p) => backfill_startup_loads(&sid2, &p),
            Err(e) => {
                log::info!("backfill startup loads: no transcript — {e}");
                Vec::new()
            }
        })
        .await
        .map_err(|e| format!("spawn_blocking join (loads): {e}"))?;
    for event in loads {
        if state.append(event) {
            count += 1;
        }
    }
    state.set_turn(&session_id, result.next_turn);
    log::info!(
        "backfill_observability_from_transcript: session={session_id} backfilled={count} next_turn={}",
        result.next_turn
    );
    Ok(count)
}
