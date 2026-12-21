//! B158 (owner 2026-10-13): a session's ARTIFACTS, and its plan, read from its transcript.
//!
//! The pane's "Artifacts N" and its side panel list what this session published or read with the
//! Artifact tool. The facts are in the transcript: the assistant record's `tool_use` (name
//! "Artifact", its `input`: `action`, `url`, `file_path`, `title`) and the user record that carries
//! the matching `tool_result` plus Claude Code's structured `toolUseResult` (`url`, `path`, `title`,
//! `updated`, ...). This module only FILTERS: it returns those records, trimmed to the fields the
//! frontend parser reads (`lib/artifacts.ts` groups them and is unit-tested on a fixture shaped like
//! real records). The latest plan (`ExitPlanMode`'s `input.plan`) rides along for the Plan tab.
//!
//! The preview: the panel shows the LOCAL html file the session wrote (claude.ai cannot be framed),
//! served by the app's own `lcpreview` scheme from a per-session allow-list:
//!  - a page is admitted only when the session's transcript names it as an Artifact file, and only
//!    when its CANONICAL path (symlinks resolved) is an existing `.html` file under 16 MB - a link
//!    `x.html -> ~/.ssh/id_rsa` is refused (review finding 1);
//!  - the scheme serves exactly the admitted files, by an opaque token, nothing else;
//!  - the entries are dropped when the panel closes or the session ends (`release_artifact_previews`),
//!    so the set never only grows (finding 6). The asset protocol, whose scope cannot shrink, is not
//!    used.
//!
//! B872: the same for the MCP server's tools (`mcp__claude-artifacts__*`), and for the folder's other
//! sessions (`earlier_artifacts`), read only when the panel is opened.
//!
//! The transcript read is cached by file size and mtime, read lossily (a half-written UTF-8 tail
//! does not fail it), and a result line is parsed only when it names a known Artifact call (finding 5).

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

/// One kept record, trimmed.
#[derive(Debug, Serialize, PartialEq, Clone)]
pub struct ArtifactRecord {
    /// "use" (the tool call) or "result" (its answer).
    pub kind: String,
    pub tool_use_id: String,
    pub timestamp: Option<String>,
    /// use: the tool input (only the fields the parser reads).
    pub input: Option<Value>,
    /// result: Claude Code's structured result, trimmed.
    pub result: Option<Value>,
    /// result: the first 4 kB of the text answer (a URL is read from it when no structured result).
    pub text: Option<String>,
    pub is_error: bool,
}

#[derive(Debug, Serialize, PartialEq, Default, Clone)]
pub struct SessionArtifacts {
    pub records: Vec<ArtifactRecord>,
    /// The newest plan the session presented (ExitPlanMode), markdown.
    pub plan: Option<String>,
    pub plan_at: Option<String>,
}

impl SessionArtifacts {
    /// Every local file the session's Artifact calls name (`input.file_path`, `result.path`).
    pub fn named_files(&self) -> Vec<String> {
        let mut out = Vec::new();
        for r in &self.records {
            for v in [
                r.input.as_ref().and_then(|i| i.get("file_path")),
                r.result.as_ref().and_then(|x| x.get("path")),
            ]
            .into_iter()
            .flatten()
            {
                if let Some(s) = v.as_str() {
                    if !s.trim().is_empty() {
                        out.push(s.trim().to_string());
                    }
                }
            }
        }
        out
    }
}

const INPUT_KEYS: &[&str] = &["action", "url", "file_path", "title", "asset", "description"];
const RESULT_KEYS: &[&str] = &[
    "url",
    "path",
    "title",
    "updated",
    "artifact_id",
    "created_from_type",
    "version",
];

fn pick(v: &Value, keys: &[&str]) -> Value {
    let mut out = serde_json::Map::new();
    if let Some(obj) = v.as_object() {
        for k in keys {
            if let Some(x) = obj.get(*k) {
                out.insert((*k).to_string(), x.clone());
            }
        }
    }
    Value::Object(out)
}

fn result_text(content: &Value) -> Option<String> {
    let s = match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return None,
    };
    let mut end = s.len().min(4096);
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    Some(s[..end].to_string())
}

/// B872: the artifact tools Claude Code also gets from an MCP server (`mcp__claude-artifacts__*`).
const MCP_PREFIX: &str = "mcp__claude-artifacts__";

/// What an MCP tool's call does to an artifact: "publish", "read", or None (not listed: comments,
/// the page's database, guides, lists). The built-in tool names its action in its input.
fn mcp_action(tool: &str) -> Option<&'static str> {
    match tool.strip_prefix(MCP_PREFIX)? {
        "publish_files" | "publish_version" | "edit_version" | "create_from_type" => Some("publish"),
        "get_artifact" | "read_artifact" | "read_shared_artifact" => Some("read"),
        _ => None,
    }
}

/// B872: an MCP call's input in the built-in tool's shape: the action, the title, and the local
/// page among the files it sends (`files[].as == "index.html"`).
fn mcp_input(action: &str, input: &Value) -> Value {
    let mut out = serde_json::Map::new();
    out.insert("action".into(), action.into());
    if let Some(t) = input.get("title").filter(|t| t.is_string()) {
        out.insert("title".into(), t.clone());
    }
    // a read may name the page by its link
    if let Some(s) = input
        .get("slug")
        .and_then(|s| s.as_str())
        .filter(|s| s.starts_with("https://"))
    {
        out.insert("url".into(), s.into());
    }
    let page = input.get("files").and_then(|f| f.as_array()).and_then(|files| {
        files
            .iter()
            .find(|f| f.get("as").and_then(|a| a.as_str()) == Some("index.html"))
            .and_then(|f| f.get("path"))
    });
    if let Some(p) = page.filter(|p| p.is_string()) {
        out.insert("file_path".into(), p.clone());
    }
    Value::Object(out)
}

/// B872: an MCP answer opens with a JSON object; only its own fields are used. The text after it can
/// be another page's whole document, whose links are not this artifact's.
fn mcp_result(content: &Value) -> Option<Value> {
    let first = match content {
        Value::String(s) => s.as_str(),
        Value::Array(parts) => parts
            .iter()
            .find_map(|p| p.get("text").and_then(|t| t.as_str()))?,
        _ => return None,
    };
    let head = serde_json::Deserializer::from_str(first)
        .into_iter::<Value>()
        .next()?
        .ok()?;
    head.is_object()
        .then(|| pick(&head, &["url", "title", "version"]))
}

/// The filter's state while a transcript goes past line by line.
#[derive(Default)]
struct Filter {
    out: SessionArtifacts,
    /// The calls whose answer has not come yet; true = an MCP tool's.
    waiting: HashMap<String, bool>,
}

impl Filter {
    fn line(&mut self, line: &str) {
        // Cheap pre-filters, so most lines are never parsed: a call names the tool; an answer is
        // parsed only when it carries an id of a call that still waits for one.
        let is_call =
            line.contains("\"Artifact\"") || line.contains("ExitPlanMode") || line.contains(MCP_PREFIX);
        let is_answer = !self.waiting.is_empty()
            && line.contains("tool_result")
            && self.waiting.keys().any(|id| line.contains(id.as_str()));
        if !is_call && !is_answer {
            return;
        }
        // B208: a 2.1.300 request blob copies the call and its answer without a time.
        if crate::transcript_records::is_api_request_line(line) {
            return;
        }
        let Ok(rec) = serde_json::from_str::<Value>(line) else {
            return;
        };
        let ts = rec.get("timestamp").and_then(|t| t.as_str()).map(str::to_string);
        let Some(content) = rec.pointer("/message/content").and_then(|c| c.as_array()) else {
            return;
        };
        for block in content {
            match block.get("type").and_then(|t| t.as_str()) {
                Some("tool_use") => self.call(block, &ts),
                Some("tool_result") => self.answer(block, rec.get("toolUseResult"), &ts),
                _ => {}
            }
        }
    }

    fn call(&mut self, block: &Value, ts: &Option<String>) {
        let name = block.get("name").and_then(|n| n.as_str()).unwrap_or("");
        let id = block.get("id").and_then(|n| n.as_str()).unwrap_or("");
        let input = block.get("input").unwrap_or(&Value::Null);
        if name == "ExitPlanMode" {
            if let Some(plan) = input.get("plan").and_then(|p| p.as_str()) {
                self.out.plan = Some(plan.to_string());
                self.out.plan_at = ts.clone();
            }
            return;
        }
        let mcp = mcp_action(name);
        if id.is_empty() || (name != "Artifact" && mcp.is_none()) {
            return;
        }
        self.waiting.insert(id.to_string(), mcp.is_some());
        self.out.records.push(ArtifactRecord {
            kind: "use".into(),
            tool_use_id: id.to_string(),
            timestamp: ts.clone(),
            input: Some(match mcp {
                Some(action) => mcp_input(action, input),
                None => pick(input, INPUT_KEYS),
            }),
            result: None,
            text: None,
            is_error: false,
        });
    }

    fn answer(&mut self, block: &Value, structured: Option<&Value>, ts: &Option<String>) {
        let id = block.get("tool_use_id").and_then(|n| n.as_str()).unwrap_or("");
        let Some(mcp) = self.waiting.remove(id) else {
            return;
        };
        let content = block.get("content");
        let (result, text) = if mcp {
            (content.and_then(mcp_result), None)
        } else {
            (
                structured.filter(|v| v.is_object()).map(|v| pick(v, RESULT_KEYS)),
                content.and_then(result_text),
            )
        };
        self.out.records.push(ArtifactRecord {
            kind: "result".into(),
            tool_use_id: id.to_string(),
            timestamp: ts.clone(),
            input: None,
            result,
            text,
            is_error: block.get("is_error").and_then(|e| e.as_bool()).unwrap_or(false),
        });
    }
}

/// Filter a transcript's lines to the Artifact calls and their answers, plus the newest plan.
#[cfg(test)]
pub fn filter_transcript<'a>(lines: impl Iterator<Item = &'a str>) -> SessionArtifacts {
    let mut f = Filter::default();
    lines.for_each(|l| f.line(l));
    f.out
}

/// The same over a file, one line in memory at a time (a transcript can be 100 MB and more).
fn filter_file(path: &Path) -> std::io::Result<SessionArtifacts> {
    let mut reader = BufReader::with_capacity(1 << 20, std::fs::File::open(path)?);
    let mut f = Filter::default();
    let mut buf = Vec::new();
    while reader.read_until(b'\n', &mut buf)? > 0 {
        f.line(&String::from_utf8_lossy(&buf));
        buf.clear();
    }
    Ok(f.out)
}

/// (size, mtime) -> the filtered result, per transcript file: a turn end that wrote nothing new
/// re-reads nothing.
type Cache = HashMap<PathBuf, (u64, Option<SystemTime>, SessionArtifacts)>;
fn cache() -> &'static Mutex<Cache> {
    static C: OnceLock<Mutex<Cache>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Read (or reuse) one transcript's artifacts. Lossy: a partly written UTF-8 tail is replaced, not an error.
pub fn read_artifacts_cached(path: &Path) -> Result<SessionArtifacts, String> {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(SessionArtifacts::default()),
        Err(e) => return Err(format!("could not read the transcript: {e}")),
    };
    let key = (meta.len(), meta.modified().ok());
    if let Some((len, mt, hit)) = cache().lock().map_err(|e| e.to_string())?.get(path) {
        if (*len, *mt) == key {
            return Ok(hit.clone());
        }
    }
    let got = filter_file(path).map_err(|e| format!("could not read the transcript: {e}"))?;
    cache()
        .lock()
        .map_err(|e| e.to_string())?
        .insert(path.to_path_buf(), (key.0, key.1, got.clone()));
    Ok(got)
}

#[tauri::command]
pub async fn session_artifacts(working_dir: String, uuid: String) -> Result<SessionArtifacts, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = crate::resume::transcript_path(&working_dir, &uuid)?;
        read_artifacts_cached(&path)
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

/// B872: what one earlier session of the same folder published or read.
#[derive(Debug, Serialize, PartialEq)]
pub struct EarlierSession {
    pub session_id: String,
    pub records: Vec<ArtifactRecord>,
}

/// Every other transcript in the folder that has artifacts. One file after another on one thread:
/// the folder can hold gigabytes, and only the first reading costs that (the cache keeps the rest).
fn earlier_in(dir: &Path, current: &str) -> Vec<EarlierSession> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<EarlierSession> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "jsonl"))
        .filter_map(|p| {
            let session_id = p.file_stem()?.to_str()?.to_string();
            if session_id == current {
                return None;
            }
            let records = read_artifacts_cached(&p)
                .inspect_err(|e| log::warn!("[artifacts] {session_id}: {e}"))
                .ok()?
                .records;
            (!records.is_empty()).then_some(EarlierSession { session_id, records })
        })
        .collect();
    out.sort_by(|a, b| a.session_id.cmp(&b.session_id));
    out
}

/// B872: the artifacts of the folder's other sessions, read when the panel is opened.
#[tauri::command]
pub async fn earlier_artifacts(working_dir: String, uuid: String) -> Result<Vec<EarlierSession>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = crate::resume::project_transcripts_dir(&working_dir)?;
        let started = std::time::Instant::now();
        let got = earlier_in(&dir, &uuid);
        log::info!(
            "[artifacts] {} earlier session(s) in {} ms",
            got.len(),
            started.elapsed().as_millis()
        );
        Ok(got)
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

/// The largest page the preview loads (the Artifact tool's own page limit is 16 MB).
pub const PREVIEW_MAX_BYTES: u64 = 16 * 1024 * 1024;

/// The scheme the preview frame loads from (`lcpreview://localhost/<token>`, on Windows
/// `http://lcpreview.localhost/<token>`).
pub const PREVIEW_SCHEME: &str = "lcpreview";

fn absolute_in(path: &str, working_dir: Option<&Path>) -> Option<PathBuf> {
    let p = Path::new(path.trim());
    if p.is_absolute() {
        Some(crate::path::normalize_lexically(p))
    } else {
        working_dir.map(|wd| crate::path::normalize_lexically(&wd.join(p)))
    }
}

/// Which file a preview may load. Pure apart from the filesystem checks:
///  - `requested` must be one of the files the session's Artifact calls named (`named`), both
///    resolved against the session's folder;
///  - the CANONICAL path (symlinks followed) must be an existing `.html` / `.htm` file of at most
///    16 MB - so a link named `.html` that points at anything else is refused.
pub fn preview_target(
    requested: &str,
    working_dir: Option<&Path>,
    named: &[String],
) -> Result<PathBuf, String> {
    let want = absolute_in(requested, working_dir).ok_or("a relative path needs the session's folder")?;
    let listed = named
        .iter()
        .filter_map(|n| absolute_in(n, working_dir))
        .any(|n| n == want);
    if !listed {
        return Err("this session's transcript does not name that page as an artifact".into());
    }
    crate::path::refuse_remote_path(&want.to_string_lossy())?;
    let canon = std::fs::canonicalize(&want).map_err(|e| format!("the page is not on disk: {e}"))?;
    let ext = canon
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    if !matches!(ext.as_deref(), Some("html") | Some("htm")) {
        return Err("only an .html page can be previewed".into());
    }
    let meta = std::fs::metadata(&canon).map_err(|e| format!("the page is not readable: {e}"))?;
    if !meta.is_file() {
        return Err("not a file".into());
    }
    if meta.len() > PREVIEW_MAX_BYTES {
        return Err("the page is larger than 16 MB".into());
    }
    Ok(canon)
}

/// token -> (session id, canonical file): what the scheme may serve, right now.
type Allowed = HashMap<String, (String, PathBuf)>;
fn allowed() -> &'static Mutex<Allowed> {
    static A: OnceLock<Mutex<Allowed>> = OnceLock::new();
    A.get_or_init(|| Mutex::new(HashMap::new()))
}

/// B273: a random token (uuid v4, 122 random bits), not a hash of guessable inputs.
fn token_for(_session: &str, _path: &Path) -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// Admit one page to the allow-list; returns the token the frame loads.
pub fn admit(session_id: &str, canon: PathBuf) -> Result<String, String> {
    let mut map = allowed().lock().map_err(|e| e.to_string())?;
    if let Some((tok, _)) = map.iter().find(|(_, (s, p))| s == session_id && *p == canon) {
        return Ok(tok.clone());
    }
    let tok = token_for(session_id, &canon);
    map.insert(tok.clone(), (session_id.to_string(), canon));
    Ok(tok)
}

/// Drop a session's admitted pages (the panel closed, the session ended).
pub fn release(session_id: &str) -> usize {
    let Ok(mut map) = allowed().lock() else { return 0 };
    let before = map.len();
    map.retain(|_, (s, _)| s != session_id);
    before - map.len()
}

/// The file behind a token, if it is still admitted.
pub fn lookup(token: &str) -> Option<PathBuf> {
    allowed().lock().ok()?.get(token).map(|(_, p)| p.clone())
}

/// What the frame loads (`token` on the `lcpreview` scheme) and the canonical page (for "Open in browser").
#[derive(Debug, Serialize)]
pub struct PreviewGrant {
    pub token: String,
    pub path: String,
}

/// Admit ONE local page the session's transcript names; returns its token for the `lcpreview` scheme.
#[tauri::command]
pub async fn allow_artifact_preview(
    path: String,
    working_dir: String,
    session_id: String,
    // B872: the earlier session whose transcript names the page (default: this one)
    source_session: Option<String>,
) -> Result<PreviewGrant, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = source_session.as_deref().unwrap_or(&session_id);
        let transcript = crate::resume::transcript_path(&working_dir, source)?;
        let named = read_artifacts_cached(&transcript)?.named_files();
        let wd = crate::path::resolve_working_dir(&working_dir);
        let canon = preview_target(&path, Some(&wd), &named)?;
        let token = admit(&session_id, canon.clone())?;
        Ok(PreviewGrant {
            token,
            path: canon.to_string_lossy().into_owned(),
        })
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

#[tauri::command(async)]
pub fn release_artifact_previews(session_id: String) -> usize {
    release(&session_id)
}

/// B273 (audit 2): may this request be served? The page belongs inside the Artifacts panel's frame
/// only: loaded top-level, Tauri 2 counts a registered custom scheme as a local origin with IPC.
/// So a `Sec-Fetch-Dest` that names anything but a frame (`document` above all) is refused.
/// A request WITHOUT the header is served: WebView2's WebResourceRequested and WKWebView's
/// WKURLSchemeHandler do not promise to expose the Fetch Metadata headers on a custom scheme, and
/// refusing there would blank the panel. A top-level load is stopped by the navigation allow-list
/// on every window too (`navigation_allowed` in lib.rs), and every page goes out with a sandbox CSP
/// (opaque origin), so this check is one layer of three.
pub(crate) fn preview_request_allowed(sec_fetch_dest: Option<&str>) -> bool {
    match sec_fetch_dest.map(str::trim) {
        None | Some("") => true,
        Some(dest) => dest.eq_ignore_ascii_case("iframe") || dest.eq_ignore_ascii_case("frame"),
    }
}

/// B273 (audit 2): sent with every served page - scripts and forms run, but in an opaque origin
/// (no `allow-same-origin`), and the body is never sniffed into another type.
pub(crate) const PREVIEW_CSP: &str = "sandbox allow-scripts allow-forms allow-popups";

/// The `lcpreview` scheme: serves an admitted page by its token, and nothing else.
pub fn serve(request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let dest = request
        .headers()
        .get("Sec-Fetch-Dest")
        .and_then(|v| v.to_str().ok());
    if !preview_request_allowed(dest) {
        return tauri::http::Response::builder()
            .status(403)
            .header("Content-Type", "text/plain")
            .body(b"the preview loads only inside the Artifacts panel".to_vec())
            .unwrap_or_default();
    }
    let token = request.uri().path().trim_start_matches('/');
    let not_found = || {
        tauri::http::Response::builder()
            .status(404)
            .header("Content-Type", "text/plain")
            .body(b"not admitted".to_vec())
            .unwrap_or_default()
    };
    let Some(path) = lookup(token) else {
        return not_found();
    };
    match std::fs::read(&path) {
        Ok(bytes) => tauri::http::Response::builder()
            .header("Content-Type", "text/html; charset=utf-8")
            .header("Cache-Control", "no-store")
            .header("Content-Security-Policy", PREVIEW_CSP)
            .header("X-Content-Type-Options", "nosniff")
            .body(bytes)
            .unwrap_or_default(),
        Err(_) => not_found(),
    }
}

/// A neutral fixture shaped like real records (structure copied from a real transcript; every value
/// replaced).
#[cfg(test)]
pub(crate) fn fixture_lines() -> Vec<String> {
    use serde_json::json;
    vec![
        json!({"type":"assistant","timestamp":"2026-10-13T10:00:00Z","message":{"content":[{"type":"tool_use","id":"tu_1","name":"Artifact","input":{"file_path":"/tmp/alpha/page.html","icon":"chart","description":"A page"}}]}}).to_string(),
        json!({"type":"user","timestamp":"2026-10-13T10:00:02Z","toolUseResult":{"url":"https://claude.ai/artifact/aaa","path":"/tmp/alpha/page.html","title":"Alpha page","updated":false,"instructions":"long text not kept"},"message":{"content":[{"type":"tool_result","tool_use_id":"tu_1","content":"Published https://claude.ai/artifact/aaa"}]}}).to_string(),
        json!({"type":"assistant","timestamp":"2026-10-13T10:05:00Z","message":{"content":[{"type":"tool_use","id":"tu_2","name":"Artifact","input":{"action":"read","url":"https://claude.ai/artifact/bbb"}}]}}).to_string(),
        json!({"type":"user","timestamp":"2026-10-13T10:05:01Z","message":{"content":[{"type":"tool_result","tool_use_id":"tu_2","content":[{"type":"text","text":"Beta notes, read"}]}]}}).to_string(),
        json!({"type":"assistant","timestamp":"2026-10-13T10:06:00Z","message":{"content":[{"type":"tool_use","id":"tu_3","name":"Bash","input":{"command":"ls"}}]}}).to_string(),
        json!({"type":"user","timestamp":"2026-10-13T10:06:01Z","message":{"content":[{"type":"tool_result","tool_use_id":"tu_3","content":"x"}]}}).to_string(),
        json!({"type":"assistant","timestamp":"2026-10-13T10:07:00Z","message":{"content":[{"type":"tool_use","id":"tu_4","name":"ExitPlanMode","input":{"plan":"## Plan\n1. one"}}]}}).to_string(),
        "not json".to_string(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// B273: the preview token is random (32 hex chars), so the same page twice gets two tokens.
    #[test]
    fn b273_preview_tokens_are_random() {
        let p = Path::new("/opt/alpha/page.html");
        let (a, b) = (token_for("s", p), token_for("s", p));
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn keeps_artifact_calls_and_their_answers_only() {
        let lines = fixture_lines();
        let got = filter_transcript(lines.iter().map(String::as_str));
        let kinds: Vec<(&str, &str)> = got
            .records
            .iter()
            .map(|r| (r.kind.as_str(), r.tool_use_id.as_str()))
            .collect();
        assert_eq!(
            kinds,
            vec![
                ("use", "tu_1"),
                ("result", "tu_1"),
                ("use", "tu_2"),
                ("result", "tu_2")
            ]
        );
        let r = got.records[1].result.as_ref().unwrap();
        assert_eq!(r["url"], "https://claude.ai/artifact/aaa");
        assert_eq!(r["path"], "/tmp/alpha/page.html");
        assert!(r.get("instructions").is_none());
        assert_eq!(got.records[2].input.as_ref().unwrap()["action"], "read");
        assert!(got.records[0].input.as_ref().unwrap().get("icon").is_none());
        assert_eq!(got.records[3].text.as_deref(), Some("Beta notes, read"));
        assert_eq!(got.plan.as_deref(), Some("## Plan\n1. one"));
        assert_eq!(
            got.named_files(),
            vec!["/tmp/alpha/page.html", "/tmp/alpha/page.html"]
        );
    }

    /// Records shaped like the MCP server's real ones (values replaced).
    fn mcp_lines() -> Vec<String> {
        use serde_json::json;
        let call = |id: &str, tool: &str, input: Value| {
            json!({"type":"assistant","timestamp":"2026-12-20T06:35:00Z","message":{"content":[{"type":"tool_use","id":id,"name":format!("mcp__claude-artifacts__{tool}"),"input":input}]}}).to_string()
        };
        let answer = |id: &str, text: String| {
            let parts =
                json!([{"type":"text","text":text},{"type":"text","text":"When you tell the user ..."}]);
            json!({"type":"user","timestamp":"2026-12-20T06:36:00Z","toolUseResult":parts,"message":{"content":[{"type":"tool_result","tool_use_id":id,"content":parts}]}}).to_string()
        };
        let summary = |url: &str, title: &str| {
            json!({"contract":"0.0.0","slug":"s-1","title":title,"url":url,"version":"v1"}).to_string()
        };
        vec![
            call("m1", "guide", json!({"topic":"pages"})),
            answer("m1", "see https://claude.ai/artifact/guideLink".into()),
            call(
                "m2",
                "publish_files",
                json!({"title":"Alpha","files":[{"as":"a.mp4","path":"/w/a.mp4"},{"as":"index.html","path":"/w/index.html"}]}),
            ),
            answer("m2", summary("https://claude.ai/artifact/mcpOne", "Alpha")),
            call("m3", "edit_version", json!({"slug":"s-1","edits":[]})),
            answer("m3", summary("https://claude.ai/artifact/mcpOne", "Alpha 2")),
            call("m4", "read_artifact", json!({"slug":"s-2"})),
            answer(
                "m4",
                format!(
                    "{}\n<html><a href=\"https://claude.ai/artifact/otherPage\">",
                    json!({"notice":"n","slug":"s-2"})
                ),
            ),
        ]
    }

    #[test]
    fn b872_the_mcp_tools_are_listed_like_the_built_in_one() {
        let lines = mcp_lines();
        let got = filter_transcript(lines.iter().map(String::as_str));
        let ids: Vec<&str> = got.records.iter().map(|r| r.tool_use_id.as_str()).collect();
        assert_eq!(
            ids,
            ["m2", "m2", "m3", "m3", "m4", "m4"],
            "a guide is no artifact"
        );
        let input = got.records[0].input.as_ref().unwrap();
        assert_eq!(input["action"], "publish");
        assert_eq!(input["file_path"], "/w/index.html");
        assert_eq!(
            got.records[1].result.as_ref().unwrap()["url"],
            "https://claude.ai/artifact/mcpOne"
        );
        assert_eq!(got.records[3].result.as_ref().unwrap()["title"], "Alpha 2");
        // a page that was read brings its own links: none of them is its address
        let read = &got.records[5];
        assert!(read.text.is_none());
        assert!(read.result.as_ref().unwrap().get("url").is_none());
        assert_eq!(got.named_files(), ["/w/index.html"]);
    }

    #[test]
    fn b872_the_folders_other_sessions_are_listed() {
        let dir = scratch("earlier");
        std::fs::write(dir.join("now.jsonl"), mcp_lines().join("\n")).unwrap();
        std::fs::write(dir.join("old.jsonl"), fixture_lines().join("\n")).unwrap();
        std::fs::write(dir.join("plain.jsonl"), "{}\n").unwrap();
        std::fs::write(dir.join("notes.txt"), mcp_lines().join("\n")).unwrap();
        let got = earlier_in(&dir, "now");
        let ids: Vec<&str> = got.iter().map(|s| s.session_id.as_str()).collect();
        assert_eq!(ids, ["old"]);
        assert_eq!(got[0].records.len(), 4);
        assert!(earlier_in(&dir.join("missing"), "now").is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The cost of a real folder's first reading: MIZAR_ARTIFACTS_DIR=<dir> cargo test --release
    /// b872_measure -- --ignored --nocapture
    #[test]
    #[ignore]
    fn b872_measure() {
        let dir = PathBuf::from(std::env::var("MIZAR_ARTIFACTS_DIR").unwrap());
        for round in ["first", "cached"] {
            let t = std::time::Instant::now();
            let got = earlier_in(&dir, "none");
            let n: usize = got.iter().map(|s| s.records.len()).sum();
            println!(
                "{round}: {} sessions, {n} records, {} ms",
                got.len(),
                t.elapsed().as_millis()
            );
        }
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lc-art-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_preview_admits_only_a_named_existing_html_page() {
        let dir = scratch("named");
        let page = dir.join("page.html");
        std::fs::write(&page, "<p>hi</p>").unwrap();
        let other = dir.join("notes.txt");
        std::fs::write(&other, "x").unwrap();
        let named = vec![
            page.to_string_lossy().into_owned(),
            "notes.txt".into(),
            "gone.html".into(),
        ];
        assert!(preview_target(page.to_str().unwrap(), None, &named).is_ok());
        // relative, resolved against the session's folder
        assert!(preview_target("page.html", Some(&dir), &["page.html".into()]).is_ok());
        assert!(preview_target("notes.txt", Some(&dir), &named).is_err());
        assert!(preview_target("gone.html", Some(&dir), &named).is_err());
        // finding 6: a page the transcript does not name is refused, even an existing .html
        let unnamed = dir.join("elsewhere.html");
        std::fs::write(&unnamed, "<p>x</p>").unwrap();
        let err = preview_target(unnamed.to_str().unwrap(), None, &named).unwrap_err();
        assert!(err.contains("does not name"), "{err}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_named_html_to_another_file_is_refused() {
        let dir = scratch("link");
        let secret = dir.join("id_secret");
        std::fs::write(&secret, "PRIVATE").unwrap();
        let link = dir.join("x.html");
        std::os::unix::fs::symlink(&secret, &link).unwrap();
        let named = vec![link.to_string_lossy().into_owned()];
        let err = preview_target(link.to_str().unwrap(), None, &named).unwrap_err();
        assert!(err.contains(".html"), "{err}");
        // a link to a real page is fine - the CANONICAL page is what is served
        let page = dir.join("real.html");
        std::fs::write(&page, "<p>ok</p>").unwrap();
        let ok_link = dir.join("y.html");
        std::os::unix::fs::symlink(&page, &ok_link).unwrap();
        let canon = preview_target(
            ok_link.to_str().unwrap(),
            None,
            &[ok_link.to_string_lossy().into_owned()],
        )
        .unwrap();
        assert_eq!(canon, std::fs::canonicalize(&page).unwrap());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_allow_list_is_per_session_and_released() {
        let dir = scratch("allow");
        let page = dir.join("p.html");
        std::fs::write(&page, "<p>p</p>").unwrap();
        let canon = std::fs::canonicalize(&page).unwrap();
        let t1 = admit("sess-a", canon.clone()).unwrap();
        assert_eq!(
            admit("sess-a", canon.clone()).unwrap(),
            t1,
            "the same page keeps its token"
        );
        let t2 = admit("sess-b", canon.clone()).unwrap();
        assert_eq!(lookup(&t1), Some(canon.clone()));
        assert_eq!(release("sess-a"), 1);
        assert_eq!(lookup(&t1), None);
        assert_eq!(lookup(&t2), Some(canon));
        assert_eq!(lookup("not-a-token"), None);
        release("sess-b");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_read_is_lossy_and_cached_by_size_and_mtime() {
        let dir = scratch("cache");
        let t = dir.join("t.jsonl");
        let mut bytes = fixture_lines().join("\n").into_bytes();
        bytes.extend_from_slice(b"\n{\"half\":\"\xE2\x82"); // a half-written UTF-8 tail
        std::fs::write(&t, &bytes).unwrap();
        let a = read_artifacts_cached(&t).unwrap();
        assert_eq!(a.records.len(), 4);
        let b = read_artifacts_cached(&t).unwrap();
        assert_eq!(a, b);
        assert!(read_artifacts_cached(&dir.join("missing.jsonl"))
            .unwrap()
            .records
            .is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// B273 (audit 2): the page is served to the panel's frame only, sandboxed and never sniffed.
    #[test]
    fn the_preview_is_served_to_a_frame_only_and_sandboxed() {
        assert!(preview_request_allowed(Some("iframe")));
        assert!(preview_request_allowed(Some("IFrame")));
        assert!(preview_request_allowed(Some("frame")));
        assert!(preview_request_allowed(None));
        assert!(preview_request_allowed(Some(" ")));
        assert!(!preview_request_allowed(Some("document")));
        assert!(!preview_request_allowed(Some("script")));
        assert!(!preview_request_allowed(Some("empty")));

        let dir = scratch("serve");
        let page = dir.join("s.html");
        std::fs::write(&page, "<p>s</p>").unwrap();
        let token = admit("sess-serve", std::fs::canonicalize(&page).unwrap()).unwrap();
        let req = |dest: Option<&str>| {
            let mut b = tauri::http::Request::builder().uri(format!("lcpreview://localhost/{token}"));
            if let Some(d) = dest {
                b = b.header("Sec-Fetch-Dest", d);
            }
            b.body(Vec::new()).unwrap()
        };
        let top = serve(&req(Some("document")));
        assert_eq!(top.status(), 403);
        assert_ne!(top.body().as_slice(), b"<p>s</p>");
        for dest in [Some("iframe"), None] {
            let ok = serve(&req(dest));
            assert_eq!(ok.status(), 200);
            assert_eq!(ok.body().as_slice(), b"<p>s</p>");
            assert_eq!(ok.headers()["Content-Security-Policy"], PREVIEW_CSP);
            assert_eq!(ok.headers()["X-Content-Type-Options"], "nosniff");
        }
        release("sess-serve");
        std::fs::remove_dir_all(&dir).ok();
    }
}
