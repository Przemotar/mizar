//! A resumed session's state from its transcript: was a turn open, which subagents ran and how they ended, the last context size.
//! B83: split out of `resume.rs`; every item is re-exported from `crate::resume`.

use super::*;

/// One agent's completion record, as the PARENT transcript filed it.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct AgentReportRow {
    /// `<task-id>` — the agent id, which is what `subagents/agent-<id>.jsonl` is named after.
    pub agent_id: String,
    /// The raw `<status>` (measured values: completed / failed / killed / stopped).
    pub status: String,
    /// When the notification was filed (ms epoch), when the record carries a timestamp.
    pub at_ms: Option<i64>,
}

/// What a resumed pane restores: is the last turn finished, when did the session last write, and
/// which dispatched agents have already reported.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ResumeState {
    /// True when the newest turn-state signal in the history is a turn END. False = a turn was
    /// still running when the transcript stops (the pane must stay busy).
    pub last_turn_closed: bool,
    /// Timestamp of the last entry that carries one (ms epoch); `None` = unknown, never 0.
    pub last_entry_ts_ms: Option<i64>,
    /// Every agent the transcript reports on, newest record per agent.
    pub agent_reports: Vec<AgentReportRow>,
    /// s837: the `<tool-use-id>` of every dispatch a notification closed. The tray keys its LIVE rows
    /// by tool-use id, so a worker whose report fell outside the replay window kept a running clock.
    pub finished_tool_use_ids: Vec<String>,
    /// L12 point 1: the session's OWN effort, from its transcript. MEASURED (CC 2.1.273): all 872
    /// assistant records carry top-level `"effort"` and `"perTurnEffort"`. A resume drops the pane's
    /// overrides (CC restores the session's own), so the subagent strip had nothing to show.
    pub effort: Option<String>,
    /// The model the transcript last ran on (`message.model`). Same source, same purpose.
    pub model: Option<String>,
    /// L12 point 2: agents dispatched BEFORE the resume boundary, with the latest card sent to each.
    pub agents: Vec<RestoredAgent>,
    /// T1820: the context size at the end of the history: the LAST main-thread assistant row's
    /// `input + cache_creation + cache_read` (output excluded). A resumed pane tails from the END, so
    /// the bar had no figure until the first reply. `None` = no usage row (unknown, never 0).
    pub ctx_tokens: Option<u64>,
    /// B50: when the conversation last spoke (ms epoch of the LAST main-thread `user` / `assistant`
    /// record), so `msg` age works on a resume. Not `last_entry_ts_ms`: a resume appends plumbing
    /// records. `None` = unknown, never 0.
    pub last_message_ts_ms: Option<i64>,
    /// B343: the session's title, so a resumed pane needs no project-wide listing scan for it: the
    /// newest `custom-title` record (Claude Code's `/rename`, `{"type":"custom-title","customTitle"}`)
    /// when there is one, else the newest `ai-title` (`{"type":"ai-title","aiTitle"}`). `None` =
    /// never titled.
    pub ai_title: Option<String>,
}

/// L12 point 2: one agent as the WHOLE transcript knows it. The rendered window (newest 150 of 400)
/// misses dispatches behind a resume, and a card said "Message to unknown agent" about an agent the
/// tray listed; dispatch, description and last card are in the file this scan reads anyway.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct RestoredAgent {
    /// The opaque id `SendMessage` addresses (`to`), from the dispatch's own result.
    pub agent_id: String,
    /// The dispatch's `tool_use` id — how the subagent tray keys its rows.
    pub tool_use_id: Option<String>,
    pub agent_type: Option<String>,
    /// The dispatch `description` — the row's title until a card is sent.
    pub description: Option<String>,
    pub model: Option<String>,
    /// First line of the LAST `SendMessage` to this agent — the card it is actually working on.
    pub latest_card: Option<String>,
}

/// All values of `<tag>…</tag>` in a line, in order.
pub(super) fn xml_tag_values(line: &str, tag: &str) -> Vec<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let mut out = Vec::new();
    let mut rest = line;
    while let Some(i) = rest.find(&open) {
        let after = &rest[i + open.len()..];
        let Some(j) = after.find(&close) else { break };
        out.push(after[..j].trim().to_string());
        rest = &after[j + close.len()..];
    }
    out
}

/// A `<task-notification>` of a background SHELL command shares the agent envelope (MEASURED: 39 of
/// 71 records); its summary names it.
pub(super) fn is_agent_notification(summary: Option<&String>) -> bool {
    match summary {
        None => true,
        Some(s) => !s.trim().to_lowercase().starts_with("background command"),
    }
}

/// Timestamp of THIS line (ms epoch) — the first `"timestamp":"…"` on it.
pub(super) fn line_timestamp_ms(line: &str) -> Option<i64> {
    const MARKER: &str = "\"timestamp\":\"";
    let idx = line.find(MARKER)?;
    let rest = &line[idx + MARKER.len()..];
    let end = rest.find('"')?;
    chrono::DateTime::parse_from_rfc3339(&rest[..end])
        .ok()
        .map(|dt| dt.timestamp_millis())
}

/// "An assistant turn is running?": a `user` / `assistant` record opens one, `system/turn_duration`
/// closes it; bookkeeping rows say nothing.
///
/// B343: a LOCAL command (`/effort`, `/login`, `/plugin`) runs no turn and writes no
/// `turn_duration`. MEASURED (CC 2.1.30x transcripts ending on one): `user` meta
/// `<local-command-caveat>`, `user` `<command-name>/x</command-name>…`, `user`
/// `<local-command-stdout>…` (or `-stderr`), then nothing. And `/effort`, `/model`, `/status`,
/// `/usage`, `/rename`, `/plugin` are `immediate` (2.1.309): they run DURING a turn. So a local
/// command leaves the turn as it found it: [`TurnSignal::LocalCommandStart`] (the caveat) remembers
/// the state, [`TurnSignal::LocalCommandOutput`] restores it (`derive_resume_state`).
#[derive(Debug, PartialEq)]
pub(super) enum TurnSignal {
    /// A `user` / `assistant` record: a turn is running.
    Open,
    /// `system/turn_duration`: the turn ended.
    Closed,
    /// `<local-command-caveat>`: a local command starts; its command-name record follows.
    LocalCommandStart,
    /// `<local-command-stdout>` / `-stderr`: the local command ended.
    LocalCommandOutput,
}

pub(super) fn turn_signal(line: &str) -> Option<TurnSignal> {
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    let t = v.get("type").and_then(|t| t.as_str())?;
    if t == "system" {
        return match v.get("subtype").and_then(|s| s.as_str()) {
            // B491 review: a sub-turn's end with background agents pending stays Closed here - the
            // only reader is a resumed pane, always a NEW process, and the agents died with the old one.
            Some("turn_duration") => Some(TurnSignal::Closed),
            _ => None,
        };
    }
    if t == "user" {
        return Some(match local_command_part(&v) {
            Some(LocalCommandPart::Caveat) => TurnSignal::LocalCommandStart,
            Some(LocalCommandPart::Output) => TurnSignal::LocalCommandOutput,
            None => TurnSignal::Open,
        });
    }
    if t == "assistant" {
        return Some(TurnSignal::Open);
    }
    None
}

/// B343: the two records of a local command that are not the command itself.
#[derive(Debug, PartialEq)]
pub(super) enum LocalCommandPart {
    /// `<local-command-caveat>`: the meta record Claude Code writes before the command.
    Caveat,
    /// `<local-command-stdout>` / `<local-command-stderr>`: what the command printed.
    Output,
}

/// B343: which local-command record a `user` record is, by the tag its text STARTS with (a prompt
/// that merely quotes a tag is a prompt). The text is `message.content` as a string or its first
/// text block.
pub(super) fn local_command_part(v: &serde_json::Value) -> Option<LocalCommandPart> {
    let content = v.get("message")?.get("content")?;
    let text = match content {
        serde_json::Value::String(s) => s.as_str(),
        serde_json::Value::Array(blocks) => blocks
            .iter()
            .find(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))?
            .get("text")?
            .as_str()?,
        _ => return None,
    }
    .trim_start();
    if text.starts_with("<local-command-caveat>") {
        Some(LocalCommandPart::Caveat)
    } else if text.starts_with("<local-command-stdout>") || text.starts_with("<local-command-stderr>") {
        Some(LocalCommandPart::Output)
    } else {
        None
    }
}

/// B343: the title a record sets: (`custom-title`?, title) for a `custom-title` or `ai-title` record
/// with a non-empty title.
pub(super) fn title_record(v: &serde_json::Value) -> Option<(bool, String)> {
    match v.get("type").and_then(|t| t.as_str())? {
        "custom-title" => str_field(v, "customTitle").map(|t| (true, t)),
        "ai-title" => str_field(v, "aiTitle").map(|t| (false, t)),
        _ => None,
    }
}

/// The first line of a card, bounded — a row title, not a paragraph.
pub(crate) fn first_line_120(text: &str) -> Option<String> {
    let line = text.lines().find(|l| !l.trim().is_empty())?.trim();
    if line.is_empty() {
        return None;
    }
    Some(truncate_120(line))
}

/// A non-empty string field, or None. (`""` is not a value; a display that prints it says nothing.)
pub(super) fn str_field(v: &serde_json::Value, key: &str) -> Option<String> {
    let s = v.get(key)?.as_str()?.trim();
    (!s.is_empty()).then(|| s.to_string())
}

/// L12: what a dispatch says about the agent it starts: its type, its description, its model.
pub(super) type DispatchFacts = (Option<String>, Option<String>, Option<String>);

#[derive(Default)]
pub(super) struct RecordFacts {
    effort: Option<String>,
    model: Option<String>,
    /// (tool_use_id, agent_type, description, model) for an Agent/Task dispatch.
    dispatches: Vec<(String, DispatchFacts)>,
    /// (agent_id, first line) for a SendMessage.
    cards: Vec<(String, Option<String>)>,
    /// (agent_id, tool_use_id) pairing from a dispatch RESULT.
    agent_ids: Vec<(String, Option<String>)>,
}

pub(super) fn record_facts(v: &serde_json::Value) -> RecordFacts {
    // Measured shape (CC 2.1.273): the effort sits at the TOP level of an assistant record, next to
    // `perTurnEffort`; the model is inside `message`.
    let mut f = RecordFacts {
        effort: str_field(v, "effort").or_else(|| str_field(v, "perTurnEffort")),
        model: v
            .get("message")
            .and_then(|m| m.get("model"))
            .and_then(|m| m.as_str())
            .map(|s| s.to_string()),
        ..RecordFacts::default()
    };
    let blocks = v
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_array());
    // The dispatch RESULT carries the agent id; the tool_result next to it the dispatch's tool_use
    // id. Pairing them turns `to: "ae7f38…"` into a name.
    if let Some(agent_id) = v
        .get("toolUseResult")
        .and_then(|r| r.get("agentId"))
        .and_then(|a| a.as_str())
    {
        let tool_use_id = blocks.and_then(|bs| {
            bs.iter()
                .find(|b| b.get("type").and_then(|t| t.as_str()) == Some("tool_result"))
                .and_then(|b| b.get("tool_use_id"))
                .and_then(|t| t.as_str())
                .map(|s| s.to_string())
        });
        f.agent_ids.push((agent_id.to_string(), tool_use_id));
    }
    for b in blocks.into_iter().flatten() {
        if b.get("type").and_then(|t| t.as_str()) != Some("tool_use") {
            continue;
        }
        let name = b.get("name").and_then(|n| n.as_str()).unwrap_or("");
        let input = b.get("input").cloned().unwrap_or(serde_json::Value::Null);
        if name == "Agent" || name == "Task" {
            let Some(id) = b.get("id").and_then(|i| i.as_str()) else {
                continue;
            };
            f.dispatches.push((
                id.to_string(),
                (
                    str_field(&input, "subagent_type"),
                    str_field(&input, "description"),
                    str_field(&input, "model"),
                ),
            ));
        } else if name == "SendMessage" {
            let Some(to) = str_field(&input, "to") else {
                continue;
            };
            let text = str_field(&input, "message").or_else(|| str_field(&input, "prompt"));
            f.cards.push((to, text.as_deref().and_then(first_line_120)));
        }
    }
    f
}

/// Derive the resume state from the transcript's lines. Pure (no IO) so the real session's
/// redacted transcript can drive it in a test.
pub fn derive_resume_state<I: Iterator<Item = String>>(lines: I) -> ResumeState {
    let mut last_turn_closed = true; // an empty history has no unfinished turn
                                     // B343: the turn state when the running local command started (its caveat record).
    let mut before_local_command: Option<bool> = None;
    let mut last_entry_ts_ms: Option<i64> = None;
    let mut reports: Vec<AgentReportRow> = Vec::new();
    let mut finished_tool_use_ids: Vec<String> = Vec::new();
    let mut effort: Option<String> = None;
    let mut model: Option<String> = None;
    let mut ctx_tokens: Option<u64> = None;
    let mut last_message_ts_ms: Option<i64> = None;
    let mut custom_title: Option<String> = None;
    let mut ai_title: Option<String> = None;
    // tool_use_id -> (agent_type, description, model)
    let mut dispatches: std::collections::HashMap<String, DispatchFacts> = std::collections::HashMap::new();
    // agent_id -> tool_use_id (dispatch order preserved so the tray's rows keep theirs)
    let mut agent_order: Vec<String> = Vec::new();
    let mut agent_tool_use: std::collections::HashMap<String, Option<String>> =
        std::collections::HashMap::new();
    // agent_id -> the LAST card sent to it
    let mut latest_cards: std::collections::HashMap<String, Option<String>> =
        std::collections::HashMap::new();
    for line in lines {
        // B208: a 2.1.300 request blob re-files a task notification without a time.
        if line.trim().is_empty() || crate::transcript_records::is_api_request_line(&line) {
            continue;
        }
        if let Some(ts) = line_timestamp_ms(&line) {
            last_entry_ts_ms = Some(ts);
        }
        match turn_signal(&line) {
            Some(TurnSignal::Open) => last_turn_closed = false,
            Some(TurnSignal::Closed) => last_turn_closed = true,
            Some(TurnSignal::LocalCommandStart) => before_local_command = Some(last_turn_closed),
            // An output with no caveat before it (not measured) reads as a command run at the prompt.
            Some(TurnSignal::LocalCommandOutput) => {
                last_turn_closed = before_local_command.take().unwrap_or(true)
            }
            None => {}
        }
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
            if let Some(t) = main_thread_ctx_tokens(&v) {
                ctx_tokens = Some(t);
            }
            match title_record(&v) {
                Some((true, t)) => custom_title = Some(t),
                Some((false, t)) => ai_title = Some(t),
                None => {}
            }
            if is_main_thread_message(&v) {
                if let Some(ts) = line_timestamp_ms(&line) {
                    last_message_ts_ms = Some(ts);
                }
            }
            let f = record_facts(&v);
            if f.effort.is_some() {
                effort = f.effort;
            }
            // B276: the conversation's own model - a `<synthetic>` stamp (Claude Code's local rows,
            // e.g. the "No response requested." it writes on resume) or a subagent's sidechain
            // record is not it. The statusline takes it as the seeded figure's context window.
            if let Some(m) = f
                .model
                .filter(|m| !m.starts_with('<') && is_main_thread_message(&v))
            {
                model = Some(m);
            }
            for (id, facts) in f.dispatches {
                dispatches.insert(id, facts);
            }
            for (agent_id, tool_use_id) in f.agent_ids {
                if !agent_order.contains(&agent_id) {
                    agent_order.push(agent_id.clone());
                }
                let slot = agent_tool_use.entry(agent_id).or_insert(None);
                if slot.is_none() {
                    *slot = tool_use_id;
                }
            }
            for (agent_id, card) in f.cards {
                if !agent_order.contains(&agent_id) {
                    agent_order.push(agent_id.clone());
                    agent_tool_use.entry(agent_id.clone()).or_insert(None);
                }
                // The LAST card wins — that is the one the worker is working on (wake-don't-respawn
                // is the run's default shape, so a row stuck on the SPAWN description is stale).
                latest_cards.insert(agent_id, card);
            }
        }
        if line.contains("<task-notification>") && line.contains("<task-id>") {
            let statuses = xml_tag_values(&line, "status");
            let summaries = xml_tag_values(&line, "summary");
            if !is_agent_notification(summaries.first()) {
                continue;
            }
            let Some(status) = statuses.first() else {
                continue;
            };
            let at_ms = line_timestamp_ms(&line);
            for tu in xml_tag_values(&line, "tool-use-id") {
                if !finished_tool_use_ids.contains(&tu) {
                    finished_tool_use_ids.push(tu);
                }
            }
            // One record can name SEVERAL agents (the end-of-session report, s836).
            for id in xml_tag_values(&line, "task-id") {
                // A repeated record for the same agent: the newest wins.
                reports.retain(|r| r.agent_id != id);
                reports.push(AgentReportRow {
                    agent_id: id,
                    status: status.clone(),
                    at_ms,
                });
            }
        }
    }
    let agents = agent_order
        .into_iter()
        .map(|agent_id| {
            let tool_use_id = agent_tool_use.get(&agent_id).cloned().flatten();
            let d = tool_use_id.as_ref().and_then(|t| dispatches.get(t)).cloned();
            RestoredAgent {
                latest_card: latest_cards.get(&agent_id).cloned().flatten(),
                agent_type: d.as_ref().and_then(|x| x.0.clone()),
                description: d.as_ref().and_then(|x| x.1.clone()),
                model: d.as_ref().and_then(|x| x.2.clone()),
                tool_use_id,
                agent_id,
            }
        })
        .collect();
    ResumeState {
        last_turn_closed,
        last_entry_ts_ms,
        agent_reports: reports,
        finished_tool_use_ids,
        effort,
        model,
        agents,
        ctx_tokens,
        last_message_ts_ms,
        ai_title: custom_title.or(ai_title),
    }
}

/// B50: a `user` or `assistant` record of the conversation itself (a subagent's sidechain is not it).
pub(super) fn is_main_thread_message(v: &serde_json::Value) -> bool {
    let t = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
    (t == "user" || t == "assistant") && v.get("isSidechain").and_then(|x| x.as_bool()) != Some(true)
}

/// T1820: the context tokens of a main-thread assistant row with non-zero usage (a zero sum is a
/// locally generated row).
pub(super) fn main_thread_ctx_tokens(v: &serde_json::Value) -> Option<u64> {
    if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
        return None;
    }
    if v.get("isSidechain").and_then(|s| s.as_bool()) == Some(true) {
        return None;
    }
    let usage = v.get("message")?.get("usage")?;
    let n = |k: &str| usage.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
    let total = n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens");
    (total > 0).then_some(total)
}

pub(crate) fn read_resume_state_blocking(working_dir: &str, uuid: &str) -> Result<ResumeState, String> {
    use std::io::BufRead;
    let path = transcript_path(working_dir, uuid)?;
    let file = std::fs::File::open(&path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let reader = std::io::BufReader::new(file);
    Ok(derive_resume_state(reader.lines().map_while(Result::ok)))
}

/// B101: the effort the session last answered at (its newest main-thread assistant record's
/// `effort`). MEASURED on 2.1.295: CC does not restore it on resume, so the spawn passes it back.
/// Pure: the lines in file order.
pub(crate) fn last_session_effort<'a, I: DoubleEndedIterator<Item = &'a str>>(lines: I) -> Option<String> {
    lines.rev().find_map(|line| {
        let v = serde_json::from_str::<serde_json::Value>(line).ok()?;
        if v.get("type").and_then(|t| t.as_str()) != Some("assistant") || !is_main_thread_message(&v) {
            return None;
        }
        str_field(&v, "effort").or_else(|| str_field(&v, "perTurnEffort"))
    })
}

/// B101: [`last_session_effort`] of a transcript on disk: the tail first, the whole file when the
/// tail holds none. `None` = no transcript or no effort.
pub(crate) fn session_last_effort_blocking(working_dir: &str, uuid: &str) -> Option<String> {
    let path = transcript_path(working_dir, uuid).ok()?;
    let tail = crate::files::read_tail_at(&path, crate::files::TAIL_BYTE_CAP).ok()?;
    if let Some(e) = last_session_effort(tail.text.lines()) {
        return Some(e);
    }
    if !tail.truncated {
        return None;
    }
    let text = std::fs::read_to_string(&path).ok()?;
    last_session_effort(text.lines())
}

/// The one call a resumed pane makes to rebuild its state. Off the UI thread (see
/// `read_resume_transcript` for why that is not cosmetic).
#[tauri::command]
pub async fn read_resume_state(working_dir: String, uuid: String) -> Result<ResumeState, String> {
    tauri::async_runtime::spawn_blocking(move || read_resume_state_blocking(&working_dir, &uuid))
        .await
        .map_err(|e| format!("spawn_blocking join: {e}"))?
}

#[cfg(test)]
mod resume_state_tests {
    //! Driven by a real resumed session (redacted: `tests/fixtures/resume-session-s837.jsonl`;
    //! structure, ids and timestamps kept, text replaced).
    use super::*;

    fn fixture_lines() -> Vec<String> {
        let path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/resume-session-s837.jsonl");
        std::fs::read_to_string(path)
            .expect("fixture")
            .lines()
            .map(|l| l.to_string())
            .collect()
    }

    // B50: `msg` age on a resume starts from the last message, not from resume plumbing or a sidechain.
    #[test]
    fn b50_the_last_message_time_skips_plumbing_and_sidechains() {
        let lines = [
            r#"{"type":"user","timestamp":"2026-10-02T12:00:00.000Z","message":{"role":"user","content":"hi"}}"#,
            r#"{"type":"assistant","timestamp":"2026-10-02T12:00:05.000Z","message":{"role":"assistant","content":[]}}"#,
            r#"{"type":"assistant","isSidechain":true,"timestamp":"2026-10-02T12:03:00.000Z","message":{"role":"assistant","content":[]}}"#,
            r#"{"type":"system","subtype":"turn_duration","timestamp":"2026-10-02T12:04:00.000Z"}"#,
        ];
        let state = derive_resume_state(lines.iter().map(|l| l.to_string()));
        let expected = line_timestamp_ms(lines[1]).unwrap();
        assert_eq!(state.last_message_ts_ms, Some(expected));
        assert!(state.last_entry_ts_ms.unwrap() > expected);
        assert_eq!(derive_resume_state(std::iter::empty()).last_message_ts_ms, None);
    }

    #[test]
    fn the_real_resumed_session_reports_a_closed_turn_and_every_finished_agent() {
        let lines = fixture_lines();
        assert!(lines.len() > 1000, "fixture is the whole session, not a tail");
        let state = derive_resume_state(lines.iter().cloned());
        assert!(
            state.last_turn_closed,
            "the session's last entry is a turn_duration — the pane must come back READY, not busy"
        );
        assert!(state.last_entry_ts_ms.is_some(), "unknown is not zero");
        // B50: the last message's time is known, and never after the last entry's.
        let msg = state
            .last_message_ts_ms
            .expect("B50: the last message's time is known");
        assert!(msg <= state.last_entry_ts_ms.unwrap());
        // The three workers whose records sit at entries 305 / 470 / 662 — outside the 400-entry
        // replay window, which is exactly why the tray kept their clocks running.
        let ids: Vec<&str> = state.agent_reports.iter().map(|r| r.agent_id.as_str()).collect();
        for id in ["a3a090d79b5c5d135", "a34342d7e330c72a9", "ac500f20648370a1f"] {
            assert!(ids.contains(&id), "missing report for {id}: {ids:?}");
        }
        assert!(
            state.agent_reports.iter().all(|r| !r.status.is_empty()),
            "a report without a status is not a report"
        );
        // The dispatch ids those reports closed — the tray's live rows are keyed by these.
        for tool_use in [
            "toolu_01MryeSuVU4TU8hCT1pACYah",
            "toolu_01GpyJAcoQ4UvPckiN4iBmgC",
            "toolu_01ENiRyMB7QtboX9DW8bygjU",
        ] {
            assert!(
                state.finished_tool_use_ids.iter().any(|t| t == tool_use),
                "missing closed dispatch {tool_use}: {:?}",
                state.finished_tool_use_ids
            );
        }
    }

    // B101: the spawn restores the session's own effort from its newest main-thread reply.
    #[test]
    fn b101_the_last_main_thread_reply_names_the_sessions_effort() {
        let lines = [
            r#"{"type":"assistant","effort":"xhigh","message":{"model":"claude-opus-5-5","content":[]}}"#,
            r#"{"type":"assistant","isSidechain":true,"effort":"low","message":{"content":[]}}"#,
            r#"{"type":"user","message":{"role":"user","content":"hi"}}"#,
            r#"{"type":"system","subtype":"turn_duration"}"#,
            "not json",
        ];
        assert_eq!(last_session_effort(lines.into_iter()).as_deref(), Some("xhigh"));
        let newer = [
            lines[0],
            r#"{"type":"assistant","perTurnEffort":"high","message":{"content":[]}}"#,
        ];
        assert_eq!(last_session_effort(newer.into_iter()).as_deref(), Some("high"));
        let none = [r#"{"type":"assistant","message":{"content":[]}}"#, lines[2]];
        assert_eq!(
            last_session_effort(none.into_iter()),
            None,
            "unknown, never a default"
        );
    }

    #[test]
    fn a_turn_still_running_at_the_end_is_not_closed() {
        let lines = vec![
            r#"{"type":"system","subtype":"turn_duration","timestamp":"2026-09-15T06:00:00.000Z"}"#
                .to_string(),
            r#"{"type":"user","timestamp":"2026-09-15T06:01:00.000Z","message":{"role":"user","content":"hi"}}"#
                .to_string(),
            r#"{"type":"attachment","timestamp":"2026-09-15T06:01:01.000Z"}"#.to_string(),
        ];
        let state = derive_resume_state(lines.into_iter());
        assert!(
            !state.last_turn_closed,
            "a user turn after the last turn end is still open"
        );
    }

    #[test]
    fn a_background_command_notification_is_not_an_agent_report() {
        let line = r#"{"type":"user","timestamp":"2026-09-15T06:00:00.000Z","message":{"role":"user","content":"<task-notification><task-id>bk5y0j5zu</task-id><status>completed</status><summary>Background command finished</summary></task-notification>"}}"#;
        let state = derive_resume_state(std::iter::once(line.to_string()));
        assert!(state.agent_reports.is_empty(), "shell commands are not tray rows");
    }

    // L12 point 1: the shape is VERBATIM from a real session (CC 2.1.273), text fields dropped.
    #[test]
    fn the_effort_and_model_are_read_back_from_the_transcripts_own_records() {
        let lines = vec![
            r#"{"type":"assistant","effort":"medium","perTurnEffort":"medium","timestamp":"2026-09-16T18:00:00.000Z","message":{"role":"assistant","model":"claude-fable-5-1","content":[]}}"#.to_string(),
            r#"{"type":"assistant","effort":"high","perTurnEffort":"high","timestamp":"2026-09-16T18:10:00.000Z","message":{"role":"assistant","model":"claude-opus-5","content":[]}}"#.to_string(),
        ];
        let state = derive_resume_state(lines.into_iter());
        assert_eq!(state.effort.as_deref(), Some("high"), "the LAST record wins");
        assert_eq!(state.model.as_deref(), Some("claude-opus-5"));
    }

    // B276: MEASURED on the owner's transcript - the last record after a resume is Claude Code's
    // `<synthetic>` "No response requested." row; the model is the conversation's, not that stamp.
    #[test]
    fn b276_the_model_skips_synthetic_rows_and_sidechain_records() {
        let lines = vec![
            r#"{"type":"assistant","message":{"role":"assistant","model":"claude-opus-5-5","content":[],"usage":{"input_tokens":3,"cache_read_input_tokens":410000}}}"#.to_string(),
            r#"{"type":"assistant","isSidechain":true,"message":{"role":"assistant","model":"claude-haiku-4-5","content":[]}}"#.to_string(),
            r#"{"type":"assistant","message":{"role":"assistant","model":"<synthetic>","content":[{"type":"text","text":"No response requested."}],"usage":{"input_tokens":0,"cache_read_input_tokens":0}}}"#.to_string(),
        ];
        let state = derive_resume_state(lines.into_iter());
        assert_eq!(state.model.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(state.ctx_tokens, Some(410_003));
    }

    #[test]
    fn a_transcript_with_no_effort_field_says_unknown_rather_than_a_default() {
        let line = r#"{"type":"user","timestamp":"2026-09-16T18:00:00.000Z","message":{"role":"user","content":"hi"}}"#;
        let state = derive_resume_state(std::iter::once(line.to_string()));
        assert_eq!(state.effort, None);
        assert_eq!(state.model, None);
    }

    // L12 point 2: the dispatch, its result and the cards, in shapes MEASURED on a real transcript.
    #[test]
    fn a_dispatch_before_the_resume_boundary_still_names_its_agent_and_its_latest_card() {
        let lines = vec![
            r#"{"type":"assistant","timestamp":"2026-09-16T18:00:00.000Z","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_01AAA","name":"Agent","input":{"subagent_type":"run-worker","description":"Card I8 rules radar","model":"opus"}}]}}"#.to_string(),
            r#"{"type":"user","timestamp":"2026-09-16T18:00:05.000Z","toolUseResult":{"isAsync":true,"status":"async_launched","agentId":"ae7f385bc4ff922b5","description":"Card I8 rules radar"},"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_01AAA","content":"Async agent launched"}]}}"#.to_string(),
            r#"{"type":"assistant","timestamp":"2026-09-16T19:00:00.000Z","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_01BBB","name":"SendMessage","input":{"to":"ae7f385bc4ff922b5","message":"NEXT CARD - E17 (same worktree)\nmore prose"}}]}}"#.to_string(),
            r#"{"type":"assistant","timestamp":"2026-09-16T20:00:00.000Z","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_01CCC","name":"SendMessage","input":{"to":"ae7f385bc4ff922b5","message":"NEXT CARD - E18 (same worktree)\nmore prose"}}]}}"#.to_string(),
        ];
        let state = derive_resume_state(lines.into_iter());
        assert_eq!(state.agents.len(), 1);
        let a = &state.agents[0];
        assert_eq!(a.agent_id, "ae7f385bc4ff922b5");
        assert_eq!(a.tool_use_id.as_deref(), Some("toolu_01AAA"));
        assert_eq!(a.agent_type.as_deref(), Some("run-worker"));
        assert_eq!(a.description.as_deref(), Some("Card I8 rules radar"));
        assert_eq!(
            a.latest_card.as_deref(),
            Some("NEXT CARD - E18 (same worktree)"),
            "the row shows the card it is on now, not the spawn description"
        );
    }

    #[test]
    fn an_agent_addressed_but_never_dispatched_here_is_still_listed_by_id() {
        let line = r#"{"type":"assistant","timestamp":"2026-09-16T19:00:00.000Z","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_01D","name":"SendMessage","input":{"to":"aaaa8ce7ac00dd48c","message":"WAKE"}}]}}"#;
        let state = derive_resume_state(std::iter::once(line.to_string()));
        assert_eq!(state.agents.len(), 1);
        assert_eq!(state.agents[0].agent_id, "aaaa8ce7ac00dd48c");
        assert_eq!(state.agents[0].description, None, "nothing is invented");
        assert_eq!(state.agents[0].latest_card.as_deref(), Some("WAKE"));
    }

    #[test]
    fn one_record_naming_several_agents_reports_all_of_them() {
        let line = r#"{"type":"user","timestamp":"2026-09-15T06:00:00.000Z","message":{"role":"user","content":"<task-notification><task-id>aaa</task-id><task-id>bbb</task-id><status>stopped</status><summary>2 background agents did not finish</summary></task-notification>"}}"#;
        let state = derive_resume_state(std::iter::once(line.to_string()));
        assert_eq!(state.agent_reports.len(), 2);
        assert_eq!(state.agent_reports[0].status, "stopped");
    }

    #[test]
    fn t1820_ctx_tokens_come_from_the_last_main_thread_usage_row() {
        let lines = vec![
            r#"{"type":"assistant","message":{"role":"assistant","content":[],"usage":{"input_tokens":10,"cache_creation_input_tokens":100,"cache_read_input_tokens":1000,"output_tokens":5}}}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[],"usage":{"input_tokens":3,"cache_creation_input_tokens":2000,"cache_read_input_tokens":40000,"output_tokens":9}}}"#,
            // A subagent's row inside the main file is not the main context.
            r#"{"type":"assistant","isSidechain":true,"message":{"role":"assistant","content":[],"usage":{"input_tokens":1,"cache_creation_input_tokens":1,"cache_read_input_tokens":1}}}"#,
            r#"{"type":"user","message":{"role":"user","content":"next"}}"#,
        ];
        let state = derive_resume_state(lines.into_iter().map(String::from));
        // input + cache creation + cache read, output excluded (the statusline's own formula).
        assert_eq!(state.ctx_tokens, Some(42_003));
    }

    #[test]
    fn t1820_no_usage_row_is_unknown_not_zero() {
        let lines = vec![
            r#"{"type":"user","message":{"role":"user","content":"hi"}}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[],"usage":{"input_tokens":0,"cache_creation_input_tokens":0,"cache_read_input_tokens":0}}}"#,
        ];
        let state = derive_resume_state(lines.into_iter().map(String::from));
        assert_eq!(state.ctx_tokens, None);
    }
    // B343: transcripts that end on a local command - the shapes MEASURED on CC 2.1.30x
    // transcripts (keys and tags kept, texts neutral).
    const TURN_END: &str = r#"{"type":"system","subtype":"turn_duration","durationMs":1200,"timestamp":"2026-10-23T10:00:00.000Z"}"#;
    const ANSWER: &str = r#"{"type":"assistant","timestamp":"2026-10-23T09:59:59.000Z","message":{"role":"assistant","model":"claude-opus-5-5","content":[{"type":"text","text":"Done."}]}}"#;
    const CAVEAT: &str = r#"{"type":"user","isMeta":true,"timestamp":"2026-10-23T10:01:00.000Z","message":{"role":"user","content":"<local-command-caveat>Caveat: The messages below were generated by the user while running local commands. DO NOT respond to these messages or otherwise consider them in your response unless the user explicitly asks you to.</local-command-caveat>"}}"#;

    fn local_command(name: &str, output: &str) -> Vec<String> {
        vec![
            ANSWER.to_string(),
            TURN_END.to_string(),
            CAVEAT.to_string(),
            format!(
                r#"{{"type":"user","timestamp":"2026-10-23T10:01:00.100Z","message":{{"role":"user","content":"<command-name>/{name}</command-name>\n            <command-message>{name}</command-message>\n            <command-args></command-args>"}}}}"#
            ),
            format!(
                r#"{{"type":"user","timestamp":"2026-10-23T10:01:00.200Z","message":{{"role":"user","content":"{output}"}}}}"#
            ),
        ]
    }

    #[test]
    fn b343_a_transcript_ending_on_effort_is_a_closed_turn() {
        let lines = local_command(
            "effort",
            "<local-command-stdout>Set effort level to high</local-command-stdout>",
        );
        assert!(derive_resume_state(lines.into_iter()).last_turn_closed);
    }

    #[test]
    fn b343_a_transcript_ending_on_login_is_a_closed_turn() {
        let lines = local_command(
            "login",
            "<local-command-stdout>Login successful</local-command-stdout>",
        );
        assert!(derive_resume_state(lines.into_iter()).last_turn_closed);
        // A command that failed prints to stderr: the same close.
        let failed = local_command(
            "login",
            "<local-command-stderr>Login interrupted</local-command-stderr>",
        );
        assert!(derive_resume_state(failed.into_iter()).last_turn_closed);
    }

    #[test]
    fn b343_a_transcript_ending_on_plugin_is_a_closed_turn() {
        let lines = local_command(
            "plugin",
            "<local-command-stdout>(no content)</local-command-stdout>",
        );
        assert!(derive_resume_state(lines.into_iter()).last_turn_closed);
    }

    #[test]
    fn b343_a_normal_turn_end_is_still_closed_and_a_real_prompt_after_a_command_is_open() {
        assert!(derive_resume_state([ANSWER, TURN_END].iter().map(|l| l.to_string())).last_turn_closed);
        // A real open turn: the prompt typed after the command, with no answer yet.
        let mut lines = local_command(
            "effort",
            "<local-command-stdout>Set effort level to high</local-command-stdout>",
        );
        lines.push(r#"{"type":"user","timestamp":"2026-10-23T10:02:00.000Z","message":{"role":"user","content":"fix the test"}}"#.to_string());
        assert!(!derive_resume_state(lines.into_iter()).last_turn_closed);
        // A command run mid-turn (the caveat alone) does not close the turn it interrupts.
        let mid = [
            r#"{"type":"user","message":{"role":"user","content":"fix the test"}}"#,
            CAVEAT,
        ];
        assert!(!derive_resume_state(mid.iter().map(|l| l.to_string())).last_turn_closed);
        // A prompt that only QUOTES the tag is a prompt.
        let quoted = r#"{"type":"user","message":{"role":"user","content":"why does <local-command-stdout> show up?"}}"#;
        assert!(!derive_resume_state(std::iter::once(quoted.to_string())).last_turn_closed);
    }

    #[test]
    fn b343_an_immediate_command_run_during_a_turn_leaves_the_turn_open() {
        // `/effort` is `immediate` (2.1.309): typed while a turn runs, its records land mid-turn.
        let mut lines = vec![
            r#"{"type":"user","message":{"role":"user","content":"fix the test"}}"#.to_string(),
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","name":"Bash","input":{}}]}}"#.to_string(),
        ];
        let command = local_command(
            "effort",
            "<local-command-stdout>Set effort level to high</local-command-stdout>",
        );
        lines.extend(command[2..].iter().cloned()); // caveat, command-name, stdout
        assert!(
            !derive_resume_state(lines.clone().into_iter()).last_turn_closed,
            "the command's output does not end the turn it ran inside"
        );
        // The turn's own end still closes it.
        lines.push(TURN_END.to_string());
        assert!(derive_resume_state(lines.into_iter()).last_turn_closed);
    }

    #[test]
    fn b343_the_title_is_the_newest_rename_else_the_newest_ai_title() {
        let ai = |t: &str| format!(r#"{{"type":"ai-title","aiTitle":"{t}","sessionId":"s"}}"#);
        let custom = |t: &str| format!(r#"{{"type":"custom-title","customTitle":"{t}","sessionId":"s"}}"#);
        let state = |lines: Vec<String>| derive_resume_state(lines.into_iter()).ai_title;
        assert_eq!(state(vec![ANSWER.to_string()]), None, "never titled");
        assert_eq!(state(vec![ai("First"), ai("Second")]).as_deref(), Some("Second"));
        assert_eq!(
            state(vec![ai("First"), custom("Renamed"), ai("Later generated")]).as_deref(),
            Some("Renamed"),
            "a rename beats a generated title, even a newer one"
        );
        assert_eq!(
            state(vec![custom("Old name"), custom("New name")]).as_deref(),
            Some("New name")
        );
        assert_eq!(
            state(vec![ai("Kept"), ai("  ")]).as_deref(),
            Some("Kept"),
            "a blank title is none"
        );
    }
}

#[cfg(test)]
mod t1879_resume_rows_tests {
    //! T1879: resume rows titled by a slash command or "log shape not recognized"; the shapes below
    //! are MEASURED, texts neutral.
    use super::{read_first_user_message, resume_stats_from_jsonl, user_prompt_text};

    const MODEL_FIRST: &str = concat!(
        r#"{"type":"user","message":{"role":"user","content":"<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>claude-opus-5</command-args>"}}"#,
        "\n",
        r#"{"type":"user","isMeta":true,"message":{"role":"user","content":"<local-command-stdout>Set model to Opus 5</local-command-stdout>"}}"#,
        "\n",
        // The measured variant without `isMeta`.
        r#"{"type":"user","message":{"role":"user","content":"<local-command-stdout>Set model to Fable 5.1 and saved it</local-command-stdout>"}}"#,
        "\n",
        r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"Fix the booster screen in the pregame flow"},{"type":"image","source":{"type":"base64","data":"AAAA"}}]}}"#,
        "\n",
        r#"{"type":"assistant","message":{"model":"claude-opus-5","content":[{"type":"text","text":"Looking at the pregame screen."}]}}"#,
        "\n",
        r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}"#,
        "\n",
        r#"{"type":"assistant","message":{"model":"claude-opus-5-5","content":[{"type":"tool_use","name":"Read","input":{}},{"type":"text","text":"Fixed: the list now scrolls."}]}}"#,
        "\n",
    );

    /// The measured "unrecognised shape": a session opened and closed with no message at all.
    const EMPTY: &str = concat!(
        r#"{"type":"bridge-session","sessionId":"x","lastSequenceNum":0}"#,
        "\n",
        r#"{"type":"cost-state","sessionId":"x","totalCostUSD":0}"#,
        "\n",
    );

    fn file(text: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("t1879-{}.jsonl", uuid::Uuid::new_v4()));
        std::fs::write(&p, text).unwrap();
        p
    }

    #[test]
    fn a_slash_command_is_not_the_title_the_first_real_prompt_is() {
        let p = file(MODEL_FIRST);
        assert_eq!(
            read_first_user_message(&p),
            "Fix the booster screen in the pregame flow"
        );
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn slash_commands_meta_rows_and_tool_results_are_not_prompts() {
        let rows: Vec<serde_json::Value> = MODEL_FIRST
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(user_prompt_text(&rows[0]), None, "slash command");
        assert_eq!(user_prompt_text(&rows[1]), None, "isMeta");
        assert_eq!(user_prompt_text(&rows[2]), None, "a command's printed output");
        assert!(user_prompt_text(&rows[3]).is_some());
        assert_eq!(user_prompt_text(&rows[5]), None, "tool result");
    }

    #[test]
    fn stats_count_prompts_and_read_the_newest_model_and_message() {
        let (turns, model, last) = resume_stats_from_jsonl(MODEL_FIRST);
        assert_eq!(turns, 1);
        assert_eq!(model.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(last.as_deref(), Some("Fixed: the list now scrolls."));
    }

    #[test]
    fn b491_turn_duration_with_pending_agents_is_closed_for_a_resumed_pane() {
        // the agents a sub-turn waited for died with the process the resumed pane replaces
        assert_eq!(
            super::turn_signal(
                r#"{"type":"system","subtype":"turn_duration","durationMs":41000,"pendingBackgroundAgentCount":2}"#
            ),
            Some(super::TurnSignal::Closed)
        );
        assert_eq!(
            super::turn_signal(
                r#"{"type":"system","subtype":"turn_duration","durationMs":59000,"pendingBackgroundAgentCount":0}"#
            ),
            Some(super::TurnSignal::Closed)
        );
        assert_eq!(
            super::turn_signal(r#"{"type":"system","subtype":"turn_duration","durationMs":59000}"#),
            Some(super::TurnSignal::Closed)
        );
    }

    #[test]
    fn an_empty_session_has_no_title_and_no_stats_never_a_parse_failure() {
        let p = file(EMPTY);
        assert_eq!(read_first_user_message(&p), "");
        let _ = std::fs::remove_file(p);
        assert_eq!(resume_stats_from_jsonl(EMPTY), (0, None, None));
    }
}
