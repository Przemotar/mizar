//! Events extracted from one stream-json line: skills, injected context, context growth, file reads, tools and their results.
//! B83: split out of `observability.rs`; every item is re-exported from `crate::observability`.

use super::*;

/// s811: resolve + stat the SKILL.md a Skill invocation will inject: project skills
/// (`<cwd>/.claude/skills/<name>/SKILL.md`) win over `~/.claude/skills/...`; `plugin:skill` -> None.
pub(super) fn stat_skill_md(skill_name: &str, cwd: Option<&std::path::Path>) -> Option<u64> {
    if skill_name.is_empty() || skill_name.contains(':') {
        return None;
    }
    let rel = format!(".claude/skills/{skill_name}/SKILL.md");
    if let Some(cwd) = cwd {
        if let Ok(m) = std::fs::metadata(cwd.join(&rel)) {
            return Some(m.len());
        }
    }
    dirs::home_dir()
        .and_then(|h| std::fs::metadata(h.join(&rel)).ok())
        .map(|m| m.len())
}

/// Skill `tool_use` blocks in a stream-json line (possibly >1 per line); invalid JSON is ignored.
///   {"message":{"content":[{"type":"tool_use","id":"toolu_...","name":"Skill","input":{"skill":"...","args":"..."}}]}}
pub fn extract_skill_events(
    session_id: &str,
    line: &str,
    turn: u32,
    cwd: Option<&std::path::Path>,
) -> Vec<ObservabilityEvent> {
    let mut events = Vec::new();
    // Fast bailout - most lines do NOT carry a Skill tool_use
    if !line.contains("\"name\":\"Skill\"") {
        return events;
    }
    let Ok(parsed): Result<serde_json::Value, _> = serde_json::from_str(line) else {
        return events;
    };
    let Some(content) = parsed
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_array())
    else {
        return events;
    };
    let timestamp = now_unix_ms();
    for block in content {
        if block.get("type").and_then(|t| t.as_str()) != Some("tool_use") {
            continue;
        }
        if block.get("name").and_then(|n| n.as_str()) != Some("Skill") {
            continue;
        }
        let Some(tool_use_id) = block.get("id").and_then(|i| i.as_str()) else {
            continue;
        };
        let input = block.get("input");
        let skill_name = input
            .and_then(|i| i.get("skill"))
            .and_then(|s| s.as_str())
            .unwrap_or("")
            .to_string();
        let args = input
            .and_then(|i| i.get("args"))
            .and_then(|a| a.as_str())
            .unwrap_or("")
            .to_string();
        let bytes = stat_skill_md(&skill_name, cwd);
        events.push(ObservabilityEvent::Skill {
            session_id: session_id.to_string(),
            tool_use_id: tool_use_id.to_string(),
            skill_name,
            args,
            bytes,
            turn,
            timestamp,
        });
    }
    events
}

/// s836 point M - is this reminder the "a file you read changed on disk" NOTE? MEASURED (CC 2.1.270):
/// an `edited_text_file` attachment rendered as
/// `<system-reminder>\nNote: <abs path> changed on disk since you last read it. ...`.
/// A filesystem notification, not reasoning input, so it gets its own ledger kind.
pub(crate) fn is_file_change_note(text: &str) -> bool {
    text.contains("changed on disk since you last read it")
}

/// s811: INJECTED user-role content (`isMeta:true`, or a `<system-reminder>` block) as an
/// [`ObservabilityEvent::Injected`] with its size - "what else goes into the model".
pub fn extract_injected_events(session_id: &str, line: &str, turn: u32) -> Vec<ObservabilityEvent> {
    // Fast bailout — both markers are rare relative to line volume.
    let has_meta = line.contains("\"isMeta\":true");
    let has_reminder = line.contains("<system-reminder>");
    if !has_meta && !has_reminder {
        return Vec::new();
    }
    let Ok(parsed): Result<serde_json::Value, _> = serde_json::from_str(line) else {
        return Vec::new();
    };
    // Only user-role lines carry injections; an assistant line quoting the marker must not count.
    let role = parsed
        .get("message")
        .and_then(|m| m.get("role"))
        .and_then(|r| r.as_str())
        .unwrap_or("");
    if role != "user" {
        return Vec::new();
    }
    let is_meta = parsed.get("isMeta").and_then(|b| b.as_bool()).unwrap_or(false);
    let Some(content) = parsed.get("message").and_then(|m| m.get("content")) else {
        return Vec::new();
    };
    let mut bytes: u64 = 0;
    let mut saw_reminder = false;
    let mut saw_file_note = false;
    let mut count_text = |t: &str| {
        if t.contains("<system-reminder>") {
            saw_reminder = true;
        }
        if is_file_change_note(t) {
            saw_file_note = true;
        }
        bytes += t.len() as u64;
    };
    match content {
        serde_json::Value::String(s) => count_text(s),
        serde_json::Value::Array(blocks) => {
            for b in blocks {
                if b.get("type").and_then(|t| t.as_str()) == Some("text") {
                    if let Some(t) = b.get("text").and_then(|t| t.as_str()) {
                        count_text(t);
                    }
                }
            }
        }
        _ => {}
    }
    if !is_meta && !saw_reminder {
        return Vec::new();
    }
    if bytes == 0 {
        return Vec::new();
    }
    vec![ObservabilityEvent::Injected {
        session_id: session_id.to_string(),
        record_uuid: parsed
            .get("uuid")
            .and_then(|u| u.as_str())
            .unwrap_or("")
            .to_string(),
        label: if saw_file_note {
            "system-notification"
        } else if saw_reminder {
            "system-reminder"
        } else {
            "injected-context"
        }
        .to_string(),
        bytes,
        turn,
        timestamp: now_unix_ms(),
    }]
}

/// s811: an assistant line's `usage` as [`ObservabilityEvent::ContextGrowth`] - the MEASURED fresh
/// growth (`input_tokens + cache_creation_input_tokens`), one per message; the panel sums per turn.
pub fn extract_context_growth_events(session_id: &str, line: &str, turn: u32) -> Vec<ObservabilityEvent> {
    // Fast bailout — only assistant messages carry usage.
    if !line.contains("\"cache_creation_input_tokens\"") {
        return Vec::new();
    }
    let Ok(parsed): Result<serde_json::Value, _> = serde_json::from_str(line) else {
        return Vec::new();
    };
    let Some(usage) = parsed.get("message").and_then(|m| m.get("usage")) else {
        return Vec::new();
    };
    let num = |key: &str| usage.get(key).and_then(|v| v.as_u64()).unwrap_or(0);
    let tier = |key: &str| {
        usage
            .get("cache_creation")
            .and_then(|c| c.get(key))
            .and_then(|v| v.as_u64())
            .unwrap_or(0)
    };
    let fresh = num("input_tokens") + num("cache_creation_input_tokens");
    if fresh == 0 {
        return Vec::new();
    }
    // T1745: every content-block record of one API call repeats `message.id` and the usage, so this
    // deduplicates the event.
    let api_call_id = parsed
        .get("message")
        .and_then(|m| m.get("id"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    vec![ObservabilityEvent::ContextGrowth {
        session_id: session_id.to_string(),
        fresh_tokens: fresh,
        cache_creation_tokens: num("cache_creation_input_tokens"),
        cache_creation_5m: tier("ephemeral_5m_input_tokens"),
        cache_creation_1h: tier("ephemeral_1h_input_tokens"),
        cache_read_tokens: num("cache_read_input_tokens"),
        input_tokens: num("input_tokens"),
        output_tokens: num("output_tokens"),
        api_call_id,
        turn,
        timestamp: now_unix_ms(),
    }]
}

/// Read `tool_use` blocks (and file-reading Bash calls) as FileRead events.
///   {"message":{"content":[{"type":"tool_use","id":"toolu_...","name":"Read","input":{"file_path":"...","offset":N,"limit":N}}]}}
pub fn extract_file_read_events(session_id: &str, line: &str, turn: u32) -> Vec<ObservabilityEvent> {
    let mut events = Vec::new();
    // s841 point 7: a Bash call that reads files is a file read too, so the Trace agrees with the
    // terminal about what went into the context.
    if !line.contains("\"name\":\"Read\"") && !line.contains("\"name\":\"Bash\"") {
        return events;
    }
    let Ok(parsed): Result<serde_json::Value, _> = serde_json::from_str(line) else {
        return events;
    };
    let Some(content) = parsed
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_array())
    else {
        return events;
    };
    let timestamp = now_unix_ms();
    for block in content {
        if block.get("type").and_then(|t| t.as_str()) != Some("tool_use") {
            continue;
        }
        let tool = block.get("name").and_then(|n| n.as_str()).unwrap_or("");
        if tool == "Bash" {
            events.extend(bash_read_events(session_id, block, turn, timestamp));
            continue;
        }
        if tool != "Read" {
            continue;
        }
        let Some(tool_use_id) = block.get("id").and_then(|i| i.as_str()) else {
            continue;
        };
        let input = block.get("input");
        let file_path = input
            .and_then(|i| i.get("file_path"))
            .and_then(|p| p.as_str())
            .unwrap_or("")
            .to_string();
        let offset = input.and_then(|i| i.get("offset")).and_then(|o| o.as_u64());
        let limit = input.and_then(|i| i.get("limit")).and_then(|l| l.as_u64());
        let pages = input
            .and_then(|i| i.get("pages"))
            .and_then(|p| p.as_str())
            .map(|s| s.to_string());
        // s702: carry the file's SIZE, stat-ed at capture time while the path is valid.
        let bytes = size_on_disk(&file_path);
        events.push(ObservabilityEvent::FileRead {
            session_id: session_id.to_string(),
            tool_use_id: tool_use_id.to_string(),
            file_path,
            offset,
            limit,
            pages,
            scope: None,
            bytes,
            turn,
            timestamp,
        });
    }
    events
}

/// The size of a file a tool call names. B900: a network path is not asked for: the call may still
/// wait for the user's permission, and the question alone signs Windows in to that server (B273).
fn size_on_disk(path: &str) -> Option<u64> {
    if crate::path::is_remote_path(path) {
        return None;
    }
    std::fs::metadata(path).ok().map(|m| m.len())
}

/// s841 point 7 - the FileRead events hidden inside ONE Bash `tool_use` block (recogniser:
/// `crate::bash_reads`). An unreadable command yields NOTHING and stays a "Ran" row: a fabricated
/// read is worse than a missing one.
pub(super) fn bash_read_events(
    session_id: &str,
    block: &serde_json::Value,
    turn: u32,
    timestamp: i64,
) -> Vec<ObservabilityEvent> {
    let Some(tool_use_id) = block.get("id").and_then(|i| i.as_str()) else {
        return Vec::new();
    };
    let Some(command) = block
        .get("input")
        .and_then(|i| i.get("command"))
        .and_then(|c| c.as_str())
    else {
        return Vec::new();
    };
    crate::bash_reads::parse_bash_reads(command)
        .into_iter()
        .map(|read| {
            let (offset, limit) = read.scope.offset_limit();
            // Stat-ed while the path is valid; a partial read still reports the whole file's size
            // (the scope says it was partial).
            let bytes = size_on_disk(&read.path);
            ObservabilityEvent::FileRead {
                session_id: session_id.to_string(),
                tool_use_id: tool_use_id.to_string(),
                file_path: read.path,
                offset,
                limit,
                pages: None,
                scope: Some(read.scope.label()),
                bytes,
                turn,
                timestamp,
            }
        })
        .collect()
}

/// Tool names captured by dedicated extractors, excluded from [`extract_tool_events`].
pub(super) const DEDICATED_TOOL_NAMES: &[&str] = &["Skill", "Read"];

/// Every other `tool_use` block as a generic [`ObservabilityEvent::Tool`] with a one-line summary,
/// so each tool_use yields exactly one event. Unknown tools get an empty `summary`.
pub fn extract_tool_events(session_id: &str, line: &str, turn: u32) -> Vec<ObservabilityEvent> {
    let mut events = Vec::new();
    // Fast bailout — line must contain a tool_use block at all.
    if !line.contains("\"type\":\"tool_use\"") {
        return events;
    }
    let Ok(parsed): Result<serde_json::Value, _> = serde_json::from_str(line) else {
        return events;
    };
    let Some(content) = parsed
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_array())
    else {
        return events;
    };
    let timestamp = now_unix_ms();
    for block in content {
        if block.get("type").and_then(|t| t.as_str()) != Some("tool_use") {
            continue;
        }
        let Some(tool_name) = block.get("name").and_then(|n| n.as_str()) else {
            continue;
        };
        if DEDICATED_TOOL_NAMES.contains(&tool_name) {
            continue;
        }
        let Some(tool_use_id) = block.get("id").and_then(|i| i.as_str()) else {
            continue;
        };
        let summary = summarize_tool_input(tool_name, block.get("input"));
        events.push(ObservabilityEvent::Tool {
            session_id: session_id.to_string(),
            tool_use_id: tool_use_id.to_string(),
            tool_name: tool_name.to_string(),
            summary,
            turn,
            timestamp,
        });
    }
    events
}

/// s811: one [`ObservabilityEvent::ToolResult`] per `tool_result` block. Size = UTF-8 bytes of the
/// TEXT the model receives (string, or concatenated `text` parts), not the JSON envelope.
pub fn extract_tool_result_events(session_id: &str, line: &str, turn: u32) -> Vec<ObservabilityEvent> {
    let mut events = Vec::new();
    // Fast bailout — most lines carry no tool_result.
    if !line.contains("\"type\":\"tool_result\"") {
        return events;
    }
    let Ok(parsed): Result<serde_json::Value, _> = serde_json::from_str(line) else {
        return events;
    };
    let Some(content) = parsed
        .get("message")
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_array())
    else {
        return events;
    };
    let timestamp = now_unix_ms();
    for block in content {
        if block.get("type").and_then(|t| t.as_str()) != Some("tool_result") {
            continue;
        }
        let Some(tool_use_id) = block.get("tool_use_id").and_then(|i| i.as_str()) else {
            continue;
        };
        let bytes = match block.get("content") {
            Some(serde_json::Value::String(s)) => s.len() as u64,
            Some(serde_json::Value::Array(parts)) => parts
                .iter()
                .map(|p| {
                    p.get("text")
                        .and_then(|t| t.as_str())
                        .map(|s| s.len() as u64)
                        // Non-text part (image): its serialized size, rather than a silent zero.
                        .unwrap_or_else(|| p.to_string().len() as u64)
                })
                .sum(),
            Some(other) => other.to_string().len() as u64,
            None => 0,
        };
        let is_error = block.get("is_error").and_then(|e| e.as_bool()).unwrap_or(false);
        events.push(ObservabilityEvent::ToolResult {
            session_id: session_id.to_string(),
            tool_use_id: tool_use_id.to_string(),
            bytes,
            is_error,
            turn,
            timestamp,
        });
    }
    events
}

/// One-line summary of a tool's input: the salient field per known tool, else the first short string.
pub(super) fn summarize_tool_input(tool_name: &str, input: Option<&serde_json::Value>) -> String {
    let Some(input) = input else {
        return String::new();
    };
    let str_field = |key: &str| input.get(key).and_then(|v| v.as_str()).map(|s| s.to_string());
    let summary = match tool_name {
        "Edit" | "Write" | "NotebookEdit" => str_field("file_path"),
        "Bash" => str_field("command").or_else(|| str_field("description")),
        "Grep" => str_field("pattern"),
        "Glob" => str_field("pattern"),
        "WebFetch" => str_field("url"),
        "WebSearch" => str_field("query"),
        "Task" | "Agent" => str_field("description").or_else(|| str_field("subagent_type")),
        "TodoWrite" => Some("todos updated".to_string()),
        _ => None,
    };
    summary
        .or_else(|| {
            // Generic fallback: first short string value in the input object.
            input.as_object().and_then(|obj| {
                obj.values()
                    .find_map(|v| v.as_str().filter(|s| s.len() <= 200).map(|s| s.to_string()))
            })
        })
        .map(|s| {
            // Collapse newlines + clamp length for a clean one-liner.
            let one_line = s.replace(['\n', '\r'], " ");
            if one_line.chars().count() > 200 {
                let truncated: String = one_line.chars().take(200).collect();
                format!("{truncated}…")
            } else {
                one_line
            }
        })
        .unwrap_or_default()
}

/// An [`ObservabilityEvent`] from one decoded `tool_use` block (the transcript-backfill path),
/// mirroring the live `extract_*` functions without touching the live path.
pub fn event_from_tool_block(
    session_id: &str,
    tool_name: &str,
    tool_use_id: &str,
    tool_input: Option<&serde_json::Value>,
    turn: u32,
    timestamp: i64,
    cwd: Option<&std::path::Path>,
) -> ObservabilityEvent {
    match tool_name {
        "Skill" => {
            let skill_name = tool_input
                .and_then(|i| i.get("skill"))
                .and_then(|s| s.as_str())
                .unwrap_or("")
                .to_string();
            let bytes = stat_skill_md(&skill_name, cwd);
            ObservabilityEvent::Skill {
                session_id: session_id.to_string(),
                tool_use_id: tool_use_id.to_string(),
                skill_name,
                args: tool_input
                    .and_then(|i| i.get("args"))
                    .and_then(|a| a.as_str())
                    .unwrap_or("")
                    .to_string(),
                bytes,
                turn,
                timestamp,
            }
        }
        "Read" => {
            let file_path = tool_input
                .and_then(|i| i.get("file_path"))
                .and_then(|p| p.as_str())
                .unwrap_or("")
                .to_string();
            // s702: stat at capture time.
            let bytes = size_on_disk(&file_path);
            ObservabilityEvent::FileRead {
                session_id: session_id.to_string(),
                tool_use_id: tool_use_id.to_string(),
                file_path,
                offset: tool_input.and_then(|i| i.get("offset")).and_then(|o| o.as_u64()),
                limit: tool_input.and_then(|i| i.get("limit")).and_then(|l| l.as_u64()),
                pages: tool_input
                    .and_then(|i| i.get("pages"))
                    .and_then(|p| p.as_str())
                    .map(|s| s.to_string()),
                scope: None,
                bytes,
                turn,
                timestamp,
            }
        }
        other => ObservabilityEvent::Tool {
            session_id: session_id.to_string(),
            tool_use_id: tool_use_id.to_string(),
            tool_name: other.to_string(),
            summary: summarize_tool_input(other, tool_input),
            turn,
            timestamp,
        },
    }
}

#[cfg(test)]
mod size_tests {
    /// B900: a tool call that names a server is not followed there.
    #[test]
    fn b900_a_network_path_is_never_asked_for_its_size() {
        let here = std::env::temp_dir().join(format!("lc-b900-size-{}", uuid::Uuid::new_v4()));
        std::fs::write(&here, "abc").unwrap();
        assert_eq!(super::size_on_disk(here.to_str().unwrap()), Some(3));
        std::fs::remove_file(&here).unwrap();
        let t0 = std::time::Instant::now();
        assert_eq!(super::size_on_disk("//host.invalid/s/a.txt"), None);
        assert!(t0.elapsed() < std::time::Duration::from_millis(100));
    }
}
