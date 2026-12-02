//! What loaded into the context: the instruction files before start, the start-up loads, and the text of a loaded record.
//! B83: split out of `observability.rs`; every item is re-exported from `crate::observability`.

use super::*;

/// s702 - what a session carries BEFORE its first turn: the CLAUDE.md chain and a custom system
/// prompt, with sizes, so the trace opens with what is already in its head.
///
/// Claude Code loads CLAUDE.md from the cwd UPWARD (each ancestor) plus `~/.claude/CLAUDE.md`; we
/// mirror that walk, since an agent in `projects/<name>` inherits from the repo root too.
pub(crate) fn context_preload_events(
    session_id: &str,
    working_dir: &std::path::Path,
    system_prompt_file: Option<&str>,
    home: Option<std::path::PathBuf>,
    timestamp: i64,
) -> Vec<ObservabilityEvent> {
    let mut out = Vec::new();
    let mut push = |path: std::path::PathBuf, role: &str| {
        if let Ok(meta) = std::fs::metadata(&path) {
            if meta.is_file() {
                out.push(ObservabilityEvent::ContextPreload {
                    session_id: session_id.to_string(),
                    file_path: path.to_string_lossy().to_string(),
                    role: role.to_string(),
                    bytes: Some(meta.len()),
                    turn: 0,
                    timestamp,
                });
            }
        }
    };

    // A custom system prompt REPLACES the default one - the most load-bearing file in the session.
    if let Some(csp) = system_prompt_file.filter(|s| !s.is_empty()) {
        push(std::path::PathBuf::from(csp), "system_prompt");
    }

    // The CLAUDE.md chain: cwd first (most specific), then each ancestor.
    let mut dir = Some(working_dir);
    while let Some(d) = dir {
        push(d.join("CLAUDE.md"), "claude_md");
        dir = d.parent();
    }

    // …and the user-level one, which applies to every session on the machine.
    if let Some(h) = home {
        push(h.join(".claude").join("CLAUDE.md"), "user_claude_md");
    }
    out
}

#[cfg(test)]
mod context_preload_tests {
    use super::{context_preload_events, ObservabilityEvent};

    fn paths(evs: &[ObservabilityEvent]) -> Vec<(String, String, Option<u64>)> {
        evs.iter()
            .filter_map(|e| match e {
                ObservabilityEvent::ContextPreload {
                    file_path,
                    role,
                    bytes,
                    turn,
                    ..
                } => {
                    assert_eq!(*turn, 0, "preloaded context is turn ZERO, by definition");
                    Some((file_path.clone(), role.clone(), *bytes))
                }
                _ => None,
            })
            .collect()
    }

    #[test]
    fn walks_the_claude_md_chain_upward_and_reports_sizes() {
        let root = std::env::temp_dir().join(format!("t-preload-{}", std::process::id()));
        let agent = root.join("projects").join("a1");
        std::fs::create_dir_all(&agent).unwrap();
        std::fs::write(root.join("CLAUDE.md"), "root instructions").unwrap();
        std::fs::write(agent.join("CLAUDE.md"), "agent instructions, longer").unwrap();

        let evs = context_preload_events("s1", &agent, None, None, 1);
        let got = paths(&evs);

        // the agent's own file comes FIRST (most specific), the inherited root file after it
        assert_eq!(got[0].1, "claude_md");
        let first = got[0].0.replace('\\', "/");
        assert!(first.ends_with("a1/CLAUDE.md"), "{got:?}");
        assert_eq!(got[0].2, Some("agent instructions, longer".len() as u64));
        assert!(
            got.iter()
                .any(|(_, _, b)| *b == Some("root instructions".len() as u64)),
            "the inherited root CLAUDE.md must be listed too: {got:?}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_custom_system_prompt_is_listed_first_because_it_replaces_the_default() {
        let root = std::env::temp_dir().join(format!("t-preload-csp-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let csp = root.join("prompt.md");
        std::fs::write(&csp, "custom system prompt").unwrap();

        let evs = context_preload_events("s1", &root, Some(csp.to_str().unwrap()), None, 1);
        let got = paths(&evs);
        assert_eq!(
            got[0].1, "system_prompt",
            "the CSP is the most load-bearing file: {got:?}"
        );
        assert_eq!(got[0].2, Some("custom system prompt".len() as u64));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_missing_file_is_simply_absent_not_a_zero_byte_lie() {
        let nowhere = std::path::Path::new("C:/definitely/not/here/xyz");
        let evs = context_preload_events("s1", nowhere, Some("C:/nope/prompt.md"), None, 1);
        assert!(
            evs.is_empty(),
            "no file → no event; never a phantom entry with 0 bytes"
        );
    }
}

// ---------------------------------------------------------------------------
// s825 — context loads (transcript `attachment` rows). See ObservabilityEvent::ContextLoad.
// ---------------------------------------------------------------------------

/// Families CC attaches once at startup. They are written AFTER the first user line in the
/// JSONL, so during turn 1 they are stamped turn 0 ("before turn 1 — loaded at startup").
pub(super) const STARTUP_LOAD_TYPES: &[&str] = &[
    "instructions",
    "skill_listing",
    "agent_listing_delta",
    "deferred_tools_delta",
    "mcp_instructions_delta",
    "session_context",
    "environment",
    "model",
    "date",
    "remote_session_change",
    "total_tokens_reminder",
    "prompt_snapshot",
];

/// Byte length of a JSON text field CC writes as a string or a list of strings (measured s825:
/// `hook_additional_context.content` is a LIST, one entry per hook; `skill_listing.content` a string).
pub(super) fn json_str_len(v: Option<&serde_json::Value>) -> u64 {
    match v {
        Some(serde_json::Value::String(s)) => s.len() as u64,
        Some(serde_json::Value::Array(parts)) => parts
            .iter()
            .filter_map(|x| x.as_str())
            .map(|s| s.len() as u64)
            .sum(),
        _ => 0,
    }
}

/// T1745 (s832) - the content of ONE transcript record, for the load preview.
///
/// The store keeps sizes, never payloads (a transcript can be 12 MB), so the row carries the
/// record's `uuid` and the text is fetched here, on click. Pure; returns the record's human-readable
/// text: `attachment` content (hook output, instruction files, catalogues) or a message's text blocks.
pub fn record_text_from_transcript(path: &std::path::Path, record_uuid: &str) -> Option<String> {
    use std::io::BufRead;
    if record_uuid.is_empty() {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    for line in std::io::BufReader::new(file).lines().map_while(Result::ok) {
        // Cheap gate before the parse - one string scan beats parsing 1400 records.
        if !line.contains(record_uuid) {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        if v.get("uuid").and_then(|u| u.as_str()) != Some(record_uuid) {
            continue;
        }
        return Some(record_text_from_value(&v));
    }
    None
}

/// Render one parsed transcript record as the text that entered the context.
pub(super) fn record_text_from_value(v: &serde_json::Value) -> String {
    // An attachment row: hook output, instruction files, the catalogues, the prompt snapshot.
    if let Some(a) = v.get("attachment") {
        if let Some(files) = a.get("files").and_then(|f| f.as_array()) {
            let mut out = String::new();
            for f in files {
                let path = f.get("path").and_then(|p| p.as_str()).unwrap_or("?");
                out.push_str(&format!("=== {path} ===\n"));
                if let Some(c) = f.get("content").and_then(|c| c.as_str()) {
                    out.push_str(c);
                }
                out.push_str("\n\n");
            }
            if !out.is_empty() {
                return out;
            }
        }
        for key in ["content", "stdout", "text"] {
            if let Some(c) = a.get(key).and_then(|c| c.as_str()) {
                return c.to_string();
            }
        }
        if let Some(sp) = a.get("systemPrompt").and_then(|c| c.as_array()) {
            return sp
                .iter()
                .filter_map(|x| x.as_str())
                .collect::<Vec<_>>()
                .join("\n");
        }
        return serde_json::to_string_pretty(a).unwrap_or_default();
    }
    // A message row: concatenate its text / tool_result blocks.
    if let Some(content) = v.get("message").and_then(|m| m.get("content")) {
        if let Some(t) = content.as_str() {
            return t.to_string();
        }
        if let Some(blocks) = content.as_array() {
            let mut out = String::new();
            for b in blocks {
                match b.get("type").and_then(|t| t.as_str()) {
                    Some("text") | Some("thinking") => {
                        for key in ["text", "thinking"] {
                            if let Some(t) = b.get(key).and_then(|t| t.as_str()) {
                                out.push_str(t);
                                out.push('\n');
                            }
                        }
                    }
                    Some("tool_result") => match b.get("content") {
                        Some(serde_json::Value::String(c)) => {
                            out.push_str(c);
                            out.push('\n');
                        }
                        // T1838: a result written as blocks (Bash, Agent) - its text parts.
                        Some(serde_json::Value::Array(parts)) => {
                            for p in parts {
                                if let Some(t) = p.get("text").and_then(|t| t.as_str()) {
                                    out.push_str(t);
                                    out.push('\n');
                                }
                            }
                        }
                        _ => {}
                    },
                    // T1838: the agent's own tool input (an Agent prompt, a Write body) re-enters
                    // the context with every later request.
                    Some("tool_use") => {
                        let name = b.get("name").and_then(|n| n.as_str()).unwrap_or("?");
                        let input = b.get("input").cloned().unwrap_or_default();
                        out.push_str(&format!(
                            "[{name} input]\n{}\n",
                            serde_json::to_string_pretty(&input).unwrap_or_default()
                        ));
                    }
                    _ => {}
                }
            }
            if !out.is_empty() {
                return out;
            }
        }
    }
    serde_json::to_string_pretty(v).unwrap_or_default()
}

/// T1745: fetch the full text of one context load, by the transcript record it came from.
/// `Ok(None)` = the record is not in the transcript (or the row has no uuid); the UI says so.
#[tauri::command]
pub async fn get_context_load_text(
    working_dir: String,
    uuid: String,
    record_uuid: String,
) -> Result<Option<String>, String> {
    let path = crate::resume::transcript_path(&working_dir, &uuid)?;
    tauri::async_runtime::spawn_blocking(move || record_text_from_transcript(&path, &record_uuid))
        .await
        .map_err(|e| format!("spawn_blocking join: {e}"))
}

/// s829 - the STARTUP context-load block of a RESUMED session, read from the raw file. Loads ride
/// `attachment` rows, which the parser drops, and a resume tail starts at EOF, so the panel would
/// otherwise guess from today's disk. Only turn-0 loads (`STARTUP_LOAD_TYPES`): a mid-session load's
/// turn cannot be rebuilt without the parser's user-row rules, and a wrong turn is worse than none.
/// Deduplicated by `(label, detail)`, first wins (a file resumed several times has several blocks).
pub fn backfill_startup_loads(session_id: &str, path: &std::path::Path) -> Vec<ObservabilityEvent> {
    use std::io::BufRead;
    let Ok(file) = std::fs::File::open(path) else {
        return Vec::new();
    };
    let mut seen: std::collections::HashSet<(String, String)> = std::collections::HashSet::new();
    let mut out = Vec::new();
    for line in std::io::BufReader::new(file).lines().map_while(Result::ok) {
        for ev in extract_context_load_events(session_id, &line, 1) {
            if let ObservabilityEvent::ContextLoad {
                label, detail, turn, ..
            } = &ev
            {
                if *turn != 0 {
                    continue; // not part of the startup block
                }
                if seen.insert((label.clone(), detail.clone())) {
                    out.push(ev);
                }
            }
        }
    }
    out
}

/// Extract context-load events from ONE raw transcript line. Non-attachment lines yield nothing.
/// `prompt_snapshot` is reported ONCE (turn 1, the startup "system prompt seen by the model");
/// later snapshots are the same cached prefix and would inflate every turn by ~100 kB.
pub fn extract_context_load_events(session_id: &str, line: &str, turn: u32) -> Vec<ObservabilityEvent> {
    let mut events = Vec::new();
    if !line.contains("\"type\":\"attachment\"") {
        return events;
    }
    let Ok(parsed): Result<serde_json::Value, _> = serde_json::from_str(line) else {
        return events;
    };
    if parsed.get("type").and_then(|t| t.as_str()) != Some("attachment") {
        return events;
    }
    let Some(a) = parsed.get("attachment") else {
        return events;
    };
    let kind = a.get("type").and_then(|t| t.as_str()).unwrap_or("");
    let timestamp = now_unix_ms();
    let stamped = if STARTUP_LOAD_TYPES.contains(&kind) && turn <= 1 {
        0
    } else {
        turn
    };
    let record_uuid = parsed
        .get("uuid")
        .and_then(|u| u.as_str())
        .unwrap_or("")
        .to_string();
    let mk = |label: &str, detail: String, bytes: u64| ObservabilityEvent::ContextLoad {
        session_id: session_id.to_string(),
        record_uuid: record_uuid.clone(),
        label: label.to_string(),
        detail,
        bytes,
        turn: stamped,
        timestamp,
    };
    match kind {
        "instructions" => {
            if let Some(files) = a.get("files").and_then(|f| f.as_array()) {
                for f in files {
                    let path = f.get("path").and_then(|p| p.as_str()).unwrap_or("?");
                    let role = f.get("type").and_then(|t| t.as_str()).unwrap_or("");
                    let bytes = json_str_len(f.get("content"));
                    if bytes == 0 {
                        continue;
                    }
                    let detail = if role.is_empty() {
                        path.to_string()
                    } else {
                        format!("{path} | {role}")
                    };
                    events.push(mk("instructions", detail, bytes));
                }
            }
        }
        "hook_additional_context" => {
            let bytes = json_str_len(a.get("content"));
            if bytes > 0 {
                let name = a.get("hookName").and_then(|s| s.as_str()).unwrap_or("hook");
                let ev = a.get("hookEvent").and_then(|s| s.as_str()).unwrap_or("");
                let detail = if ev.is_empty() || ev == name {
                    name.to_string()
                } else {
                    format!("{name} ({ev})")
                };
                events.push(mk("hook", detail, bytes));
            }
        }
        "skill_listing" => {
            let bytes = json_str_len(a.get("content"));
            let n = a
                .get("skillCount")
                .map(|n| {
                    n.as_u64()
                        .map(|x| x.to_string())
                        .unwrap_or_else(|| n.as_str().unwrap_or("").to_string())
                })
                .unwrap_or_default();
            if bytes > 0 {
                let detail = if n.is_empty() {
                    "skill catalogue".to_string()
                } else {
                    format!("{n} skills")
                };
                events.push(mk("skill_listing", detail, bytes));
            }
        }
        "agent_listing_delta" => {
            let bytes: u64 = a
                .get("addedLines")
                .and_then(|l| l.as_array())
                .map(|l| {
                    l.iter()
                        .filter_map(|x| x.as_str())
                        .map(|s| s.len() as u64 + 1)
                        .sum()
                })
                .unwrap_or(0);
            let n = a
                .get("addedTypes")
                .and_then(|t| t.as_array())
                .map(|t| t.len())
                .unwrap_or(0);
            if bytes > 0 {
                events.push(mk("agent_listing", format!("{n} agent types"), bytes));
            }
        }
        "deferred_tools_delta" => {
            let names = a.get("addedNames").and_then(|l| l.as_array());
            let bytes: u64 = names
                .map(|l| {
                    l.iter()
                        .filter_map(|x| x.as_str())
                        .map(|s| s.len() as u64 + 2)
                        .sum()
                })
                .unwrap_or(0);
            let n = names.map(|l| l.len()).unwrap_or(0);
            if bytes > 0 {
                events.push(mk("deferred_tools", format!("{n} deferred tools"), bytes));
            }
        }
        // B795 (measured 2.1.334): `{addedNames: [servers], addedBlocks: ["## <server>\n<instructions>"]}`
        "mcp_instructions_delta" => {
            let bytes = json_str_len(a.get("addedBlocks"));
            let n = a
                .get("addedNames")
                .and_then(|l| l.as_array())
                .map(|l| l.len())
                .unwrap_or(0);
            if bytes > 0 {
                events.push(mk(
                    "mcp_instructions",
                    format!("{n} MCP server instructions"),
                    bytes,
                ));
            }
        }
        "session_context" => {
            let bytes = a.get("context").map(|c| c.to_string().len() as u64).unwrap_or(0);
            if bytes > 0 {
                events.push(mk("session_context", "session context".to_string(), bytes));
            }
        }
        "prompt_snapshot" => {
            if turn > 1 {
                return events;
            }
            let bytes: u64 = a
                .get("systemPrompt")
                .map(|sp| match sp {
                    serde_json::Value::Array(parts) => parts
                        .iter()
                        .filter_map(|x| x.as_str())
                        .map(|s| s.len() as u64)
                        .sum(),
                    serde_json::Value::String(s) => s.len() as u64,
                    _ => 0,
                })
                .unwrap_or(0);
            if bytes > 0 {
                events.push(mk(
                    "prompt_snapshot",
                    "system prompt seen by the model (turn 1 snapshot)".to_string(),
                    bytes,
                ));
            }
        }
        "environment" | "model" | "date" | "remote_session_change" | "total_tokens_reminder" => {
            // Small per-session metadata CC injects; sized as its serialized form.
            let bytes = a.to_string().len() as u64;
            if bytes > 0 {
                events.push(mk(kind, String::new(), bytes));
            }
        }
        _ => {}
    }
    events
}

#[cfg(test)]
mod context_load_tests {
    use super::*;

    fn loads(line: &str, turn: u32) -> Vec<(String, String, u64, u32)> {
        extract_context_load_events("s", line, turn)
            .into_iter()
            .map(|e| match e {
                ObservabilityEvent::ContextLoad {
                    label,
                    detail,
                    bytes,
                    turn,
                    ..
                } => (label, detail, bytes, turn),
                _ => panic!("not a ContextLoad"),
            })
            .collect()
    }

    // s829 - the resume case: the startup block from the RAW file.
    #[test]
    fn the_startup_block_is_backfilled_from_the_raw_transcript_file() {
        let dir = std::env::temp_dir().join(format!("lc-loads-{}", now_unix_ms()));
        std::fs::create_dir_all(&dir).expect("tmp dir");
        let path = dir.join("session.jsonl");
        // Two startup blocks (the file was resumed once) + a per-turn hook load + noise.
        let lines = [
            r#"{"type":"attachment","attachment":{"type":"instructions","files":[{"path":"C:/repo/CLAUDE.md","type":"Project","content":"0123456789"}]}}"#,
            r#"{"type":"attachment","attachment":{"type":"skill_listing","content":"aaaa","skillCount":50}}"#,
            r#"{"type":"user","message":{"role":"user","content":"a prompt"}}"#,
            r#"{"type":"attachment","attachment":{"type":"instructions","files":[{"path":"C:/repo/CLAUDE.md","type":"Project","content":"0123456789"}]}}"#,
            r#"not json at all"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[]}}"#,
        ]
        .join("\n");
        std::fs::write(&path, lines).expect("write fixture");

        let got = backfill_startup_loads("live-session", &path);
        let rows: Vec<(String, String, u32)> = got
            .iter()
            .map(|e| match e {
                ObservabilityEvent::ContextLoad {
                    label, detail, turn, ..
                } => (label.clone(), detail.clone(), *turn),
                _ => panic!("not a ContextLoad"),
            })
            .collect();
        assert_eq!(
            rows,
            vec![
                (
                    "instructions".to_string(),
                    "C:/repo/CLAUDE.md | Project".to_string(),
                    0
                ),
                ("skill_listing".to_string(), "50 skills".to_string(), 0),
            ],
            "the startup block, deduped, stamped turn 0 — and nothing from the unparsable line"
        );
        // The events are appended under the LIVE session id, not the transcript's.
        assert!(matches!(
            &got[0],
            ObservabilityEvent::ContextLoad { session_id, .. } if session_id == "live-session"
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_transcript_backfills_nothing_instead_of_failing() {
        let missing = std::env::temp_dir().join("lc-loads-does-not-exist.jsonl");
        assert!(backfill_startup_loads("s", &missing).is_empty());
    }

    // Shapes are the ones measured on a CC 2.1.263 transcript (s825), trimmed.
    #[test]
    fn instructions_yield_one_row_per_file_stamped_before_turn_1() {
        let line = r#"{"type":"attachment","attachment":{"type":"instructions","files":[{"path":"C:\\repo\\CLAUDE.md","type":"Project","content":"aaaaaaaaaa"},{"path":"C:\\repo\\core.md","type":"Project","content":"bbbbbbbbbbbbbbbbbbbb"},{"path":"C:\\home\\MEMORY.md","type":"AutoMem","content":""}]}}"#;
        let got = loads(line, 1);
        assert_eq!(got.len(), 2, "the empty file is not a load");
        assert_eq!(
            got[0],
            (
                "instructions".into(),
                "C:\\repo\\CLAUDE.md | Project".into(),
                10,
                0
            )
        );
        assert_eq!(got[1].2, 20);
    }

    #[test]
    fn hook_content_written_as_a_list_is_summed() {
        let line = r#"{"type":"attachment","attachment":{"type":"hook_additional_context","content":["line one\n","line two"],"hookName":"SessionStart:startup","toolUseID":"x","hookEvent":"SessionStart"}}"#;
        let got = loads(line, 1);
        assert_eq!(
            got,
            vec![("hook".into(), "SessionStart:startup (SessionStart)".into(), 17, 1)]
        );
    }

    #[test]
    fn hook_context_keeps_its_turn_and_names_the_hook() {
        let line = r#"{"type":"attachment","attachment":{"type":"hook_additional_context","content":"[Current time: 15:28]","hookName":"UserPromptSubmit","toolUseID":"x","hookEvent":"UserPromptSubmit"}}"#;
        let got = loads(line, 3);
        assert_eq!(got, vec![("hook".into(), "UserPromptSubmit".into(), 21, 3)]);
    }

    #[test]
    fn skill_listing_counts_skills_and_agent_listing_sums_lines() {
        let s = r#"{"type":"attachment","attachment":{"type":"skill_listing","content":"- a: x\n- b: y","skillCount":50,"isInitial":true}}"#;
        assert_eq!(
            loads(s, 1),
            vec![("skill_listing".into(), "50 skills".into(), 13, 0)]
        );
        let a = r#"{"type":"attachment","attachment":{"type":"agent_listing_delta","addedTypes":["claude","Explore"],"addedLines":["- claude: c","- Explore: e"]}}"#;
        assert_eq!(
            loads(a, 1),
            vec![("agent_listing".into(), "2 agent types".into(), 25, 0)]
        );
    }

    #[test]
    fn b795_mcp_instructions_are_a_context_load() {
        let m = r###"{"type":"attachment","attachment":{"type":"mcp_instructions_delta","addedNames":["docs","mail"],"addedBlocks":["## docs\nabc","## mail\nde"],"removedNames":[]}}"###;
        assert_eq!(
            loads(m, 1),
            vec![(
                "mcp_instructions".into(),
                "2 MCP server instructions".into(),
                21,
                0
            )]
        );
    }

    #[test]
    fn prompt_snapshot_is_reported_once_at_startup_only() {
        let line =
            r#"{"type":"attachment","attachment":{"type":"prompt_snapshot","systemPrompt":["abc","defg"]}}"#;
        assert_eq!(
            loads(line, 1),
            vec![(
                "prompt_snapshot".into(),
                "system prompt seen by the model (turn 1 snapshot)".into(),
                7,
                0
            )]
        );
        assert!(
            loads(line, 2).is_empty(),
            "later snapshots are the cached prefix, not new context"
        );
    }

    // --- s836 point M: a filesystem NOTE is not context the model was given to think with ----

    #[test]
    fn a_file_changed_on_disk_reminder_is_its_own_ledger_kind() {
        // MEASURED (CC 2.1.270): the note rides a `<system-reminder>` opening with "Note: <path>
        // changed on disk since you last read it. That's usually deliberate, ...".
        let line = r#"{"type":"user","uuid":"rec-9","message":{"role":"user","content":[{"type":"text","text":"<system-reminder>\nNote: /tmp/lorem/card.md changed on disk since you last read it. That's usually deliberate, so take it as the current state.\n</system-reminder>"}]}}"#;
        let events = extract_injected_events("s1", line, 3);
        assert_eq!(events.len(), 1);
        match &events[0] {
            ObservabilityEvent::Injected { label, bytes, .. } => {
                assert_eq!(label, "system-notification");
                assert!(*bytes > 0);
            }
            other => panic!("expected an injected row, got {other:?}"),
        }
    }

    #[test]
    fn an_ordinary_system_reminder_keeps_its_own_kind() {
        let line = r#"{"type":"user","uuid":"rec-10","message":{"role":"user","content":[{"type":"text","text":"<system-reminder>do the thing</system-reminder>"}]}}"#;
        match &extract_injected_events("s1", line, 3)[0] {
            ObservabilityEvent::Injected { label, .. } => assert_eq!(label, "system-reminder"),
            other => panic!("expected an injected row, got {other:?}"),
        }
    }

    #[test]
    fn the_note_is_recognised_by_its_measured_wording_only() {
        assert!(is_file_change_note(
            "Note: /tmp/x.md changed on disk since you last read it."
        ));
        assert!(!is_file_change_note("the file changed"));
        assert!(!is_file_change_note(
            "<system-reminder>anything else</system-reminder>"
        ));
    }

    // --- T1745 (s832): the content preview (card § 4) ----------------------------------------

    fn write_transcript(tag: &str, lines: &[&str]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("t1745-{}-{tag}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.jsonl");
        std::fs::write(&path, lines.join("\n")).unwrap();
        path
    }

    #[test]
    fn the_preview_returns_the_hooks_own_text_for_a_planted_attachment() {
        // Real `hook_additional_context` shape.
        let line = r#"{"type":"attachment","uuid":"rec-1","attachment":{"type":"hook_additional_context","hookName":"SessionStart","hookEvent":"SessionStart","content":"HOOK SAYS: boot checks green"}}"#;
        let path = write_transcript("hook", &[line]);
        let got = record_text_from_transcript(&path, "rec-1");
        assert_eq!(got.as_deref(), Some("HOOK SAYS: boot checks green"));
    }

    #[test]
    fn the_preview_joins_the_instruction_files_with_their_paths() {
        let line = r#"{"type":"attachment","uuid":"rec-2","attachment":{"type":"instructions","files":[{"path":"/x/CLAUDE.md","type":"project","content":"BODY-A"},{"path":"/y/CLAUDE.md","type":"user","content":"BODY-B"}]}}"#;
        let path = write_transcript("instr", &[line]);
        let got = record_text_from_transcript(&path, "rec-2").unwrap();
        assert!(got.contains("/x/CLAUDE.md"), "names the file it came from");
        assert!(got.contains("BODY-A") && got.contains("BODY-B"));
    }

    #[test]
    fn the_preview_returns_the_text_of_an_injected_user_record() {
        let line = r#"{"type":"user","uuid":"rec-3","isMeta":true,"message":{"role":"user","content":[{"type":"text","text":"<system-reminder>do the thing</system-reminder>"}]}}"#;
        let path = write_transcript("inject", &[line]);
        let got = record_text_from_transcript(&path, "rec-3").unwrap();
        assert!(got.contains("do the thing"));
    }

    #[test]
    fn a_missing_or_empty_record_uuid_yields_nothing_rather_than_an_empty_drawer() {
        let line = r#"{"type":"attachment","uuid":"rec-1","attachment":{"type":"hook_additional_context","content":"x"}}"#;
        let path = write_transcript("missing", &[line]);
        assert!(record_text_from_transcript(&path, "nope").is_none());
        assert!(record_text_from_transcript(&path, "").is_none());
    }

    #[test]
    fn a_context_load_carries_the_record_it_came_from_so_it_can_be_previewed() {
        let line = r#"{"type":"attachment","uuid":"rec-9","attachment":{"type":"hook_additional_context","hookName":"SessionStart","content":"hello"}}"#;
        let evs = extract_context_load_events("s1", line, 1);
        assert_eq!(evs.len(), 1);
        match &evs[0] {
            ObservabilityEvent::ContextLoad { record_uuid, .. } => assert_eq!(record_uuid, "rec-9"),
            other => panic!("expected ContextLoad, got {other:?}"),
        }
    }

    #[test]
    fn non_attachment_and_unknown_attachment_lines_yield_nothing() {
        assert!(loads(
            r#"{"type":"user","message":{"role":"user","content":"attachment"}}"#,
            1
        )
        .is_empty());
        assert!(loads(
            r#"{"type":"attachment","attachment":{"type":"hook_success","stdout":"..."}}"#,
            1
        )
        .is_empty());
        assert!(loads("not json", 1).is_empty());
    }
}
