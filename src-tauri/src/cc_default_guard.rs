//! B255 (owner 2026-10-19: "it changes, but at once restores it globally and breaks nothing"): the
//! launcher switches a live session with `/model <id>` / `/effort <level>`, and Claude Code ALSO
//! saves that as the user-wide default in `~/.claude/settings.json` ("saved as your default for new
//! sessions"). A QA run's `/model haiku` left the owner's default on Haiku and two later sessions of
//! other agents started on it.
//!
//! The guard takes the file's text before the command goes out and watches it; when Claude Code's
//! write lands, the guarded keys go back. MEASURED on 2.1.303 (isolated CLAUDE_CONFIG_DIR, two live
//! sessions): after `/model haiku` and an immediate restore to `opus`, the switched session kept
//! answering on Haiku, and the other running session stayed on Opus - so the restore keeps the
//! per-session switch and touches nothing else.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::Emitter;

/// The keys `/model` and `/effort` write (MEASURED: `model`, `effortLevel`, per-model `modelSettings`).
const GUARDED: [&str; 3] = ["model", "effortLevel", "modelSettings"];
/// How long a guard watches for Claude Code's write (it lands within a second; `/effort` may wait on
/// its own confirmation first).
const WATCH: Duration = Duration::from_secs(90);
/// After a restore, a short tail in case Claude Code writes the same change twice.
const TAIL: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(150);

pub(crate) const RESTORED_EVENT: &str = "cc-global-default:restored";
pub(crate) const FAILED_EVENT: &str = "cc-global-default:failed";

struct Guard {
    /// The settings text before the first guarded command; `None` = the file did not exist.
    snapshot: Option<String>,
    until: Instant,
}

/// One guard at a time: a second command inside the window extends the first guard instead of
/// snapshotting the file Claude Code has just changed (that snapshot would "restore" the change).
static ACTIVE: Mutex<Option<Guard>> = Mutex::new(None);

fn settings_path() -> Option<PathBuf> {
    Some(dirs::home_dir()?.join(".claude").join("settings.json"))
}

fn guarded_values(doc: &serde_json::Value) -> [Option<&serde_json::Value>; 3] {
    GUARDED.map(|k| doc.get(k))
}

/// Pure core: the text to write so the guarded keys read as in `snapshot`, or `None` when nothing is
/// to be done (unchanged, or `current` is not valid JSON yet - a write in progress, try again).
/// When only guarded keys changed, the snapshot TEXT comes back byte for byte (the operator's key
/// order and spacing kept); when something else changed meanwhile, only the guarded keys are put
/// back into the current document.
pub(crate) fn restore_text(snapshot: Option<&str>, current: &str) -> Option<String> {
    let cur: serde_json::Value = serde_json::from_str(current).ok()?;
    let snap: serde_json::Value = match snapshot {
        Some(s) => serde_json::from_str(s).ok()?,
        None => serde_json::json!({}),
    };
    if guarded_values(&cur) == guarded_values(&snap) {
        return None;
    }
    let others = |doc: &serde_json::Value| -> serde_json::Map<String, serde_json::Value> {
        doc.as_object()
            .map(|o| {
                o.iter()
                    .filter(|(k, _)| !GUARDED.contains(&k.as_str()))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect()
            })
            .unwrap_or_default()
    };
    if let Some(s) = snapshot {
        if others(&cur) == others(&snap) {
            return Some(s.to_string());
        }
    }
    let mut out = cur.as_object()?.clone();
    for k in GUARDED {
        match snap.get(k) {
            Some(v) => {
                out.insert(k.to_string(), v.clone());
            }
            None => {
                out.remove(k);
            }
        }
    }
    serde_json::to_string_pretty(&serde_json::Value::Object(out)).ok()
}

/// Arm the guard right before the launcher sends `/model` or `/effort` to a live session.
#[tauri::command]
pub(crate) async fn guard_cc_global_default(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || arm(app))
        .await
        .map_err(|e| format!("guard_cc_global_default task: {e}"))?
}

fn arm(app: tauri::AppHandle) -> Result<(), String> {
    let path = settings_path().ok_or("no home dir")?;
    let mut active = ACTIVE.lock().map_err(|e| format!("guard lock: {e}"))?;
    if let Some(g) = active.as_mut() {
        g.until = Instant::now() + WATCH;
        return Ok(());
    }
    let snapshot = match std::fs::read_to_string(&path) {
        Ok(t) => Some(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("read {path:?}: {e}")),
    };
    *active = Some(Guard {
        snapshot,
        until: Instant::now() + WATCH,
    });
    drop(active);
    std::thread::spawn(move || watch(app, path));
    Ok(())
}

fn watch(app: tauri::AppHandle, path: PathBuf) {
    loop {
        std::thread::sleep(POLL);
        let Ok(mut active) = ACTIVE.lock() else { return };
        let Some(g) = active.as_mut() else { return };
        if Instant::now() > g.until {
            *active = None;
            return;
        }
        let Ok(current) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Some(next) = restore_text(g.snapshot.as_deref(), &current) else {
            continue;
        };
        match crate::atomic_write::write_atomic(&path, &next) {
            Ok(()) => {
                log::info!("cc_default_guard: Claude Code's user-wide model / effort default put back");
                g.until = g.until.min(Instant::now() + TAIL);
                let _ = app.emit(RESTORED_EVENT, ());
            }
            Err(e) => {
                // Never silent: this is the operator's live config.
                log::warn!("cc_default_guard: restore failed: {e}");
                let _ = app.emit(FAILED_EVENT, format!("write {path:?}: {e}"));
                *active = None;
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::restore_text;

    const BEFORE: &str = "{\n  \"permissions\": { \"defaultMode\": \"auto\" },\n  \"model\": \"opus\",\n  \"theme\": \"dark\"\n}\n";

    #[test]
    fn unchanged_file_needs_no_write() {
        assert_eq!(restore_text(Some(BEFORE), BEFORE), None);
        // a reformat with the same values is not a change either
        let reformatted = r#"{"theme":"dark","model":"opus","permissions":{"defaultMode":"auto"}}"#;
        assert_eq!(restore_text(Some(BEFORE), reformatted), None);
    }

    #[test]
    fn model_change_brings_back_the_exact_text() {
        let after = r#"{"permissions":{"defaultMode":"auto"},"model":"claude-haiku-5-5","theme":"dark"}"#;
        assert_eq!(restore_text(Some(BEFORE), after).as_deref(), Some(BEFORE));
    }

    #[test]
    fn effort_keys_added_by_cc_are_removed() {
        let after = r#"{"permissions":{"defaultMode":"auto"},"model":"opus","theme":"dark","effortLevel":"high","modelSettings":{"claude-opus-5-5":{"effortLevel":"high"}}}"#;
        assert_eq!(restore_text(Some(BEFORE), after).as_deref(), Some(BEFORE));
    }

    #[test]
    fn another_change_meanwhile_is_kept() {
        let after = r#"{"permissions":{"defaultMode":"auto"},"model":"claude-haiku-5-5","theme":"light"}"#;
        let out: serde_json::Value =
            serde_json::from_str(&restore_text(Some(BEFORE), after).unwrap()).unwrap();
        assert_eq!(out["model"], "opus");
        assert_eq!(out["theme"], "light");
    }

    #[test]
    fn no_file_before_means_no_guarded_keys_after() {
        let after = r#"{"model":"claude-haiku-5-5"}"#;
        let out: serde_json::Value = serde_json::from_str(&restore_text(None, after).unwrap()).unwrap();
        assert_eq!(out, serde_json::json!({}));
    }

    #[test]
    fn half_written_file_is_retried_not_touched() {
        assert_eq!(restore_text(Some(BEFORE), "{\"model\": \"claude-hai"), None);
    }
}
