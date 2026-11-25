//! T1888 (s852) — the Debug usage view and the Context panel for a SUBAGENT.
//!
//! A subagent's transcript (`<parent>/subagents/agent-<id>.jsonl`) has the same record shape as a
//! session's, so the session pane's own parser is reused unchanged: `resume::parse_transcript_lines`
//! → `observability::backfill_events_from_messages` (+ the start-up loads from the raw file). The
//! events come back keyed `subagent:<agent_id>`, the id the subagent viewer's conversation already
//! renders under, so the per-row usage column reads them with no special case.
//!
//! What a session pane does not need and a worker does is the answer to "what fills this context":
//! [`SubagentContextBreakdown`], computed from the raw lines. Every figure is either measured
//! (API usage records, character counts) or explicitly an estimate; a figure the transcript does not
//! carry is `None` and renders as "unknown", never as 0.

use serde::Serialize;
use std::path::Path;

use crate::observability::{backfill_events_from_messages, backfill_startup_loads, ObservabilityEvent};

/// One API call's context size: input + cache read + cache write of its `usage` record.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ContextPoint {
    pub ts_ms: Option<u64>,
    pub context: u64,
}

/// Tool results that entered the context, per tool name, as text characters.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ToolResultShare {
    pub tool: String,
    pub chars: u64,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct SubagentContextBreakdown {
    /// Distinct API calls (assistant `message.id`s that carry a `usage` record).
    pub api_calls: u32,
    /// The last call's context. `None` before the first call.
    pub current: Option<u64>,
    pub peak: Option<u64>,
    /// The FIRST call's context: system prompt + tool definitions + instruction files + the brief.
    pub start: Option<u64>,
    /// Σ cache_creation_input_tokens over the distinct calls.
    pub cache_writes: u64,
    /// Σ output_tokens over the distinct calls (measured).
    pub output_tokens: u64,
    /// The agent's own output, as characters: prose, thinking, tool-call inputs (edit payloads,
    /// commands). `thinking_chars` is `None` when thinking blocks exist but carry no text.
    pub text_chars: u64,
    pub thinking_chars: Option<u64>,
    pub tool_input_chars: u64,
    /// Heaviest first.
    pub tool_results: Vec<ToolResultShare>,
    pub tool_result_chars: u64,
    pub images: u32,
    /// Estimate from the image dimensions (the transcript carries no per-image token count).
    /// `None` when there are images and none of them could be sized.
    pub image_tokens_est: Option<u64>,
    /// Images whose size could not be read (not counted in the estimate).
    pub images_unsized: u32,
    /// The dispatch brief (the first user message), characters.
    pub brief_chars: Option<u64>,
    /// Context size per API call, oldest first.
    pub growth: Vec<ContextPoint>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SubagentObservability {
    /// `subagent:<agent_id>` — the key the events are stamped with.
    pub session_key: String,
    pub events: Vec<ObservabilityEvent>,
    pub context: SubagentContextBreakdown,
}

pub fn session_key(agent_id: &str) -> String {
    format!("subagent:{agent_id}")
}

#[tauri::command]
pub async fn subagent_observability(
    parent_session_id: String,
    agent_id: String,
) -> Result<SubagentObservability, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = dirs::home_dir().ok_or_else(|| "no home dir".to_string())?;
        subagent_observability_in_root(
            &home.join(".claude").join("projects"),
            &parent_session_id,
            &agent_id,
        )
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

/// The IO seam for [`subagent_observability`] — tests point it at a fixture tree.
pub fn subagent_observability_in_root(
    projects_root: &Path,
    parent_session_id: &str,
    agent_id: &str,
) -> Result<SubagentObservability, String> {
    let (jsonl, worktree) =
        crate::subagent::subagent_jsonl_in_root(projects_root, parent_session_id, agent_id)?;
    let content = std::fs::read_to_string(&jsonl).map_err(|e| format!("read {jsonl:?}: {e}"))?;
    let key = session_key(agent_id);
    let messages = crate::resume::parse_transcript_lines(content.lines().map(|l| Ok(l.to_string())))?;
    let cwd = worktree.as_deref().map(Path::new);
    let mut events = backfill_events_from_messages(&key, &messages, cwd).events;
    events.extend(backfill_startup_loads(&key, &jsonl));
    Ok(SubagentObservability {
        session_key: key,
        events,
        context: context_breakdown(&content),
    })
}

fn u(v: &serde_json::Value, k: &str) -> u64 {
    v.get(k).and_then(|x| x.as_u64()).unwrap_or(0)
}

/// Pure: the breakdown of one transcript's content. Tolerates a truncated last line (a live
/// transcript is being appended to).
pub fn context_breakdown(content: &str) -> SubagentContextBreakdown {
    use std::collections::HashMap;
    let mut out = SubagentContextBreakdown::default();
    // message.id -> index into `calls`; a call's usage repeats on every content line it streamed.
    let mut call_idx: HashMap<String, usize> = HashMap::new();
    let mut calls: Vec<(Option<u64>, u64, u64, u64)> = Vec::new(); // ts, context, cache write, output
    let mut tool_names: HashMap<String, String> = HashMap::new();
    let mut per_tool: HashMap<String, (u64, u32)> = HashMap::new();
    let mut thinking_blocks = 0u32;
    let mut thinking_chars = 0u64;
    let mut image_tokens = 0u64;
    let mut first_user = true;
    let mut count_image = |img: &serde_json::Value, out: &mut SubagentContextBreakdown| {
        out.images += 1;
        match image_size(img).map(|(w, h)| image_tokens_estimate(w, h)) {
            Some(t) => image_tokens += t,
            None => out.images_unsized += 1,
        }
    };
    for line in content.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
            continue;
        };
        let Some(msg) = v.get("message") else { continue };
        let ts = v
            .get("timestamp")
            .and_then(|t| t.as_str())
            .and_then(crate::observability::parse_iso_to_millis)
            .map(|ms| ms.max(0) as u64);
        match v.get("type").and_then(|t| t.as_str()) {
            Some("assistant") => {
                if let (Some(id), Some(us)) = (msg.get("id").and_then(|i| i.as_str()), msg.get("usage")) {
                    let ctx = u(us, "input_tokens")
                        + u(us, "cache_read_input_tokens")
                        + u(us, "cache_creation_input_tokens");
                    let row = (
                        ts,
                        ctx,
                        u(us, "cache_creation_input_tokens"),
                        u(us, "output_tokens"),
                    );
                    match call_idx.get(id) {
                        Some(&i) => calls[i] = (calls[i].0.or(ts), row.1, row.2, row.3),
                        None => {
                            call_idx.insert(id.to_string(), calls.len());
                            calls.push(row);
                        }
                    }
                }
                for b in msg
                    .get("content")
                    .and_then(|c| c.as_array())
                    .into_iter()
                    .flatten()
                {
                    match b.get("type").and_then(|t| t.as_str()) {
                        Some("text") => out.text_chars += str_chars(b.get("text")),
                        Some("thinking") => {
                            thinking_blocks += 1;
                            thinking_chars += str_chars(b.get("thinking"));
                        }
                        Some("tool_use") => {
                            if let (Some(id), Some(name)) = (
                                b.get("id").and_then(|x| x.as_str()),
                                b.get("name").and_then(|x| x.as_str()),
                            ) {
                                tool_names.insert(id.to_string(), name.to_string());
                            }
                            if let Some(input) = b.get("input") {
                                out.tool_input_chars += input.to_string().chars().count() as u64;
                            }
                        }
                        _ => {}
                    }
                }
            }
            Some("user") => match msg.get("content") {
                Some(serde_json::Value::String(s)) if first_user => {
                    first_user = false;
                    out.brief_chars = Some(s.chars().count() as u64);
                }
                Some(serde_json::Value::Array(blocks)) => {
                    let mut own_text: Option<u64> = None;
                    for b in blocks {
                        match b.get("type").and_then(|t| t.as_str()) {
                            Some("tool_result") => {
                                let name = b
                                    .get("tool_use_id")
                                    .and_then(|x| x.as_str())
                                    .and_then(|id| tool_names.get(id).cloned())
                                    .unwrap_or_else(|| "unknown tool".to_string());
                                let mut chars = 0u64;
                                match b.get("content") {
                                    Some(serde_json::Value::String(s)) => chars += s.chars().count() as u64,
                                    Some(serde_json::Value::Array(items)) => {
                                        for it in items {
                                            match it.get("type").and_then(|t| t.as_str()) {
                                                Some("text") => chars += str_chars(it.get("text")),
                                                Some("image") => count_image(it, &mut out),
                                                _ => {}
                                            }
                                        }
                                    }
                                    _ => {}
                                }
                                let e = per_tool.entry(name).or_insert((0, 0));
                                e.0 += chars;
                                e.1 += 1;
                                out.tool_result_chars += chars;
                            }
                            Some("image") => count_image(b, &mut out),
                            Some("text") => *own_text.get_or_insert(0) += str_chars(b.get("text")),
                            _ => {}
                        }
                    }
                    if std::mem::take(&mut first_user) {
                        out.brief_chars = own_text;
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    out.api_calls = calls.len() as u32;
    out.current = calls.last().map(|c| c.1);
    out.peak = calls.iter().map(|c| c.1).max();
    out.start = calls.first().map(|c| c.1);
    out.cache_writes = calls.iter().map(|c| c.2).sum();
    out.output_tokens = calls.iter().map(|c| c.3).sum();
    out.growth = calls
        .iter()
        .map(|c| ContextPoint {
            ts_ms: c.0,
            context: c.1,
        })
        .collect();
    out.thinking_chars = if thinking_blocks > 0 && thinking_chars == 0 {
        None
    } else {
        Some(thinking_chars)
    };
    out.image_tokens_est = if out.images > 0 && out.images_unsized == out.images {
        None
    } else {
        Some(image_tokens)
    };
    let mut tools: Vec<ToolResultShare> = per_tool
        .into_iter()
        .map(|(tool, (chars, count))| ToolResultShare { tool, chars, count })
        .collect();
    tools.sort_by(|a, b| b.chars.cmp(&a.chars).then_with(|| a.tool.cmp(&b.tool)));
    out.tool_results = tools;
    out
}

fn str_chars(v: Option<&serde_json::Value>) -> u64 {
    v.and_then(|x| x.as_str())
        .map(|s| s.chars().count() as u64)
        .unwrap_or(0)
}

/// Anthropic's published rule for image input: an image is scaled so its long edge is at most
/// 1568 px and its area at most ~1.15 MP, then costs about width * height / 750 tokens.
pub fn image_tokens_estimate(w: u32, h: u32) -> u64 {
    let (mut w, mut h) = (w as f64, h as f64);
    let long = w.max(h);
    if long > 1568.0 {
        let s = 1568.0 / long;
        w *= s;
        h *= s;
    }
    let area = w * h;
    if area > 1_150_000.0 {
        let s = (1_150_000.0 / area).sqrt();
        w *= s;
        h *= s;
    }
    ((w * h) / 750.0).ceil() as u64
}

/// Width x height of a base64 PNG or JPEG image block, read from its header. `None` = unknown.
pub(crate) fn image_size(block: &serde_json::Value) -> Option<(u32, u32)> {
    let data = block.get("source")?.get("data")?.as_str()?;
    // A PNG's size sits in its first 24 bytes; a JPEG's SOF marker can be further in.
    let prefix = &data[..data.len().min(87_380) / 4 * 4];
    let bytes = b64_decode(prefix)?;
    if bytes.len() >= 24 && bytes.starts_with(b"\x89PNG") {
        let w = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
        let h = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
        return Some((w, h));
    }
    if bytes.starts_with(&[0xFF, 0xD8]) {
        let mut i = 2;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xFF {
                return None;
            }
            let marker = bytes[i + 1];
            let len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
            if matches!(marker, 0xC0..=0xC3) {
                let h = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 7], bytes[i + 8]]) as u32;
                return Some((w, h));
            }
            i += 2 + len;
        }
    }
    None
}

/// Standard base64 (no line breaks), enough for an image header. `None` on a foreign character.
fn b64_decode(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => (c - b'A') as u32,
            b'a'..=b'z' => (c - b'a' + 26) as u32,
            b'0'..=b'9' => (c - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        })
    };
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    for chunk in s.as_bytes().chunks(4) {
        let pad = chunk.iter().filter(|&&c| c == b'=').count();
        let mut n = 0u32;
        for (k, &c) in chunk.iter().enumerate() {
            let v = if c == b'=' { 0 } else { val(c)? };
            n |= v << (18 - 6 * k);
        }
        let bytes = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        out.extend_from_slice(&bytes[..chunk.len().saturating_sub(1).min(3 - pad)]);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_estimate_follows_the_resize_rule() {
        assert_eq!(image_tokens_estimate(750, 100), 100);
        // 3136 x 1568 -> 1568 x 784 = 1,229,312 px -> area-capped to 1.15 MP -> 1534 tok
        assert_eq!(image_tokens_estimate(3136, 1568), 1534);
    }

    #[test]
    fn thinking_without_text_is_unknown_not_zero() {
        let c = r#"{"type":"assistant","message":{"id":"m1","usage":{"input_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":9,"output_tokens":3},"content":[{"type":"thinking","thinking":"","signature":"abc"}]}}"#;
        let b = context_breakdown(c);
        assert_eq!(b.thinking_chars, None);
        assert_eq!(b.current, Some(10));
        assert_eq!(context_breakdown("").current, None);
    }

    #[test]
    fn an_image_without_a_readable_header_is_unsized() {
        let c = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"AAAA"}}]}]}}"#;
        let b = context_breakdown(c);
        assert_eq!((b.images, b.images_unsized, b.image_tokens_est), (1, 1, None));
    }
}
