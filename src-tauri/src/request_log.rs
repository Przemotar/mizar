//! B209 (cc-update 2.1.300 idea, owner go-ahead 2026-10-18 "go with everything now"): what Claude
//! Code actually sent. Since 2.1.300 a transcript carries, for every request, an `api-request`
//! record (model, effort, max_tokens, thinking, betas, cache control, `querySource` - the main
//! conversation or a side query) and, once per distinct shape, an `api-request-shape` record (the
//! exact system prompt blocks and tool schemas). This reads them for the Context panel's Requests
//! view: the recent requests with their shape's measured sizes, the count per source, and on
//! demand the exact system prompt of one shape. Sizes are characters (exact); tokens are not in the
//! records, so the panel shows characters and an estimate.

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;

/// How many of the most recent requests the panel lists.
const RECENT: usize = 60;

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct ToolSize {
    pub name: String,
    pub chars: usize,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct ShapeInfo {
    pub hash: String,
    /// characters per system prompt block, in order
    pub system_blocks: Vec<usize>,
    pub system_chars: usize,
    /// every tool with the size of its whole schema (name, description, input schema), biggest first
    pub tools: Vec<ToolSize>,
    pub tools_chars: usize,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct RequestRow {
    pub timestamp: String,
    pub source: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub max_tokens: Option<u64>,
    /// "adaptive / summarized", "enabled 32000", ...
    pub thinking: Option<String>,
    pub betas: usize,
    pub version: Option<String>,
    pub shape_hash: Option<String>,
    /// the shape differs from the previous request's (a new system prompt or tool set)
    pub shape_changed: bool,
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct SourceCount {
    pub source: String,
    pub count: usize,
}

#[derive(Debug, Serialize, Clone, PartialEq, Default)]
pub struct RequestLog {
    pub total: usize,
    /// the most recent requests, newest last
    pub recent: Vec<RequestRow>,
    /// requests per `querySource`, most first
    pub by_source: Vec<SourceCount>,
    /// the shapes the recent requests use
    pub shapes: Vec<ShapeInfo>,
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(|x| x.as_str()).map(str::to_string)
}

fn shape_info(hash: &str, shape: &Value) -> ShapeInfo {
    let text_len = |b: &Value| {
        b.get("text")
            .and_then(|t| t.as_str())
            .map_or(0, |t| t.chars().count())
    };
    let system_blocks: Vec<usize> = match shape.get("system") {
        Some(Value::Array(a)) => a.iter().map(text_len).collect(),
        Some(Value::String(t)) => vec![t.chars().count()],
        _ => vec![],
    };
    let mut tools: Vec<ToolSize> = shape
        .get("tools")
        .and_then(|t| t.as_array())
        .map(|a| {
            a.iter()
                .map(|t| ToolSize {
                    name: s(t, "name").unwrap_or_else(|| "?".into()),
                    chars: t.to_string().chars().count(),
                })
                .collect()
        })
        .unwrap_or_default();
    tools.sort_by(|a, b| b.chars.cmp(&a.chars).then(a.name.cmp(&b.name)));
    ShapeInfo {
        hash: hash.to_string(),
        system_chars: system_blocks.iter().sum(),
        system_blocks,
        tools_chars: tools.iter().map(|t| t.chars).sum(),
        tools,
    }
}

fn thinking_label(p: &Value) -> Option<String> {
    let t = p.get("thinking")?;
    let kind = s(t, "type")?;
    let extra = s(t, "display").or_else(|| t.get("budget_tokens").map(|b| b.to_string()));
    Some(match extra {
        Some(e) => format!("{kind} / {e}"),
        None => kind,
    })
}

/// The Requests view of one transcript's text.
pub fn request_log(content: &str) -> RequestLog {
    let mut shapes: HashMap<String, ShapeInfo> = HashMap::new();
    let mut rows: Vec<RequestRow> = Vec::new();
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut prev_hash: Option<String> = None;
    for line in content.lines() {
        if !crate::transcript_records::is_api_request_line(line) {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        match v.get("type").and_then(|t| t.as_str()) {
            Some("api-request-shape") => {
                if let (Some(h), Some(shape)) = (s(&v, "shapeHash"), v.get("shape")) {
                    shapes.entry(h.clone()).or_insert_with(|| shape_info(&h, shape));
                }
            }
            Some("api-request") => {
                let p = v.get("params").cloned().unwrap_or(Value::Null);
                let source = s(&v, "querySource").unwrap_or_else(|| "unknown".into());
                *counts.entry(source.clone()).or_default() += 1;
                let hash = s(&v, "shapeHash");
                let shape_changed = prev_hash.is_some() && hash.is_some() && hash != prev_hash;
                if hash.is_some() {
                    prev_hash = hash.clone();
                }
                rows.push(RequestRow {
                    timestamp: s(&v, "timestamp").unwrap_or_default(),
                    source,
                    model: s(&p, "model"),
                    effort: p.get("output_config").and_then(|o| s(o, "effort")),
                    max_tokens: p.get("max_tokens").and_then(|m| m.as_u64()),
                    thinking: thinking_label(&p),
                    betas: p.get("betas").and_then(|b| b.as_array()).map_or(0, |b| b.len()),
                    version: s(&v, "version"),
                    shape_hash: hash,
                    shape_changed,
                });
            }
            _ => {}
        }
    }
    let total = rows.len();
    let recent: Vec<RequestRow> = rows.split_off(rows.len().saturating_sub(RECENT));
    let mut used: Vec<String> = recent.iter().filter_map(|r| r.shape_hash.clone()).collect();
    used.dedup();
    let mut seen = std::collections::HashSet::new();
    let shapes_out: Vec<ShapeInfo> = used
        .into_iter()
        .filter(|h| seen.insert(h.clone()))
        .filter_map(|h| shapes.get(&h).cloned())
        .collect();
    let mut by_source: Vec<SourceCount> = counts
        .into_iter()
        .map(|(source, count)| SourceCount { source, count })
        .collect();
    by_source.sort_by(|a, b| b.count.cmp(&a.count).then(a.source.cmp(&b.source)));
    RequestLog {
        total,
        recent,
        by_source,
        shapes: shapes_out,
    }
}

/// The exact system prompt of one shape, its blocks joined by a blank line; None when absent.
pub fn system_prompt_of(content: &str, hash: &str) -> Option<String> {
    for line in content.lines() {
        if !line.trim_start().starts_with("{\"type\":\"api-request-shape\"") || !line.contains(hash) {
            continue;
        }
        let v: Value = serde_json::from_str(line).ok()?;
        if s(&v, "shapeHash").as_deref() != Some(hash) {
            continue;
        }
        let sys = v.get("shape")?.get("system")?;
        return Some(match sys {
            Value::Array(a) => a
                .iter()
                .filter_map(|b| s(b, "text"))
                .collect::<Vec<_>>()
                .join("\n\n"),
            Value::String(t) => t.clone(),
            _ => String::new(),
        });
    }
    None
}

#[tauri::command]
pub async fn get_request_log(working_dir: String, uuid: String) -> Result<RequestLog, String> {
    let path = crate::resume::transcript_path(&working_dir, &uuid)?;
    tauri::async_runtime::spawn_blocking(move || {
        let content = std::fs::read_to_string(&path).map_err(|e| format!("read {path:?}: {e}"))?;
        Ok(request_log(&content))
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

#[tauri::command]
pub async fn get_request_system_prompt(
    working_dir: String,
    uuid: String,
    shape_hash: String,
) -> Result<Option<String>, String> {
    let path = crate::resume::transcript_path(&working_dir, &uuid)?;
    tauri::async_runtime::spawn_blocking(move || {
        let content = std::fs::read_to_string(&path).map_err(|e| format!("read {path:?}: {e}"))?;
        Ok(system_prompt_of(&content, &shape_hash))
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = concat!(
        r#"{"type":"user","message":{"role":"user","content":"hi"}}"#,
        "\n",
        r#"{"type":"api-request-shape","sessionId":"s","shapeHash":"h1","shape":{"system":[{"type":"text","text":"You are Claude Code"},{"type":"text","text":"abc"}],"tools":[{"name":"Bash","description":"run"},{"name":"Read","description":"read a file, longer"}]},"timestamp":"t0","version":"2.1.302"}"#,
        "\n",
        r#"{"type":"api-request","sessionId":"s","id":"r1","timestamp":"t1","version":"2.1.302","querySource":"repl_main_thread","shapeHash":"h1","params":{"model":"claude-opus-5-5","betas":["a","b"],"max_tokens":128000,"thinking":{"type":"adaptive","display":"summarized"},"output_config":{"effort":"high"}},"keep":0,"tail":[],"cacheControl":[],"requestDigest":"d"}"#,
        "\n",
        r#"{"type":"api-request","sessionId":"s","id":"r2","timestamp":"t2","querySource":"compact","shapeHash":"h2","params":{"model":"claude-haiku-5-5"}}"#,
        "\n",
        r#"{"type":"api-request-shape","sessionId":"s","shapeHash":"h2","shape":{"system":"short","tools":[]}}"#,
        "\n",
        r#"{"type":"api-request","sessionId":"s","id":"r3","timestamp":"t3","querySource":"repl_main_thread","shapeHash":"h1","params":{"model":"claude-opus-5-5"}}"#,
        "\n",
        r#"{"type":"assistant","message":{"role":"assistant","content":[]}}"#,
        "\n",
    );

    #[test]
    fn reads_requests_sources_and_shapes() {
        let l = request_log(T);
        assert_eq!(l.total, 3);
        assert_eq!(l.recent.len(), 3);
        let r1 = &l.recent[0];
        assert_eq!(r1.model.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(r1.effort.as_deref(), Some("high"));
        assert_eq!(r1.max_tokens, Some(128000));
        assert_eq!(r1.thinking.as_deref(), Some("adaptive / summarized"));
        assert_eq!(r1.betas, 2);
        assert!(!r1.shape_changed);
        assert!(l.recent[1].shape_changed, "h1 -> h2 is a new shape");
        assert!(l.recent[2].shape_changed, "h2 -> h1 again");
        assert_eq!(
            l.by_source[0],
            SourceCount {
                source: "repl_main_thread".into(),
                count: 2
            }
        );
        let h1 = l.shapes.iter().find(|s| s.hash == "h1").unwrap();
        assert_eq!(h1.system_blocks, vec![19, 3]);
        assert_eq!(h1.system_chars, 22);
        assert_eq!(h1.tools[0].name, "Read", "the biggest tool first");
        let h2 = l.shapes.iter().find(|s| s.hash == "h2").unwrap();
        assert_eq!(h2.system_chars, 5);
    }

    #[test]
    fn gives_the_exact_system_prompt_of_a_shape() {
        assert_eq!(
            system_prompt_of(T, "h1").as_deref(),
            Some("You are Claude Code\n\nabc")
        );
        assert_eq!(system_prompt_of(T, "h2").as_deref(), Some("short"));
        assert_eq!(system_prompt_of(T, "nope"), None);
    }

    #[test]
    fn a_transcript_without_request_records_is_empty() {
        let l = request_log("{\"type\":\"user\"}\n{\"type\":\"api-req");
        assert_eq!(l, RequestLog::default());
    }
}
