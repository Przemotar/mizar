// T1838 SPEC v2 (owner s853) — the session's context ledger for the Context side panel.
//
// One pass over the raw transcript answers "what entered the model's context, when, and how big":
//   - one REQUEST per API call (`message.id`; Claude Code writes one record per content block and
//     repeats the usage on each), with its MEASURED usage and context total
//     (input + cache read + cache write);
//   - the ITEMS that appeared in the transcript since the previous request: tool results (Read path,
//     Bash description), user prompts, subagent notifications, skill bodies, hook output,
//     per-request reminders, images - and the agent's OWN previous output (thinking, text, tool
//     inputs), which the API re-sends with every request (44 % of growth in the s853 sample);
//   - the TURNS (one per owner prompt, including prompts queued mid-turn), and the session START
//     (request 0: CLAUDE.md chain, skill listing, attachments, system prompt, tool schemas).
//
// Measured vs estimated: request totals and deltas are the API's numbers. Item tokens are
// estimates: characters / this session's chars-per-token, calibrated on the measured deltas
// (all new characters / all their measured growth); own output is the previous request's measured
// `output_tokens` split by character share; an image is width x height / 750.
// Field-level facts: `results/2026-09-25-t1838-context-data-sources-s853.md`.
//
// Why a pass over the raw file and not the observability event log: the log keeps sizes but no
// own output, no prompts, no queued turns and no request grouping, is capped at 1000 events, and
// cannot rebuild mid-session attachment rows on a resume (see `backfill_startup_loads`).

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;

/// Fallback chars-per-token until the session has enough measured deltas to fit its own
/// (the s853 sample's fitted value, Polish + code).
pub const FALLBACK_CHARS_PER_TOKEN: f64 = 2.3;
/// An image whose size cannot be read from its header (Anthropic's typical cost, a guess).
const UNKNOWN_IMAGE_TOKENS: u64 = 1600;
/// Attachment rows that are records, not model input (HYPOTHESIS consistent with 99 % explained).
const NOT_MODEL_INPUT: [&str; 4] = [
    "hook_success",
    "command_permissions",
    "credential_org",
    "prompt_snapshot",
];

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LedgerItem {
    /// "read" | "bash" | "tool_result" | "agent_result" | "skill" | "hook" | "reminder" |
    /// "user_prompt" | "own_output" | "image" | "compaction"
    pub kind: String,
    pub label: String,
    /// Characters of what entered (0 for images).
    pub chars: u64,
    /// Estimated tokens (see the module note for the three bases).
    pub est_tokens: u64,
    /// "chars" | "output_share" | "image"
    pub basis: String,
    /// The transcript record this came from; the panel fetches the full text by it on click.
    pub record_uuid: String,
    /// The file a Read loaded (absolute), for the file preview.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LedgerRequest {
    pub idx: u32,
    pub api_call_id: String,
    pub ts_ms: Option<i64>,
    /// The owner turn this request ran in (0 = before the first prompt).
    pub turn: u32,
    pub input: u64,
    pub cache_read: u64,
    pub cache_creation: u64,
    pub output: u64,
    /// Measured context of this request: input + cache read + cache write.
    pub total: u64,
    /// Measured: total minus the previous request's total (request 0: its total).
    pub delta: i64,
    /// Sum of the items' estimates.
    pub explained: u64,
    /// Heaviest first.
    pub items: Vec<LedgerItem>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LedgerTurn {
    pub turn: u32,
    pub ts_ms: Option<i64>,
    pub first_words: String,
    /// Typed while the agent was working (delivered mid-turn).
    pub queued: bool,
    /// Requests of this turn, by index (request 0 belongs to the start, never to a turn).
    pub first_req: u32,
    pub last_req: u32,
    pub requests: u32,
    /// Measured: sum of the deltas of this turn's requests.
    pub delta: i64,
    /// Measured context after the turn's last request.
    pub end_total: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct StartupFile {
    pub path: String,
    pub file_type: String,
    pub chars: u64,
    pub est_tokens: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct StartupPart {
    /// "skills" | "attachments" | "prompt"
    pub group: String,
    pub label: String,
    pub chars: u64,
    pub est_tokens: u64,
    pub record_uuid: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ToolSchema {
    pub name: String,
    pub chars: u64,
    pub est_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Startup {
    /// Measured: request 0's context.
    pub total: u64,
    pub instructions_uuid: String,
    pub files: Vec<StartupFile>,
    pub parts: Vec<StartupPart>,
    pub system_prompt_chars: u64,
    pub system_prompt_tokens: u64,
    /// total minus everything visible in the transcript, at +-25 % on the visible estimate:
    /// the eager tool schemas and the request framing, which the transcript does not carry.
    pub residual_lo: u64,
    pub residual_hi: u64,
    /// From the first `prompt_snapshot` that lists tools; empty when the transcript has none.
    pub tool_schemas: Vec<ToolSchema>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HeavyItem {
    pub kind: String,
    pub label: String,
    pub tokens: u64,
    pub loads: u32,
    pub max: u64,
    /// The first requests it entered (up to 12).
    pub reqs: Vec<u32>,
    pub record_uuid: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Calibration {
    pub chars_per_token: f64,
    /// false = too few measured deltas yet; the fallback stands in.
    pub calibrated: bool,
    /// Requests the fit used.
    pub n: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ContextLedger {
    pub requests: Vec<LedgerRequest>,
    pub turns: Vec<LedgerTurn>,
    pub startup: Startup,
    pub heavy: Vec<HeavyItem>,
    pub calibration: Calibration,
}

// ---------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------

/// An item before the ratio is known.
struct RawItem {
    kind: &'static str,
    label: String,
    chars: u64,
    image_tokens: Option<u64>,
    record_uuid: String,
    path: Option<String>,
}

struct OutPart {
    key: String,
    chars: u64,
    record_uuid: String,
}

struct RawRequest {
    api_call_id: String,
    ts_ms: Option<i64>,
    turn: u32,
    input: u64,
    cache_read: u64,
    cache_creation: u64,
    output: u64,
    items: Vec<RawItem>,
    out: Vec<OutPart>,
}

fn nchars(s: &str) -> u64 {
    s.chars().count() as u64
}

fn json_chars(v: &Value) -> u64 {
    match v {
        Value::String(s) => nchars(s),
        other => nchars(&serde_json::to_string(other).unwrap_or_default()),
    }
}

/// The text an attachment put into the context: its `content` (a string or a list of strings),
/// else the whole object minus its type.
fn attachment_chars(a: &Value) -> u64 {
    match a.get("content") {
        Some(Value::String(s)) => nchars(s),
        Some(Value::Array(parts)) if parts.iter().all(|p| p.is_string()) => {
            parts.iter().filter_map(|p| p.as_str()).map(nchars).sum()
        }
        _ => {
            let mut o = a.clone();
            if let Some(m) = o.as_object_mut() {
                m.remove("type");
            }
            json_chars(&o)
        }
    }
}

fn one_line(s: &str, max: usize) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() <= max {
        s
    } else {
        let mut t: String = s.chars().take(max.saturating_sub(1)).collect();
        t.push('…');
        t
    }
}

/// A prompt's first words: pasted blocks and tags removed.
fn first_words(text: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for c in text.chars() {
        match c {
            '<' => {
                in_tag = true;
                out.push(' ');
            }
            '>' if in_tag => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    let words: Vec<&str> = out.split_whitespace().take(8).collect();
    one_line(&words.join(" "), 60)
}

fn relative(path: &str, cwd: &str) -> String {
    let p = path.replace('\\', "/");
    let c = cwd.replace('\\', "/");
    if !c.is_empty() {
        let prefix = format!("{}/", c.trim_end_matches('/'));
        if let Some(rest) = p.strip_prefix(&prefix) {
            return rest.to_string();
        }
    }
    p
}

fn tool_label(name: &str, input: &Value, cwd: &str) -> String {
    let s = |k: &str| input.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    match name {
        "Read" | "Write" | "Edit" | "NotebookEdit" => relative(&s("file_path"), cwd),
        "Bash" | "PowerShell" => {
            let d = s("description");
            if d.is_empty() {
                s("command")
            } else {
                d
            }
        }
        "Agent" | "Task" => s("description"),
        "Skill" => s("skill"),
        "Grep" | "Glob" => s("pattern"),
        "ToolSearch" => s("query"),
        "WebFetch" => s("url"),
        "WebSearch" => s("query"),
        _ => String::new(),
    }
}

fn is_task_notification(s: &str) -> bool {
    s.trim_start().starts_with("<task-notification")
}

fn notification_label(s: &str) -> String {
    let summary = s
        .split_once("<summary>")
        .and_then(|(_, rest)| rest.split_once("</summary>"))
        .map(|(x, _)| x.to_string())
        .unwrap_or_else(|| "background task".to_string());
    format!("notification: {}", one_line(&summary, 70))
}

fn image_item(block: &Value, label: String, record_uuid: &str) -> RawItem {
    let (tok, dim) = match crate::subagent_context::image_size(block) {
        Some((w, h)) => (
            crate::subagent_context::image_tokens_estimate(w, h),
            format!("{w}x{h}"),
        ),
        None => (UNKNOWN_IMAGE_TOKENS, "?".to_string()),
    };
    RawItem {
        kind: "image",
        label: format!("{label} {dim}").trim().to_string(),
        chars: 0,
        image_tokens: Some(tok),
        record_uuid: record_uuid.to_string(),
        path: None,
    }
}

struct Parser {
    cwd: String,
    turn: u32,
    turns: Vec<(u32, Option<i64>, String, bool)>,
    pending: Vec<RawItem>,
    reqs: Vec<RawRequest>,
    by_id: HashMap<String, usize>,
    tool_uses: HashMap<String, (String, String, Option<String>)>,
    startup: Startup,
    snapshot_seen: bool,
}

impl Parser {
    fn item(&mut self, kind: &'static str, label: String, chars: u64, uuid: &str) {
        self.pending.push(RawItem {
            kind,
            label,
            chars,
            image_tokens: None,
            record_uuid: uuid.to_string(),
            path: None,
        });
    }

    fn new_turn(&mut self, text: &str, ts: Option<i64>, queued: bool) {
        self.turn += 1;
        self.turns.push((self.turn, ts, first_words(text), queued));
    }

    fn line(&mut self, e: &Value) {
        let uuid = e.get("uuid").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let ts = e
            .get("timestamp")
            .and_then(|v| v.as_str())
            .and_then(crate::observability::parse_iso_to_millis);
        if self.cwd.is_empty() {
            if let Some(c) = e.get("cwd").and_then(|v| v.as_str()) {
                self.cwd = c.to_string();
            }
        }
        match e.get("type").and_then(|v| v.as_str()) {
            Some("user") => self.user(e, &uuid, ts),
            Some("attachment") => {
                if let Some(a) = e.get("attachment") {
                    self.attachment(a, &uuid, ts);
                }
            }
            Some("system") => {
                let st = e.get("subtype").and_then(|v| v.as_str()).unwrap_or("");
                if st == "compact_boundary" || st == "microcompact_boundary" {
                    self.item("compaction", st.replace('_', " "), 0, &uuid);
                }
            }
            Some("assistant") => self.assistant(e, &uuid, ts),
            _ => {}
        }
    }

    fn user(&mut self, e: &Value, uuid: &str, ts: Option<i64>) {
        let Some(content) = e.get("message").and_then(|m| m.get("content")) else {
            return;
        };
        let text_of = |c: &Value| -> String {
            match c {
                Value::String(s) => s.clone(),
                Value::Array(bs) => bs
                    .iter()
                    .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))
                    .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                    .collect::<Vec<_>>()
                    .join("\n"),
                _ => String::new(),
            }
        };
        if e.get("isCompactSummary").and_then(|v| v.as_bool()) == Some(true) {
            let t = text_of(content);
            self.item("compaction", "compaction summary".into(), nchars(&t), uuid);
            return;
        }
        if e.get("isMeta").and_then(|v| v.as_bool()) == Some(true) {
            let t = text_of(content);
            if let Some(rest) = t.split_once("Base directory for this skill:").map(|(_, r)| r) {
                let dir = rest.split_whitespace().next().unwrap_or("").replace('\\', "/");
                let name = dir
                    .trim_end_matches('/')
                    .rsplit('/')
                    .next()
                    .unwrap_or("")
                    .to_string();
                self.item("skill", format!("skill body: {name}"), nchars(&t), uuid);
            } else if t.starts_with("[Image") {
                self.item("image", "image caption".into(), nchars(&t), uuid);
            } else {
                self.item(
                    "reminder",
                    format!("meta: {}", one_line(&t, 40)),
                    nchars(&t),
                    uuid,
                );
            }
            return;
        }
        match content {
            Value::String(s) => {
                if is_task_notification(s) {
                    self.item("agent_result", notification_label(s), nchars(s), uuid);
                } else if s.starts_with('<') {
                    self.item("reminder", "command / harness text".into(), nchars(s), uuid);
                } else {
                    self.new_turn(s, ts, false);
                    self.item(
                        "user_prompt",
                        format!("turn {} prompt", self.turn),
                        nchars(s),
                        uuid,
                    );
                }
            }
            Value::Array(blocks) => {
                let has_result = blocks
                    .iter()
                    .any(|b| b.get("type").and_then(|t| t.as_str()) == Some("tool_result"));
                if !has_result {
                    let t = text_of(content);
                    if !t.trim().is_empty() && !t.starts_with('<') && !t.starts_with("[Image") {
                        self.new_turn(&t, ts, false);
                    }
                }
                for b in blocks {
                    match b.get("type").and_then(|t| t.as_str()) {
                        Some("tool_result") => self.tool_result(b, uuid),
                        Some("text") => {
                            let t = b.get("text").and_then(|t| t.as_str()).unwrap_or("");
                            if t.starts_with('<') {
                                self.item("reminder", "command / harness text".into(), nchars(t), uuid);
                            } else {
                                self.item(
                                    "user_prompt",
                                    format!("turn {} prompt", self.turn),
                                    nchars(t),
                                    uuid,
                                );
                            }
                        }
                        Some("image") => {
                            let it = image_item(b, "pasted image".into(), uuid);
                            self.pending.push(it);
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    fn tool_result(&mut self, b: &Value, uuid: &str) {
        let id = b.get("tool_use_id").and_then(|v| v.as_str()).unwrap_or("");
        let (name, label, path) = self
            .tool_uses
            .get(id)
            .cloned()
            .unwrap_or_else(|| ("?".to_string(), String::new(), None));
        let mut chars = 0;
        match b.get("content") {
            Some(Value::Array(parts)) => {
                for p in parts {
                    match p.get("type").and_then(|t| t.as_str()) {
                        Some("text") => chars += p.get("text").map(json_chars).unwrap_or(0),
                        Some("image") => {
                            let it = image_item(p, format!("{name} image"), uuid);
                            self.pending.push(it);
                        }
                        _ => {}
                    }
                }
            }
            Some(v) => chars = json_chars(v),
            None => {}
        }
        let (kind, label) = match name.as_str() {
            "Read" => ("read", label),
            "Bash" | "PowerShell" => ("bash", if label.is_empty() { name.clone() } else { label }),
            "Agent" | "Task" => (
                "agent_result",
                if label.is_empty() { name.clone() } else { label },
            ),
            _ if label.is_empty() => ("tool_result", name.clone()),
            _ => ("tool_result", format!("{name}: {label}")),
        };
        self.pending.push(RawItem {
            kind,
            label: one_line(&label, 120),
            chars,
            image_tokens: None,
            record_uuid: uuid.to_string(),
            path: if kind == "read" { path } else { None },
        });
    }

    fn attachment(&mut self, a: &Value, uuid: &str, ts: Option<i64>) {
        let at = a.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if at == "prompt_snapshot" {
            if !self.snapshot_seen {
                self.startup.system_prompt_chars = a
                    .get("systemPrompt")
                    .map(|sp| match sp {
                        Value::Array(parts) => parts.iter().map(json_chars).sum(),
                        other => json_chars(other),
                    })
                    .unwrap_or(0);
            }
            if self.startup.tool_schemas.is_empty() {
                if let Some(tools) = a.get("tools").and_then(|t| t.as_array()) {
                    self.startup.tool_schemas = tools
                        .iter()
                        .map(|t| ToolSchema {
                            name: t.get("name").and_then(|n| n.as_str()).unwrap_or("?").to_string(),
                            chars: json_chars(t),
                            est_tokens: 0,
                        })
                        .collect();
                }
            }
            self.snapshot_seen = true;
            return;
        }
        if NOT_MODEL_INPUT.contains(&at) {
            return;
        }
        if at == "queued_command" {
            let prompt = a
                .get("prompt")
                .map(|p| match p {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                })
                .unwrap_or_default();
            if is_task_notification(&prompt) {
                self.item("agent_result", notification_label(&prompt), nchars(&prompt), uuid);
                return;
            }
            if a.get("humanTurn").and_then(|v| v.as_bool()) == Some(true) {
                self.new_turn(&prompt, ts, true);
            }
            self.item(
                "user_prompt",
                format!("turn {} prompt (queued mid-turn)", self.turn),
                nchars(&prompt),
                uuid,
            );
            return;
        }
        if at == "instructions" {
            let mut sum = 0;
            let before_first_request = self.reqs.is_empty();
            if let Some(files) = a.get("files").and_then(|f| f.as_array()) {
                for f in files {
                    let c = f.get("content").and_then(|c| c.as_str()).map(nchars).unwrap_or(0);
                    sum += c;
                    if before_first_request {
                        self.startup.files.push(StartupFile {
                            path: f.get("path").and_then(|p| p.as_str()).unwrap_or("?").to_string(),
                            file_type: f.get("type").and_then(|p| p.as_str()).unwrap_or("").to_string(),
                            chars: c,
                            est_tokens: 0,
                        });
                    }
                }
            }
            if before_first_request && self.startup.instructions_uuid.is_empty() {
                self.startup.instructions_uuid = uuid.to_string();
            }
            self.item("reminder", "instructions (CLAUDE.md chain)".into(), sum, uuid);
            return;
        }
        let chars = attachment_chars(a);
        if at == "hook_additional_context" {
            let name = a
                .get("hookName")
                .or_else(|| a.get("hookEvent"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            self.item("hook", format!("hook {name}").trim().to_string(), chars, uuid);
        } else {
            self.item("reminder", at.to_string(), chars, uuid);
        }
    }

    fn assistant(&mut self, e: &Value, uuid: &str, ts: Option<i64>) {
        let Some(m) = e.get("message") else { return };
        let Some(id) = m.get("id").and_then(|v| v.as_str()) else {
            return;
        };
        let usage = m.get("usage").cloned().unwrap_or(Value::Null);
        let u = |k: &str| usage.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
        let idx = match self.by_id.get(id) {
            Some(&i) => i,
            None => {
                self.reqs.push(RawRequest {
                    api_call_id: id.to_string(),
                    ts_ms: ts,
                    turn: self.turn,
                    input: u("input_tokens"),
                    cache_read: u("cache_read_input_tokens"),
                    cache_creation: u("cache_creation_input_tokens"),
                    output: u("output_tokens"),
                    items: std::mem::take(&mut self.pending),
                    out: Vec::new(),
                });
                self.by_id.insert(id.to_string(), self.reqs.len() - 1);
                self.reqs.len() - 1
            }
        };
        let cwd = self.cwd.clone();
        let r = &mut self.reqs[idx];
        r.output = r.output.max(u("output_tokens"));
        let Some(blocks) = m.get("content").and_then(|c| c.as_array()) else {
            return;
        };
        for b in blocks {
            let (key, chars) = match b.get("type").and_then(|t| t.as_str()) {
                Some("thinking") => (
                    "thinking".to_string(),
                    b.get("thinking").map(json_chars).unwrap_or(0),
                ),
                Some("text") => ("text".to_string(), b.get("text").map(json_chars).unwrap_or(0)),
                Some("tool_use") => {
                    let name = b.get("name").and_then(|n| n.as_str()).unwrap_or("?").to_string();
                    let input = b.get("input").cloned().unwrap_or(Value::Null);
                    let label = tool_label(&name, &input, &cwd);
                    let path = if name == "Read" {
                        input
                            .get("file_path")
                            .and_then(|p| p.as_str())
                            .map(|s| s.to_string())
                    } else {
                        None
                    };
                    if let Some(tid) = b.get("id").and_then(|v| v.as_str()) {
                        self.tool_uses
                            .insert(tid.to_string(), (name.clone(), label.clone(), path));
                    }
                    let key = if matches!(
                        name.as_str(),
                        "Agent" | "Task" | "Write" | "Edit" | "Bash" | "PowerShell"
                    ) && !label.is_empty()
                    {
                        format!("tool input: {name} {}", one_line(&label, 80))
                    } else {
                        format!("tool input: {name}")
                    };
                    (key, json_chars(&input))
                }
                _ => continue,
            };
            let r = &mut self.reqs[idx];
            match r.out.iter_mut().find(|p| p.key == key) {
                Some(p) => p.chars += chars,
                None => r.out.push(OutPart {
                    key,
                    chars,
                    record_uuid: uuid.to_string(),
                }),
            }
        }
    }
}

/// The session's chars-per-token: all new characters / all (delta - previous output - image
/// tokens), over requests 1..N with a non-negative delta and new characters. A ratio of sums, not a
/// least-squares slope: measured on the s853 transcript (188 requests) the slope was pulled to 1.98
/// by one JSON-heavy 20k jump and over-explained the session's growth by 6 %; the ratio of sums
/// explains it by construction and weighs every character alike.
fn calibrate(reqs: &[RawRequest]) -> Calibration {
    let (mut sx, mut sy, mut n) = (0f64, 0f64, 0u32);
    for w in reqs.windows(2) {
        let (prev, r) = (&w[0], &w[1]);
        if r.items.iter().any(|i| i.kind == "compaction") {
            continue;
        }
        let total = |q: &RawRequest| q.input + q.cache_read + q.cache_creation;
        let delta = total(r) as f64 - total(prev) as f64;
        let x: u64 = r
            .items
            .iter()
            .filter(|i| i.image_tokens.is_none())
            .map(|i| i.chars)
            .sum();
        let img: u64 = r.items.iter().filter_map(|i| i.image_tokens).sum();
        if delta < 0.0 || x == 0 {
            continue;
        }
        let y = delta - prev.output as f64 - img as f64;
        sx += x as f64;
        sy += y;
        n += 1;
    }
    let fitted = if sy > 0.0 { sx / sy } else { 0.0 };
    if n >= 3 && (1.0..=8.0).contains(&fitted) {
        Calibration {
            chars_per_token: fitted,
            calibrated: true,
            n,
        }
    } else {
        Calibration {
            chars_per_token: FALLBACK_CHARS_PER_TOKEN,
            calibrated: false,
            n,
        }
    }
}

/// Pure: the ledger of one transcript's content. Tolerates a truncated last line (the file of a
/// live session is being appended to).
pub fn context_ledger(content: &str) -> ContextLedger {
    let mut p = Parser {
        cwd: String::new(),
        turn: 0,
        turns: Vec::new(),
        pending: Vec::new(),
        reqs: Vec::new(),
        by_id: HashMap::new(),
        tool_uses: HashMap::new(),
        startup: Startup::default(),
        snapshot_seen: false,
    };
    for line in content.lines() {
        if let Ok(v) = serde_json::from_str::<Value>(line) {
            p.line(&v);
        }
    }
    let calibration = calibrate(&p.reqs);
    let cpt = calibration.chars_per_token;
    let tok = |c: u64| (c as f64 / cpt).round() as u64;

    // Requests with estimated items (own output = the previous request's measured output share).
    let mut requests: Vec<LedgerRequest> = Vec::with_capacity(p.reqs.len());
    let mut prev_total: Option<u64> = None;
    for i in 0..p.reqs.len() {
        let r = &p.reqs[i];
        let total = r.input + r.cache_read + r.cache_creation;
        let mut items: Vec<LedgerItem> = r
            .items
            .iter()
            .map(|it| LedgerItem {
                kind: it.kind.to_string(),
                label: it.label.clone(),
                chars: it.chars,
                est_tokens: it.image_tokens.unwrap_or_else(|| tok(it.chars)),
                basis: if it.image_tokens.is_some() {
                    "image"
                } else {
                    "chars"
                }
                .to_string(),
                record_uuid: it.record_uuid.clone(),
                path: it.path.clone(),
            })
            .collect();
        if i > 0 {
            let prev = &p.reqs[i - 1];
            let sum: u64 = prev.out.iter().map(|o| o.chars).sum();
            for o in &prev.out {
                let share = if sum > 0 {
                    o.chars as f64 / sum as f64
                } else {
                    1.0 / prev.out.len() as f64
                };
                items.push(LedgerItem {
                    kind: "own_output".into(),
                    label: o.key.clone(),
                    chars: o.chars,
                    est_tokens: (prev.output as f64 * share).round() as u64,
                    basis: "output_share".into(),
                    record_uuid: o.record_uuid.clone(),
                    path: None,
                });
            }
        }
        items.sort_by_key(|x| std::cmp::Reverse(x.est_tokens));
        let explained = items.iter().map(|x| x.est_tokens).sum();
        requests.push(LedgerRequest {
            idx: i as u32,
            api_call_id: r.api_call_id.clone(),
            ts_ms: r.ts_ms,
            turn: r.turn,
            input: r.input,
            cache_read: r.cache_read,
            cache_creation: r.cache_creation,
            output: r.output,
            total,
            delta: total as i64 - prev_total.unwrap_or(0) as i64,
            explained,
            items,
        });
        prev_total = Some(total);
    }

    // Turns: request 0 is the session start, never part of a turn.
    let turns = p
        .turns
        .iter()
        .filter_map(|(turn, ts, words, queued)| {
            let rs: Vec<&LedgerRequest> = requests.iter().filter(|r| r.idx > 0 && r.turn == *turn).collect();
            let (first, last) = (rs.first()?, rs.last()?);
            Some(LedgerTurn {
                turn: *turn,
                ts_ms: *ts,
                first_words: words.clone(),
                queued: *queued,
                first_req: first.idx,
                last_req: last.idx,
                requests: rs.len() as u32,
                delta: rs.iter().map(|r| r.delta).sum(),
                end_total: last.total,
            })
        })
        .collect();

    // Session start.
    let mut startup = std::mem::take(&mut p.startup);
    if let Some(r0) = requests.first() {
        startup.total = r0.total;
        let mut parts: Vec<StartupPart> = Vec::new();
        for it in &r0.items {
            if it.label == "instructions (CLAUDE.md chain)" {
                continue;
            }
            let (group, label) = match it.kind.as_str() {
                "user_prompt" => ("prompt", "your first message".to_string()),
                "hook" => ("attachments", "hook context".to_string()),
                _ if it.label == "skill_listing" => ("skills", it.label.clone()),
                _ => ("attachments", it.label.clone()),
            };
            match parts.iter_mut().find(|x| x.label == label) {
                Some(x) => {
                    x.chars += it.chars;
                    x.est_tokens += it.est_tokens;
                }
                None => parts.push(StartupPart {
                    group: group.into(),
                    label,
                    chars: it.chars,
                    est_tokens: it.est_tokens,
                    record_uuid: it.record_uuid.clone(),
                }),
            }
        }
        parts.sort_by_key(|x| std::cmp::Reverse(x.est_tokens));
        startup.parts = parts;
    }
    for f in &mut startup.files {
        f.est_tokens = tok(f.chars);
    }
    for t in &mut startup.tool_schemas {
        t.est_tokens = tok(t.chars);
    }
    startup.tool_schemas.sort_by_key(|x| std::cmp::Reverse(x.chars));
    startup.system_prompt_tokens = tok(startup.system_prompt_chars);
    let visible = startup.files.iter().map(|f| f.est_tokens).sum::<u64>()
        + startup.parts.iter().map(|x| x.est_tokens).sum::<u64>()
        + startup.system_prompt_tokens;
    let sub = |v: f64| (startup.total as f64 - v).max(0.0).round() as u64;
    startup.residual_lo = sub(visible as f64 * 1.25);
    startup.residual_hi = sub(visible as f64 * 0.75);

    ContextLedger {
        heavy: heaviest(&requests),
        requests,
        turns,
        startup,
        calibration,
    }
}

/// Session-wide: each item x total estimated tokens x loads. Reminders, hooks and own output
/// merge by label (own tool inputs by tool name); every prompt merges into one row.
fn heaviest(requests: &[LedgerRequest]) -> Vec<HeavyItem> {
    let mut rows: Vec<HeavyItem> = Vec::new();
    let mut at: HashMap<(String, String), usize> = HashMap::new();
    for r in requests.iter().skip(1) {
        for it in &r.items {
            let label = match it.kind.as_str() {
                "user_prompt" => "your prompts (all turns)".to_string(),
                "own_output" if it.label.starts_with("tool input: ") => {
                    it.label.split_whitespace().take(3).collect::<Vec<_>>().join(" ")
                }
                _ => it.label.clone(),
            };
            let key = (it.kind.clone(), label.clone());
            let i = *at.entry(key).or_insert_with(|| {
                rows.push(HeavyItem {
                    kind: it.kind.clone(),
                    label,
                    tokens: 0,
                    loads: 0,
                    max: 0,
                    reqs: Vec::new(),
                    record_uuid: it.record_uuid.clone(),
                    path: it.path.clone(),
                });
                rows.len() - 1
            });
            let h = &mut rows[i];
            h.tokens += it.est_tokens;
            h.loads += 1;
            h.max = h.max.max(it.est_tokens);
            if h.reqs.len() < 12 {
                h.reqs.push(r.idx);
            }
        }
    }
    rows.sort_by_key(|x| std::cmp::Reverse(x.tokens));
    rows.truncate(40);
    rows
}

/// The ledger of one session's transcript file.
pub fn context_ledger_from_path(path: &std::path::Path) -> Result<ContextLedger, String> {
    let content = std::fs::read_to_string(path).map_err(|e| format!("read {path:?}: {e}"))?;
    Ok(context_ledger(&content))
}

#[tauri::command]
pub async fn get_context_ledger(working_dir: String, uuid: String) -> Result<ContextLedger, String> {
    let path = crate::resume::transcript_path(&working_dir, &uuid)?;
    tauri::async_runtime::spawn_blocking(move || context_ledger_from_path(&path))
        .await
        .map_err(|e| format!("spawn_blocking join: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_words_drop_tags_and_keep_eight_words() {
        assert_eq!(
            first_words("<pasted>x</pasted> one two three four five six seven eight nine"),
            "x one two three four five six seven"
        );
    }

    #[test]
    fn a_truncated_last_line_is_skipped_not_fatal() {
        let l = context_ledger("{\"type\":\"assistant\",\"message\":{\"id\":\"m\",\"usage\":{\"input_tokens\":5}}}\n{\"type\":\"us");
        assert_eq!(l.requests.len(), 1);
        assert_eq!(l.requests[0].total, 5);
        assert!(!l.calibration.calibrated);
    }
}
