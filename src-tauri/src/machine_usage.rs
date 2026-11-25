//! B452 (report 2026-11-02-0954): the spend rate counts EVERY Claude Code session and subagent on the
//! machine, not only the sessions Mizar runs. Claude Code writes each API call's token usage into
//! the session's transcript (`<config>/projects/<project>/<session>.jsonl`; a subagent's into
//! `<session>/subagents/agent-*.jsonl`). This module reads those lines and hands the UI one record per
//! API call; the UI prices them (`src/lib/spend-rate.ts`, the capabilities price table).
//!
//! Cost on the machine: one folder walk at start (only files written in the last `WINDOW_MS`, the
//! window the rate looks at), then a recursive watcher marks changed files and a debounced pass reads
//! each one from where it stopped - never a rescan. A file seen for the first time is read from at
//! most its last `FIRST_READ_MAX` bytes. Records are deduplicated per file by `message.id` +
//! `requestId` (Claude Code repeats a call's usage on every content block of the message).

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::Emitter;

/// Pushed with a batch of new records.
pub const EVENT: &str = "lc-machine-usage";
/// The rate's longest look-back (its minute buckets keep 75 min): older usage is not read.
pub const WINDOW_MS: i64 = 75 * 60 * 1000;
/// A file met for the first time is read from at most this many bytes before its end.
const FIRST_READ_MAX: u64 = 8 * 1024 * 1024;
/// Call ids remembered per file.
const SEEN_MAX: usize = 512;
/// The watcher's events for one write burst fold into one pass.
const DEBOUNCE_MS: u64 = 1000;

/// One API call's usage, as the UI's `ingestUsage` takes it.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct UsageRecord {
    /// The session the call belongs to (a subagent's calls count under its parent session).
    pub session_id: String,
    /// The project folder's name (the last part of the session's cwd), for the hover's list.
    pub project: String,
    pub api_call_id: String,
    pub at_ms: i64,
    pub model: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_creation_tokens: u64,
    pub cache_creation_1h: u64,
    /// The call came from a subagent's transcript.
    pub subagent: bool,
}

#[derive(Default)]
struct FileState {
    offset: u64,
    seen: VecDeque<String>,
}

/// The reader's memory: where each file was left, and the records of the window (for the UI's
/// first load: records pushed before it listened are not lost).
#[derive(Default)]
pub struct Tailer {
    files: HashMap<PathBuf, FileState>,
    recent: VecDeque<UsageRecord>,
}

impl Tailer {
    /// Reads what is new in `path`; returns the new records (already in `recent`).
    pub fn read_file(&mut self, path: &Path, now_ms: i64) -> Vec<UsageRecord> {
        let Ok(mut f) = std::fs::File::open(path) else {
            return Vec::new();
        };
        let Ok(len) = f.metadata().map(|m| m.len()) else {
            return Vec::new();
        };
        let first = !self.files.contains_key(path);
        let st = self.files.entry(path.to_path_buf()).or_default();
        if len < st.offset {
            // rewritten or truncated: start again
            st.offset = 0;
        }
        let mut start = st.offset;
        let mut skip_partial = false;
        if first && len > FIRST_READ_MAX {
            start = len - FIRST_READ_MAX;
            skip_partial = true;
        }
        if start >= len {
            return Vec::new();
        }
        if f.seek(SeekFrom::Start(start)).is_err() {
            return Vec::new();
        }
        let mut buf = Vec::with_capacity((len - start) as usize);
        if f.take(len - start).read_to_end(&mut buf).is_err() {
            return Vec::new();
        }
        // only whole lines; a line still being written is read next time
        let Some(last_nl) = buf.iter().rposition(|&b| b == b'\n') else {
            return Vec::new();
        };
        let mut body = &buf[..=last_nl];
        if skip_partial {
            match body.iter().position(|&b| b == b'\n') {
                Some(i) => body = &body[i + 1..],
                None => body = &[],
            }
        }
        st.offset = start + last_nl as u64 + 1;
        let subagent = is_subagent_file(path);
        let fallback_session = session_of_path(path);
        let since = now_ms - WINDOW_MS;
        let mut out = Vec::new();
        for line in body.split(|&b| b == b'\n') {
            let Ok(text) = std::str::from_utf8(line) else {
                continue;
            };
            let Some(rec) = parse_line(text, subagent, fallback_session.as_deref()) else {
                continue;
            };
            if rec.at_ms < since || st.seen.contains(&rec.api_call_id) {
                continue;
            }
            st.seen.push_back(rec.api_call_id.clone());
            if st.seen.len() > SEEN_MAX {
                st.seen.pop_front();
            }
            out.push(rec);
        }
        self.recent.extend(out.iter().cloned());
        while self.recent.front().is_some_and(|r| r.at_ms < since) {
            self.recent.pop_front();
        }
        out
    }

    /// The records of the window, oldest first.
    pub fn recent(&self, now_ms: i64) -> Vec<UsageRecord> {
        let since = now_ms - WINDOW_MS;
        self.recent.iter().filter(|r| r.at_ms >= since).cloned().collect()
    }
}

/// `<project>/<session>/subagents/agent-*.jsonl`
fn is_subagent_file(path: &Path) -> bool {
    path.parent()
        .and_then(|p| p.file_name())
        .is_some_and(|n| n == "subagents")
}

/// The session a transcript belongs to: its file stem, or for a subagent's file the session folder.
fn session_of_path(path: &Path) -> Option<String> {
    if is_subagent_file(path) {
        path.parent()?.parent()?.file_name()?.to_str().map(str::to_string)
    } else {
        path.file_stem()?.to_str().map(str::to_string)
    }
}

/// One transcript line as a usage record: an assistant message with `usage`. The cheap substring
/// checks skip the other lines without parsing them.
pub fn parse_line(line: &str, subagent: bool, fallback_session: Option<&str>) -> Option<UsageRecord> {
    if !line.contains("\"usage\"") || !line.contains("\"assistant\"") {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
        return None;
    }
    let msg = v.get("message")?;
    let usage = msg.get("usage")?;
    let model = msg.get("model").and_then(|m| m.as_str()).unwrap_or("");
    // Claude Code's own placeholder replies (an error, an interrupt) cost nothing
    if model.is_empty() || model == "<synthetic>" {
        return None;
    }
    let at_ms = v
        .get("timestamp")
        .and_then(|t| t.as_str())
        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
        .map(|t| t.timestamp_millis())?;
    let num = |k: &str| usage.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
    let tier = |k: &str| {
        usage
            .get("cache_creation")
            .and_then(|c| c.get(k))
            .and_then(|x| x.as_u64())
            .unwrap_or(0)
    };
    let msg_id = msg.get("id").and_then(|x| x.as_str()).unwrap_or("");
    let req_id = v.get("requestId").and_then(|x| x.as_str()).unwrap_or("");
    let api_call_id = if msg_id.is_empty() && req_id.is_empty() {
        v.get("uuid").and_then(|x| x.as_str()).unwrap_or("").to_string()
    } else {
        format!("{msg_id}:{req_id}")
    };
    if api_call_id.is_empty() {
        return None;
    }
    // a subagent's lines carry its PARENT's sessionId; the file path says the same when it is absent
    let session_id = v
        .get("sessionId")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| fallback_session.map(str::to_string))?;
    let project = v
        .get("cwd")
        .and_then(|x| x.as_str())
        .and_then(|c| c.rsplit(['/', '\\']).find(|p| !p.is_empty()))
        .unwrap_or("")
        .to_string();
    let rec = UsageRecord {
        session_id,
        project,
        api_call_id,
        at_ms,
        model: model.to_string(),
        input_tokens: num("input_tokens"),
        output_tokens: num("output_tokens"),
        cache_read_tokens: num("cache_read_input_tokens"),
        cache_creation_tokens: num("cache_creation_input_tokens"),
        cache_creation_1h: tier("ephemeral_1h_input_tokens"),
        subagent,
    };
    if rec.input_tokens + rec.output_tokens + rec.cache_read_tokens + rec.cache_creation_tokens == 0 {
        return None;
    }
    Some(rec)
}

/// Every transcript under `projects` written since `since` (a project's sessions and their
/// subagents' files; nothing deeper).
pub fn recent_transcripts(projects: &Path, since: std::time::SystemTime) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let fresh = |p: &Path| {
        std::fs::metadata(p)
            .and_then(|m| m.modified())
            .is_ok_and(|t| t >= since)
    };
    let Ok(projects_iter) = std::fs::read_dir(projects) else {
        return out;
    };
    for proj in projects_iter.flatten() {
        let proj = proj.path();
        // a project folder untouched since `since` holds nothing newer (its files' writes touch it on
        // create only, so this is a hint, not a filter: sessions are checked one by one below)
        let Ok(entries) = std::fs::read_dir(&proj) else {
            continue;
        };
        for e in entries.flatten() {
            let p = e.path();
            if p.extension().is_some_and(|x| x == "jsonl") {
                if fresh(&p) {
                    out.push(p);
                }
            } else if p.is_dir() {
                let sub = p.join("subagents");
                if let Ok(agents) = std::fs::read_dir(&sub) {
                    for a in agents.flatten() {
                        let ap = a.path();
                        if ap.extension().is_some_and(|x| x == "jsonl") && fresh(&ap) {
                            out.push(ap);
                        }
                    }
                }
            }
        }
    }
    out
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn projects_dir() -> Option<PathBuf> {
    crate::model::cc_user_dir().map(|d| d.join("projects"))
}

static TAILER: std::sync::OnceLock<parking_lot::Mutex<Tailer>> = std::sync::OnceLock::new();
static WATCHER: std::sync::OnceLock<parking_lot::Mutex<Option<notify::RecommendedWatcher>>> =
    std::sync::OnceLock::new();

fn tailer() -> &'static parking_lot::Mutex<Tailer> {
    TAILER.get_or_init(|| parking_lot::Mutex::new(Tailer::default()))
}

/// The window's records, for the UI's first load (the push carries the rest).
/// Async: the lock can wait on the reader's first pass over the window's transcripts.
#[tauri::command]
pub async fn machine_usage_recent() -> Vec<UsageRecord> {
    tauri::async_runtime::spawn_blocking(|| tailer().lock().recent(now_ms()))
        .await
        .unwrap_or_default()
}

/// The first walk, then the watcher. Runs on its own thread; a missing folder or a watcher that
/// cannot start is logged once and the rate shows what it has.
pub(crate) fn start(app: tauri::AppHandle) {
    let Some(dir) = projects_dir() else { return };
    std::thread::Builder::new()
        .name("machine-usage".into())
        .spawn(move || {
            let since = std::time::SystemTime::now() - std::time::Duration::from_millis(WINDOW_MS as u64);
            let files = recent_transcripts(&dir, since);
            let mut first = Vec::new();
            {
                let mut t = tailer().lock();
                let now = now_ms();
                for f in &files {
                    first.extend(t.read_file(f, now));
                }
            }
            log::info!("machine usage: {} transcript(s) of the last 75 min, {} call(s)", files.len(), first.len());
            if !first.is_empty() {
                let _ = app.emit(EVENT, &first);
            }
            let (tx, rx) = std::sync::mpsc::channel::<PathBuf>();
            let watcher = notify::recommended_watcher(move |res: Result<notify::Event, notify::Error>| {
                if let Ok(ev) = res {
                    for p in ev.paths {
                        if p.extension().is_some_and(|x| x == "jsonl") {
                            let _ = tx.send(p);
                        }
                    }
                }
            });
            let mut watcher = match watcher {
                Ok(w) => w,
                Err(e) => {
                    log::warn!("machine usage: watcher did not start ({e}); the rate shows Mizar's start-up read only");
                    return;
                }
            };
            if let Err(e) = notify::Watcher::watch(&mut watcher, &dir, notify::RecursiveMode::Recursive) {
                log::warn!("machine usage: cannot watch {} ({e})", dir.display());
                return;
            }
            let _ = WATCHER.set(parking_lot::Mutex::new(Some(watcher)));
            while let Ok(first_path) = rx.recv() {
                let mut changed = vec![first_path];
                let deadline = std::time::Instant::now() + std::time::Duration::from_millis(DEBOUNCE_MS);
                while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
                    match rx.recv_timeout(left) {
                        Ok(p) => {
                            if !changed.contains(&p) {
                                changed.push(p);
                            }
                        }
                        Err(_) => break,
                    }
                }
                let batch = {
                    let mut t = tailer().lock();
                    let now = now_ms();
                    changed.iter().flat_map(|p| t.read_file(p, now)).collect::<Vec<_>>()
                };
                if !batch.is_empty() {
                    let _ = app.emit(EVENT, &batch);
                }
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn line(session: &str, id: &str, req: &str, ts: &str, model: &str, out: u64) -> String {
        format!(
            r#"{{"type":"assistant","sessionId":"{session}","cwd":"/mock/projects/alpha","requestId":"{req}","timestamp":"{ts}","message":{{"id":"{id}","model":"{model}","usage":{{"input_tokens":3,"cache_read_input_tokens":1000,"cache_creation_input_tokens":200,"cache_creation":{{"ephemeral_1h_input_tokens":50}},"output_tokens":{out}}},"content":[{{"type":"text"}}]}}}}"#
        )
    }

    fn ms(ts: &str) -> i64 {
        chrono::DateTime::parse_from_rfc3339(ts)
            .unwrap()
            .timestamp_millis()
    }

    #[test]
    fn parses_an_assistant_usage_line() {
        let r = parse_line(
            &line(
                "s1",
                "msg_1",
                "req_1",
                "2026-11-02T10:00:00.000Z",
                "claude-opus-5-5",
                40,
            ),
            false,
            None,
        )
        .unwrap();
        assert_eq!(r.session_id, "s1");
        assert_eq!(r.project, "alpha");
        assert_eq!(r.api_call_id, "msg_1:req_1");
        assert_eq!(r.model, "claude-opus-5-5");
        assert_eq!(
            (
                r.input_tokens,
                r.output_tokens,
                r.cache_read_tokens,
                r.cache_creation_tokens,
                r.cache_creation_1h
            ),
            (3, 40, 1000, 200, 50)
        );
        assert!(!r.subagent);
    }

    #[test]
    fn skips_other_lines_synthetic_replies_and_empty_usage() {
        assert!(parse_line(r#"{"type":"user","message":{"content":"hi"}}"#, false, None).is_none());
        assert!(parse_line(
            &line("s1", "m", "r", "2026-11-02T10:00:00.000Z", "<synthetic>", 5),
            false,
            None
        )
        .is_none());
        let zero = r#"{"type":"assistant","sessionId":"s","timestamp":"2026-11-02T10:00:00.000Z","message":{"id":"m","model":"claude-opus-5-5","usage":{"input_tokens":0,"output_tokens":0}}}"#;
        assert!(parse_line(zero, false, None).is_none());
        assert!(parse_line("not json \"usage\" \"assistant\"", false, None).is_none());
    }

    #[test]
    fn reads_only_new_whole_lines_deduplicates_and_keeps_the_window() {
        let dir = std::env::temp_dir().join(format!("b452-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("s1.jsonl");
        let now = ms("2026-11-02T10:30:00.000Z");
        let old = line(
            "s1",
            "msg_0",
            "req_0",
            "2026-11-02T08:00:00.000Z",
            "claude-opus-5-5",
            9,
        );
        let a = line(
            "s1",
            "msg_1",
            "req_1",
            "2026-11-02T10:00:00.000Z",
            "claude-opus-5-5",
            10,
        );
        let a_again = line(
            "s1",
            "msg_1",
            "req_1",
            "2026-11-02T10:00:00.100Z",
            "claude-opus-5-5",
            10,
        );
        std::fs::write(&p, format!("{old}\n{a}\n{a_again}\n")).unwrap();
        let mut t = Tailer::default();
        let got = t.read_file(&p, now);
        assert_eq!(
            got.len(),
            1,
            "the 08:00 call is outside the window; the repeat block is one call"
        );
        assert_eq!(got[0].output_tokens, 10);
        // a half-written line waits; nothing is read twice
        let b = line(
            "s1",
            "msg_2",
            "req_2",
            "2026-11-02T10:10:00.000Z",
            "claude-sonnet-5-5",
            20,
        );
        let (head, tail) = b.split_at(30);
        let mut f = std::fs::OpenOptions::new().append(true).open(&p).unwrap();
        write!(f, "{head}").unwrap();
        assert!(t.read_file(&p, now).is_empty());
        writeln!(f, "{tail}").unwrap();
        let got = t.read_file(&p, now);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].model, "claude-sonnet-5-5");
        assert!(t.read_file(&p, now).is_empty());
        assert_eq!(t.recent(now).len(), 2);
        assert_eq!(t.recent(now + WINDOW_MS).len(), 0, "the window moves on");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_subagent_file_counts_under_its_parent_session() {
        let dir = std::env::temp_dir().join(format!("b452-sub-{}", std::process::id()));
        let sub = dir.join("proj").join("parent-1").join("subagents");
        std::fs::create_dir_all(&sub).unwrap();
        let p = sub.join("agent-a1.jsonl");
        // no sessionId on the line: the folder names the parent
        let l = r#"{"type":"assistant","cwd":"C:\\mock\\beta","requestId":"r9","timestamp":"2026-11-02T10:00:00.000Z","message":{"id":"m9","model":"claude-haiku-5-5","usage":{"input_tokens":5,"output_tokens":7}}}"#;
        std::fs::write(&p, format!("{l}\n")).unwrap();
        let mut t = Tailer::default();
        let got = t.read_file(&p, ms("2026-11-02T10:05:00.000Z"));
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].session_id, "parent-1");
        assert_eq!(got[0].project, "beta");
        assert!(got[0].subagent);
        let found = recent_transcripts(
            &dir,
            std::time::SystemTime::now() - std::time::Duration::from_secs(60),
        );
        assert_eq!(found, vec![p.clone()]);
        std::fs::remove_dir_all(&dir).ok();
    }
}
