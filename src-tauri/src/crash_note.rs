//! B609: after the view crashed, offer a prefilled "Report a problem" (no telemetry: B428).
//!
//! `webview_recovery` writes one small note when it acts on a dead webview (reloaded the page, or
//! gave up and offered a restart): when, which part failed, what was done. The page that comes back
//! (the reload, or the app after the restart) takes the note once at start (`take_crash_note`) and
//! says so in a row under the top bar, with "Report a problem" opening the report with the words
//! filled in; the report carries the log's last lines, the recovery's own line among them. Nothing
//! leaves the machine unless he sends the report. A note older than [`MAX_AGE_H`] is dropped unsaid.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const FILE: &str = "last-webview-crash.json";
/// A crash older than this is not brought up any more.
const MAX_AGE_H: i64 = 24;

#[derive(Debug, Serialize, Deserialize, PartialEq, Clone)]
pub struct CrashNote {
    /// RFC 3339.
    pub at: String,
    /// "renderer" | "browser".
    pub failure: String,
    /// "reload" | "restart offered".
    pub action: String,
}

fn path_in(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
pub(crate) fn write_in(dir: &Path, failure: &str, action: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let note = CrashNote {
        at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        failure: failure.to_string(),
        action: action.to_string(),
    };
    std::fs::write(path_in(dir), serde_json::to_vec(&note).unwrap_or_default())
}

/// The note, once: read and removed; None when there is none, it does not parse, or it is stale.
pub(crate) fn take_in(dir: &Path) -> Option<CrashNote> {
    let p = path_in(dir);
    let bytes = std::fs::read(&p).ok()?;
    let _ = std::fs::remove_file(&p);
    let note: CrashNote = serde_json::from_slice(&bytes).ok()?;
    let at = chrono::DateTime::parse_from_rfc3339(&note.at).ok()?;
    (chrono::Utc::now().signed_duration_since(at) <= chrono::Duration::hours(MAX_AGE_H)).then_some(note)
}

fn dir_of(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path().app_data_dir().ok()
}

/// Called by the recovery when it acted; a failure to write is only logged.
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
pub(crate) fn note(app: &tauri::AppHandle, failure: &str, action: &str) {
    // B624: every crash the recovery acts on also joins the view's history
    crate::view_history::note(
        app,
        "crash",
        serde_json::json!({ "failure": failure, "action": action }),
    );
    let Some(dir) = dir_of(app) else { return };
    if let Err(e) = write_in(&dir, failure, action) {
        log::warn!("crash_note: could not write the note: {e}");
    }
}

/// Async (s691): a file read and remove, off the main thread.
#[tauri::command]
pub async fn take_crash_note(app: tauri::AppHandle) -> Option<CrashNote> {
    let dir = dir_of(&app)?;
    tauri::async_runtime::spawn_blocking(move || take_in(&dir))
        .await
        .ok()
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("b609-{name}-{}", uuid::Uuid::new_v4()))
    }

    /// E7: the page that comes back after a crash learns of it once, then never again.
    #[test]
    fn e7_a_crash_is_said_once_after_the_view_comes_back() {
        let d = dir("once");
        write_in(&d, "renderer", "reload").unwrap();
        let n = take_in(&d).expect("the note");
        assert_eq!((n.failure.as_str(), n.action.as_str()), ("renderer", "reload"));
        assert_eq!(take_in(&d), None);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_stale_or_broken_note_is_dropped_unsaid() {
        let d = dir("stale");
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(
            path_in(&d),
            r#"{"at":"2020-01-01T00:00:00Z","failure":"browser","action":"restart offered"}"#,
        )
        .unwrap();
        assert_eq!(take_in(&d), None);
        assert!(!path_in(&d).exists());
        std::fs::write(path_in(&d), "not json").unwrap();
        assert_eq!(take_in(&d), None);
        let _ = std::fs::remove_dir_all(&d);
    }
}
