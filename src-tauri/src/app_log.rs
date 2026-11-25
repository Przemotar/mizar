//! T1805 (s848): the app log keeps its evidence.
//!
//! The owner killed a broken launcher and restarted it; the new run's log held only the restart,
//! so the crash left no trace. `tauri-plugin-log`'s default rotation (`KeepOne`, 40 KB) DELETES
//! the log file once it reaches the size cap - at startup as well as mid-run. Two changes:
//!
//! 1. Before the logger opens its file, the previous run's log is shifted to `<name>.1.log`
//!    (older runs to `.2` .. `.KEEP_RUNS`, the oldest dropped), so one file = one run and a
//!    restart never touches the last run's lines.
//! 2. `log_frontend_error` lets the webview write its own crashes (error boundary,
//!    `window.onerror`, unhandled rejections) into that same file.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// How many previous runs are kept next to the live log.
pub const KEEP_RUNS: usize = 5;

/// In-run cap for the live log file; past it the plugin archives it under a dated name.
pub const MAX_LOG_BYTES: u128 = 10 * 1024 * 1024;

fn numbered(dir: &Path, stem: &str, n: usize) -> PathBuf {
    dir.join(format!("{stem}.{n}.log"))
}

/// Shift `<stem>.log` to `<stem>.1.log`, `.1` to `.2`, ... keeping `keep` previous runs.
/// A missing or empty live log is left alone (nothing to preserve). Never truncates a file.
pub fn rotate_previous_run(dir: &Path, stem: &str, keep: usize) -> io::Result<()> {
    let live = dir.join(format!("{stem}.log"));
    let has_content = fs::metadata(&live).map(|m| m.len() > 0).unwrap_or(false);
    if !has_content || keep == 0 {
        return Ok(());
    }
    let oldest = numbered(dir, stem, keep);
    if oldest.exists() {
        fs::remove_file(&oldest)?;
    }
    for n in (1..keep).rev() {
        let from = numbered(dir, stem, n);
        if from.exists() {
            fs::rename(&from, numbered(dir, stem, n + 1))?;
        }
    }
    fs::rename(&live, numbered(dir, stem, 1))
}

/// The plugin that rotates the previous run's log. It must be registered BEFORE
/// `tauri_plugin_log`: plugins initialise in registration order, and the logger opens (and
/// appends to) the live file in its own setup.
pub fn rotate_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("log-rotate")
        .setup(|app, _api| {
            use tauri::Manager;
            if let Ok(dir) = app.path().app_log_dir() {
                // The plugin's default file name is the package name; keep the two in step.
                let stem = app.package_info().name.clone();
                if let Err(e) = rotate_previous_run(&dir, &stem, KEEP_RUNS) {
                    // The logger is not up yet; stderr is the only channel left.
                    eprintln!("log rotation failed in {}: {e}", dir.display());
                }
            }
            Ok(())
        })
        .build()
}

/// T1822 B2 row 8 (s849): the stamp every app-log line starts with - LOCAL time, with its UTC
/// offset in the line (`[2026-09-23][04:09:07+02:00]`). The plugin's default was UTC with no
/// offset, which the owner read as local time (open since s825 N2).
pub fn log_line_prefix<Tz: chrono::TimeZone>(now: &chrono::DateTime<Tz>) -> String
where
    Tz::Offset: std::fmt::Display,
{
    now.format("[%Y-%m-%d][%H:%M:%S%:z]").to_string()
}

/// A frontend crash, written into the app log (T1805). `source` names the catcher
/// (`error-boundary` / `window.onerror` / `unhandledrejection`).
#[tauri::command]
pub async fn log_frontend_error(source: String, message: String) {
    log::error!(target: "frontend", "[{source}] {message}");
}

/// A known-benign frontend warning (T1822 B2 row 3), written once per session at INFO so it
/// never spends the frontend's error cap.
#[tauri::command]
pub async fn log_frontend_info(message: String) {
    log::info!(target: "frontend", "{message}");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lc-app-log-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn read(p: PathBuf) -> String {
        fs::read_to_string(p).unwrap()
    }

    /// T1822 B2 row 8 (s849): the owner reads local time; the plugin's default stamp was UTC with
    /// no offset, so a 02:09 line meant 04:09 on his clock and nothing in the line said so.
    #[test]
    fn a_log_line_carries_local_time_with_its_utc_offset() {
        use chrono::TimeZone;
        let warsaw_summer = chrono::FixedOffset::east_opt(2 * 3600).unwrap();
        let t = warsaw_summer.with_ymd_and_hms(2026, 9, 23, 4, 9, 7).unwrap();
        assert_eq!(log_line_prefix(&t), "[2026-09-23][04:09:07+02:00]");
        let utc = chrono::Utc.with_ymd_and_hms(2026, 9, 23, 2, 9, 7).unwrap();
        assert_eq!(log_line_prefix(&utc), "[2026-09-23][02:09:07+00:00]");
    }

    #[test]
    fn a_restart_keeps_the_previous_run() {
        let dir = scratch("restart");
        fs::write(dir.join("App.log"), "run 1 crash line\n").unwrap();
        rotate_previous_run(&dir, "App", KEEP_RUNS).unwrap();
        assert!(!dir.join("App.log").exists());
        assert_eq!(read(dir.join("App.1.log")), "run 1 crash line\n");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn older_runs_shift_and_the_oldest_beyond_keep_is_dropped() {
        let dir = scratch("shift");
        for run in 1..=7 {
            fs::write(dir.join("App.log"), format!("run {run}\n")).unwrap();
            rotate_previous_run(&dir, "App", 3).unwrap();
        }
        assert_eq!(read(dir.join("App.1.log")), "run 7\n");
        assert_eq!(read(dir.join("App.2.log")), "run 6\n");
        assert_eq!(read(dir.join("App.3.log")), "run 5\n");
        assert!(!dir.join("App.4.log").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn an_empty_or_missing_log_rotates_nothing() {
        let dir = scratch("empty");
        rotate_previous_run(&dir, "App", KEEP_RUNS).unwrap();
        fs::write(dir.join("App.1.log"), "kept\n").unwrap();
        fs::write(dir.join("App.log"), "").unwrap();
        rotate_previous_run(&dir, "App", KEEP_RUNS).unwrap();
        // An empty live file must not push a real previous run down the list.
        assert_eq!(read(dir.join("App.1.log")), "kept\n");
        assert!(!dir.join("App.2.log").exists());
        let _ = fs::remove_dir_all(dir);
    }
}
