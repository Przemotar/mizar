//! B297 (docs/statusline-feed/SPEC.md): the readings the statusline shim stores, read, parsed and
//! pushed to the UI. Claude Code pipes one JSON to its statusLine command after every API response
//! (300 ms debounce, also at `/compact`, a `refreshInterval` tick and a rate-limit reset), and that
//! JSON is the only first-hand source of the 5h / 7d limits and of the pane's context, model,
//! effort, cost and cache state. The shim (`statusline_shim.rs`) writes it whole to
//! `<state dir>/statusline/<session-uuid>.json` (`~/.claude-launcher` for the shipped identity;
//! `app_identity`); this module turns a file into a
//! `StatuslineReading` (every field optional: absent = unknown, never zero), lists them for the UI
//! and watches the folder so a new reading reaches the window the moment it lands.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::Emitter;

use crate::statusline_shim::{feed_dir, file_age_seconds, is_tmp_name, ReadingFile};

/// The event a new or changed reading is pushed on: payload = the `StatuslineReading`.
pub(crate) const EVENT: &str = "lc-statusline";

/// Past this much silence a reading is not THIS MOMENT's figure (a closed session's last file was
/// shown as live). Claude Code redraws its statusline at least every message; past three minutes
/// the reading is still shown, marked and with its age.
pub(crate) const STALE_SECS: i64 = 180;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ModelInfo {
    pub id: Option<String>,
    pub display_name: Option<String>,
}

/// `context_window`: the share from Claude Code's own formula (input + cache reads + cache writes,
/// no output), the window it divides by (200k, or 1M for extended-context models).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ContextWindow {
    pub used_pct: Option<f64>,
    pub size: Option<u64>,
    pub total_input: Option<u64>,
    pub total_output: Option<u64>,
    /// `current_usage` was not null: a real API response measured this. It is null before the
    /// first call of a session and right after `/compact`, until the next call.
    pub measured: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PromptCache {
    pub warm: Option<bool>,
    /// Claude Code saw caching on this session's provider (without it `warm` says nothing).
    pub caching_observed: Option<bool>,
    /// RFC 3339.
    pub expires_at: Option<String>,
    pub hit_ratio: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct LimitWindow {
    pub pct: Option<f64>,
    /// RFC 3339. Claude Code sends Unix epoch seconds (the documented form); 2.1.278 sent an ISO
    /// string. Both are accepted (B296: the string parser dropped every numeric value to null).
    pub resets_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RateLimits {
    pub five_hour: LimitWindow,
    pub seven_day: LimitWindow,
}

/// One session's latest statusline, as the UI sees it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct StatuslineReading {
    /// RFC-3339 instant the shim wrote it.
    pub at: String,
    pub session_uuid: String,
    /// How old the FILE is when it is read, in seconds (a property of the read, not of the write).
    pub age_seconds: Option<i64>,
    /// Past `STALE_SECS`: the last thing Claude Code said, not what it says now.
    pub stale: bool,
    pub model: ModelInfo,
    pub context_window: ContextWindow,
    pub cost_usd: Option<f64>,
    pub effort: Option<String>,
    pub fast_mode: Option<bool>,
    pub thinking: Option<bool>,
    pub prompt_cache: PromptCache,
    pub session_name: Option<String>,
    pub exceeds_200k: Option<bool>,
    pub rate_limits: RateLimits,
    /// Claude Code's own version string, for the cc-update skill's payload check.
    pub cc_version: Option<String>,
}

/// An instant Claude Code sends as epoch seconds (number) or as an ISO string, as RFC 3339.
pub(crate) fn instant_to_rfc3339(v: Option<&serde_json::Value>) -> Option<String> {
    let v = v?;
    if let Some(n) = v.as_f64() {
        let secs = n.floor() as i64;
        // A millisecond stamp would land in the year 50000+: read it as ms (defensive, unmeasured).
        let secs = if secs > 100_000_000_000 { secs / 1000 } else { secs };
        return chrono::DateTime::from_timestamp(secs, 0).map(|d| d.to_rfc3339());
    }
    let s = v.as_str()?.trim();
    if s.is_empty() {
        return None;
    }
    // B299 (12): a string that is no instant is unknown, not passed on for the UI to misread.
    chrono::DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|d| d.to_rfc3339())
}

fn get<'a>(v: &'a serde_json::Value, path: &[&str]) -> Option<&'a serde_json::Value> {
    let mut cur = v;
    for key in path {
        cur = cur.get(key)?;
    }
    if cur.is_null() {
        None
    } else {
        Some(cur)
    }
}

fn f64_at(v: &serde_json::Value, path: &[&str]) -> Option<f64> {
    get(v, path)?.as_f64()
}
fn u64_at(v: &serde_json::Value, path: &[&str]) -> Option<u64> {
    let x = get(v, path)?;
    x.as_u64().or_else(|| x.as_f64().map(|f| f.max(0.0) as u64))
}
fn str_at(v: &serde_json::Value, path: &[&str]) -> Option<String> {
    let s = get(v, path)?.as_str()?.trim();
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}
fn bool_at(v: &serde_json::Value, path: &[&str]) -> Option<bool> {
    get(v, path)?.as_bool()
}

/// Claude Code's statusline JSON -> the reading's fields. Pure; `at` / `session_uuid` / age come
/// from the envelope and the file.
pub(crate) fn parse_payload(payload: &serde_json::Value) -> StatuslineReading {
    let limit = |name: &str| LimitWindow {
        pct: f64_at(payload, &["rate_limits", name, "used_percentage"]),
        resets_at: instant_to_rfc3339(get(payload, &["rate_limits", name, "resets_at"])),
    };
    StatuslineReading {
        at: String::new(),
        session_uuid: String::new(),
        age_seconds: None,
        stale: false,
        model: ModelInfo {
            id: str_at(payload, &["model", "id"]),
            display_name: str_at(payload, &["model", "display_name"]),
        },
        context_window: ContextWindow {
            used_pct: f64_at(payload, &["context_window", "used_percentage"]),
            size: u64_at(payload, &["context_window", "context_window_size"]),
            total_input: u64_at(payload, &["context_window", "total_input_tokens"]),
            total_output: u64_at(payload, &["context_window", "total_output_tokens"]),
            measured: get(payload, &["context_window", "current_usage"]).is_some_and(|u| u.is_object()),
        },
        cost_usd: f64_at(payload, &["cost", "total_cost_usd"]),
        effort: str_at(payload, &["effort", "level"]),
        fast_mode: bool_at(payload, &["fast_mode"]),
        thinking: bool_at(payload, &["thinking", "enabled"]),
        prompt_cache: PromptCache {
            warm: bool_at(payload, &["prompt_cache", "warm"]),
            caching_observed: bool_at(payload, &["prompt_cache", "caching_observed"]),
            expires_at: instant_to_rfc3339(get(payload, &["prompt_cache", "expires_at"])),
            hit_ratio: f64_at(payload, &["prompt_cache", "hit_ratio"]),
        },
        session_name: str_at(payload, &["session_name"]),
        exceeds_200k: bool_at(payload, &["exceeds_200k_tokens"]),
        rate_limits: RateLimits {
            five_hour: limit("five_hour"),
            seven_day: limit("seven_day"),
        },
        cc_version: str_at(payload, &["version"]),
    }
}

/// One file's text -> a reading, aged. None when the text is not a reading file.
pub(crate) fn parse_reading_file(text: &str, age_seconds: Option<i64>) -> Option<StatuslineReading> {
    let file: ReadingFile = serde_json::from_str(text).ok()?;
    let mut r = parse_payload(&file.payload);
    r.at = file.at;
    r.session_uuid = file.session_uuid;
    Some(with_age(r, age_seconds))
}

/// Stamp a reading with how old its FILE is, and whether that makes it stale. No age = unknown,
/// marked stale rather than shown as this minute's figure.
pub(crate) fn with_age(mut reading: StatuslineReading, age_seconds: Option<i64>) -> StatuslineReading {
    match age_seconds {
        Some(a) => {
            let age = a.max(0);
            reading.age_seconds = Some(age);
            reading.stale = age > STALE_SECS;
        }
        None => {
            reading.age_seconds = None;
            reading.stale = true;
        }
    }
    reading
}

/// A finished reading file (not a `.tmp`, a `.json`).
pub(crate) fn is_reading_file(path: &Path) -> bool {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    name.ends_with(".json") && !is_tmp_name(&name)
}

/// Read one reading file from disk, aged from its mtime.
pub(crate) fn read_reading(path: &Path) -> Option<StatuslineReading> {
    if !is_reading_file(path) {
        return None;
    }
    let text = std::fs::read_to_string(path).ok()?;
    let age = std::fs::metadata(path).ok().and_then(|m| file_age_seconds(&m));
    parse_reading_file(&text, age)
}

/// Every reading in the folder, one per session, aged.
pub(crate) fn read_all_readings() -> Vec<StatuslineReading> {
    let Some(dir) = feed_dir() else { return Vec::new() };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|e| read_reading(&e.path()))
        .collect()
}

/// Every session's current reading: the UI's initial load, and its fallback refresh.
#[tauri::command]
pub async fn cc_statusline_readings() -> Vec<StatuslineReading> {
    tauri::async_runtime::spawn_blocking(read_all_readings)
        .await
        .unwrap_or_default()
}

/// Coalesce window for the watcher: a shim write is a create + write + rename, and Claude Code
/// debounces at 300 ms, so 100 ms folds one write's events into one read.
const DEBOUNCE_MS: u64 = 100;

/// Every folder watcher the app runs, kept alive for the app's life (a dropped watcher stops).
static WATCHERS: parking_lot::Mutex<Vec<notify::RecommendedWatcher>> = parking_lot::Mutex::new(Vec::new());

/// The one folder-watcher scaffold: watch `dir`, keep the paths `keep` accepts, and hand each
/// settled batch to `on_settled` on a thread named `thread`. A batch starts at a path's first
/// event and takes every distinct path of the next `settle` (a write is several events). The
/// watcher lives for the app's life. Err: the watcher did not start or the folder cannot be
/// watched, in words for the caller's log line.
pub(crate) fn watch_folder(
    thread: &str,
    dir: &Path,
    mode: notify::RecursiveMode,
    settle: std::time::Duration,
    keep: impl Fn(&Path) -> bool + Send + 'static,
    mut on_settled: impl FnMut(Vec<PathBuf>) + Send + 'static,
) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel::<PathBuf>();
    let mut watcher = notify::recommended_watcher(move |res: Result<notify::Event, notify::Error>| {
        if let Ok(ev) = res {
            for p in ev.paths {
                if keep(&p) {
                    let _ = tx.send(p);
                }
            }
        }
    })
    .map_err(|e| format!("watcher did not start ({e})"))?;
    notify::Watcher::watch(&mut watcher, dir, mode)
        .map_err(|e| format!("cannot watch {} ({e})", dir.display()))?;
    WATCHERS.lock().push(watcher);
    std::thread::Builder::new()
        .name(thread.into())
        .spawn(move || {
            while let Ok(first) = rx.recv() {
                let mut changed: Vec<PathBuf> = vec![first];
                let deadline = std::time::Instant::now() + settle;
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
                on_settled(changed);
            }
        })
        .map(|_| ())
        .map_err(|e| format!("watcher thread did not start ({e})"))
}

/// Watch the readings folder and push each changed file as `EVENT`. The folder is created first
/// (a watch on a missing folder fails). A watcher that cannot start is logged once; the UI's poll
/// tick still reads the files.
pub(crate) fn start_watcher(app: tauri::AppHandle) {
    let Some(dir) = feed_dir() else { return };
    if let Err(e) = std::fs::create_dir_all(&dir) {
        log::warn!("statusline feed: cannot create {}: {e}", dir.display());
        return;
    }
    let watched = watch_folder(
        "statusline-feed",
        &dir,
        notify::RecursiveMode::NonRecursive,
        std::time::Duration::from_millis(DEBOUNCE_MS),
        is_reading_file,
        move |changed| {
            for p in changed {
                if let Some(reading) = read_reading(&p) {
                    let _ = app.emit(EVENT, &reading);
                }
            }
        },
    );
    if let Err(e) = watched {
        log::warn!("statusline feed: {e}; the poll tick carries on");
    }
}

#[cfg(test)]
mod watch_folder_test;

#[cfg(test)]
mod tests {
    use super::*;

    /// The sample payload of Claude Code's statusline docs (code.claude.com/docs/en/statusline),
    /// trimmed to the fields the launcher reads; `resets_at` as epoch seconds.
    const DOCS_SAMPLE: &str = r#"{
      "model": {"id": "claude-opus-5", "display_name": "Opus 5"},
      "version": "2.1.309",
      "cost": {"total_cost_usd": 0.01234, "total_duration_ms": 45000},
      "context_window": {
        "total_input_tokens": 15500, "total_output_tokens": 1200,
        "context_window_size": 200000, "used_percentage": 8, "remaining_percentage": 92,
        "current_usage": {"input_tokens": 8500, "output_tokens": 1200,
          "cache_creation_input_tokens": 5000, "cache_read_input_tokens": 2000}
      },
      "exceeds_200k_tokens": false,
      "prompt_cache": {"warm": true, "caching_observed": true, "ttl": "1h",
        "expires_at": 1738429200, "hit_ratio": 0.91},
      "fast_mode": false,
      "effort": {"level": "high"},
      "thinking": {"enabled": true},
      "session_name": "my-app",
      "rate_limits": {
        "five_hour": {"used_percentage": 23.5, "resets_at": 1738425600},
        "seven_day": {"used_percentage": 41.2, "resets_at": 1738857600}
      }
    }"#;

    #[test]
    fn b297_parses_the_docs_sample_payload() {
        let v: serde_json::Value = serde_json::from_str(DOCS_SAMPLE).unwrap();
        let r = parse_payload(&v);
        assert_eq!(r.model.id.as_deref(), Some("claude-opus-5"));
        assert_eq!(r.model.display_name.as_deref(), Some("Opus 5"));
        assert_eq!(r.context_window.used_pct, Some(8.0));
        assert_eq!(r.context_window.size, Some(200_000));
        assert_eq!(r.context_window.total_input, Some(15_500));
        assert!(r.context_window.measured);
        assert_eq!(r.cost_usd, Some(0.01234));
        assert_eq!(r.effort.as_deref(), Some("high"));
        assert_eq!(r.fast_mode, Some(false));
        assert_eq!(r.thinking, Some(true));
        assert_eq!(r.prompt_cache.warm, Some(true));
        assert_eq!(r.prompt_cache.hit_ratio, Some(0.91));
        assert_eq!(
            r.prompt_cache.expires_at.as_deref(),
            Some("2025-02-01T17:00:00+00:00")
        );
        assert_eq!(r.session_name.as_deref(), Some("my-app"));
        assert_eq!(r.exceeds_200k, Some(false));
        assert_eq!(r.cc_version.as_deref(), Some("2.1.309"));
        assert_eq!(r.rate_limits.five_hour.pct, Some(23.5));
        // B296: epoch seconds become an RFC 3339 instant instead of null.
        assert_eq!(
            r.rate_limits.five_hour.resets_at.as_deref(),
            Some("2025-02-01T16:00:00+00:00")
        );
        assert_eq!(
            r.rate_limits.seven_day.resets_at.as_deref(),
            Some("2025-02-06T16:00:00+00:00")
        );
    }

    #[test]
    fn b296_an_iso_string_reset_is_kept_and_normalised() {
        let v: serde_json::Value = serde_json::from_str(
            r#"{"rate_limits":{"five_hour":{"used_percentage":46.2,"resets_at":"2026-09-20T12:00:00Z"}}}"#,
        )
        .unwrap();
        let r = parse_payload(&v);
        assert_eq!(
            r.rate_limits.five_hour.resets_at.as_deref(),
            Some("2026-09-20T12:00:00+00:00")
        );
        assert_eq!(r.rate_limits.seven_day.pct, None);
        assert_eq!(r.rate_limits.seven_day.resets_at, None);
    }

    #[test]
    fn a_payload_without_a_field_is_unknown_not_zero() {
        let v: serde_json::Value = serde_json::from_str(r#"{"model":{"id":"x"}}"#).unwrap();
        let r = parse_payload(&v);
        assert_eq!(r.rate_limits, RateLimits::default());
        assert_eq!(r.context_window.used_pct, None);
        assert!(!r.context_window.measured);
        assert_eq!(r.cost_usd, None);
    }

    #[test]
    fn a_null_current_usage_is_not_measured_and_a_1m_window_is_read() {
        let v: serde_json::Value = serde_json::from_str(
            r#"{"context_window":{"used_percentage":0,"context_window_size":1000000,"current_usage":null}}"#,
        )
        .unwrap();
        let r = parse_payload(&v);
        assert!(!r.context_window.measured);
        assert_eq!(r.context_window.size, Some(1_000_000));
        assert_eq!(r.context_window.used_pct, Some(0.0));
    }

    #[test]
    fn a_reading_file_is_parsed_with_its_envelope_and_age() {
        let text = format!(
            r#"{{"at":"2026-10-23T08:00:00+00:00","session_uuid":"abc-123","payload":{}}}"#,
            DOCS_SAMPLE
        );
        let r = parse_reading_file(&text, Some(2)).unwrap();
        assert_eq!(r.at, "2026-10-23T08:00:00+00:00");
        assert_eq!(r.session_uuid, "abc-123");
        assert_eq!(r.age_seconds, Some(2));
        assert!(!r.stale);
        assert!(parse_reading_file("{\"at\":\"x\"}", Some(1)).is_none());
        assert!(parse_reading_file("garbage", Some(1)).is_none());
    }

    #[test]
    fn an_old_reading_is_reported_stale_with_its_age() {
        let base = StatuslineReading::default();
        let fresh = with_age(base.clone(), Some(2));
        assert_eq!(fresh.age_seconds, Some(2));
        assert!(!fresh.stale);
        assert!(!with_age(base.clone(), Some(STALE_SECS)).stale);
        let old = with_age(base.clone(), Some(4 * 60 * 60));
        assert!(old.stale);
        assert_eq!(with_age(base.clone(), Some(-50)).age_seconds, Some(0));
        let unknown = with_age(base, None);
        assert!(unknown.stale);
        assert_eq!(unknown.age_seconds, None);
    }

    #[test]
    fn tmp_files_are_not_readings() {
        assert!(is_reading_file(Path::new("/opt/x/abc.json")));
        assert!(!is_reading_file(Path::new("/opt/x/abc.json.tmp")));
        assert!(!is_reading_file(Path::new("/opt/x/abc.json.tmp-4242")));
        assert!(!is_reading_file(Path::new("/opt/x/notes.txt")));
    }

    #[test]
    fn a_millisecond_stamp_is_read_as_milliseconds() {
        let v = serde_json::json!(1738425600000u64);
        assert_eq!(
            instant_to_rfc3339(Some(&v)).as_deref(),
            Some("2025-02-01T16:00:00+00:00")
        );
        assert_eq!(instant_to_rfc3339(Some(&serde_json::json!(""))), None);
        // B299 (12): an unparseable string is unknown, not passed through verbatim.
        assert_eq!(instant_to_rfc3339(Some(&serde_json::json!("soon"))), None);
        assert_eq!(instant_to_rfc3339(None), None);
    }
}
