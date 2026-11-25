//! B624: a small capped local history of the window's view, in every build (the flight recorder,
//! B642, is his dev / build:exe copy only; this is what a stranger's report can carry). One JSONL
//! file next to the app log, written with the recorder's rolling writer: the app's start, the view
//! ready (how long it took, its heap), a crash the recovery acted on (B609: which part, what was
//! done) and a freeze the page measured (how long, what it was running). [`MAX_BYTES`] rolls it to
//! the `.1` file: at most twice that on disk. Nothing leaves the machine: Report a problem reads the
//! last [`REPORT_LINES`] and scrubs paths and tokens before they are written into the report.

use serde_json::Value;
use std::path::{Path, PathBuf};

pub const FILE: &str = "view-history.jsonl";
const OLD_FILE: &str = "view-history.1.jsonl";
pub const MAX_BYTES: u64 = 64 * 1024;
/// What Report a problem carries.
pub const REPORT_LINES: usize = 30;
/// What the page may write (the rest is the backend's own).
const PAGE_KINDS: [&str; 2] = ["ready", "stall"];
/// A page note longer than this is refused (the history stays small whatever the page sends).
const MAX_NOTE: usize = 1024;

pub(crate) fn note_in(dir: &Path, kind: &str, fields: Value) -> std::io::Result<()> {
    let line = crate::flight_recorder::line(kind, fields);
    crate::flight_recorder::append_rolling(dir, FILE, OLD_FILE, &[line], MAX_BYTES)
}

/// The last `n` lines, the rolled file first.
pub(crate) fn tail_in(dir: &Path, n: usize) -> Vec<String> {
    let read = |f: &str| std::fs::read_to_string(dir.join(f)).unwrap_or_default();
    let both = format!("{}{}", read(OLD_FILE), read(FILE));
    let lines: Vec<String> = both
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(str::to_owned)
        .collect();
    lines[lines.len().saturating_sub(n)..].to_vec()
}

/// The page's note, checked: a known kind and a small object, else refused.
pub(crate) fn page_note_in(dir: &Path, kind: &str, fields: Value) -> Result<(), String> {
    if !PAGE_KINDS.contains(&kind) {
        return Err(format!("view history: '{kind}' is not a page note"));
    }
    if !fields.is_object() || fields.to_string().len() > MAX_NOTE {
        return Err("view history: a note is a small object".into());
    }
    note_in(dir, kind, fields).map_err(|e| e.to_string())
}

pub(crate) fn dir_of(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path().app_log_dir().ok()
}

/// A note from the backend (the start, a crash); a failure to write is only logged.
pub(crate) fn note(app: &tauri::AppHandle, kind: &str, fields: Value) {
    let Some(dir) = dir_of(app) else { return };
    if let Err(e) = note_in(&dir, kind, fields) {
        log::warn!("view_history: could not write a '{kind}' note: {e}");
    }
}

#[tauri::command]
pub async fn view_history_note(app: tauri::AppHandle, kind: String, fields: Value) -> Result<(), String> {
    let dir = dir_of(&app).ok_or("no log folder")?;
    tauri::async_runtime::spawn_blocking(move || page_note_in(&dir, &kind, fields))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn dir(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("b624-{name}-{}", uuid::Uuid::new_v4()))
    }

    /// E19 B624: the history keeps the start, the view's ready, a crash and a freeze, in order.
    #[test]
    fn e19_the_history_keeps_what_happened_in_order() {
        let d = dir("order");
        note_in(&d, "start", json!({ "version": "0.1.0" })).unwrap();
        page_note_in(&d, "ready", json!({ "ms": 812, "heap_kb": 40960 })).unwrap();
        note_in(&d, "crash", json!({ "failure": "renderer", "action": "reload" })).unwrap();
        page_note_in(
            &d,
            "stall",
            json!({ "ms": 7200, "doing": "TimerHandler:setTimeout" }),
        )
        .unwrap();
        let kinds: Vec<String> = tail_in(&d, 10)
            .iter()
            .map(|l| {
                serde_json::from_str::<Value>(l).unwrap()["k"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect();
        assert_eq!(kinds, ["start", "ready", "crash", "stall"]);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// E19 B624: the page writes only its own kinds, small; the file stays capped.
    #[test]
    fn e19_the_page_writes_only_small_notes_and_the_file_stays_capped() {
        let d = dir("cap");
        assert!(page_note_in(&d, "crash", json!({})).is_err());
        assert!(page_note_in(&d, "stall", json!("text")).is_err());
        assert!(page_note_in(&d, "stall", json!({ "doing": "x".repeat(2000) })).is_err());
        for i in 0..2000 {
            page_note_in(&d, "stall", json!({ "ms": 5000 + i, "doing": "y".repeat(40) })).unwrap();
        }
        let size = |f: &str| std::fs::metadata(d.join(f)).map(|m| m.len()).unwrap_or(0);
        assert!(size(FILE) + size(OLD_FILE) <= 2 * MAX_BYTES + 1024);
        assert_eq!(tail_in(&d, REPORT_LINES).len(), REPORT_LINES);
        assert!(tail_in(&d, 1)[0].contains("6999"));
        let _ = std::fs::remove_dir_all(&d);
    }
}
