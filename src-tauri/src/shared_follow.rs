//! B610 (report 2026-11-24-1510, his pick 2026-11-24: variant A, "shared"): a session another
//! window holds stays live in the pane.
//!
//! A Claude Code background session takes one attached client at a time (B518, measured on
//! 2.1.326): when another attaches (his phone, `claude agents`, another app), the pane's own
//! `claude attach` is let go and its PTY ends - and with it the PTY's transcript tail. The session
//! keeps running and keeps writing its transcript. This follows that transcript from where it is
//! now and emits each new record on the pane's own `claude-stream:<id>` channel, exactly as the PTY
//! tail does (the same `JsonlTail::forward`, the same synthesized turn-end `result`), so the
//! conversation, the working state and the turn ends go on in the same pane. It stops on
//! `unfollow_shared` (take back, the pane closed) or when the transcript is gone.
//!
//! Cost: one stat a poll ([`POLL_MS`]); a read only when the file grew.

use crate::pty_transcript::{self, JsonlTail};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::Emitter;

/// How often the transcript is looked at while another window holds the session.
const POLL_MS: u64 = 700;

fn followers() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static F: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    F.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The pane events for the records appended since the last read: each forwarded record as a
/// `stdout` line, and after a turn-end marker the `result` the PTY tail synthesizes.
pub(crate) fn drain(tail: &mut JsonlTail, uuid: &str) -> std::io::Result<Vec<serde_json::Value>> {
    let mut out = Vec::new();
    for raw in tail.read_new_lines()? {
        let Some(line) = tail.forward(&raw) else { continue };
        let end = pty_transcript::is_turn_end_marker(&line);
        out.push(serde_json::json!({ "type": "stdout", "line": line }));
        if end {
            out.push(pty_transcript::turn_end_result(uuid, &line));
        }
    }
    Ok(out)
}

fn stop(uuid: &str) {
    if let Ok(mut map) = followers().lock() {
        if let Some(flag) = map.remove(uuid) {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

/// Where Claude Code will write `uuid`'s transcript for this working dir (`<its folder>/projects/<slug>/`).
fn expected_path(working_dir: &str, uuid: &str) -> Result<std::path::PathBuf, String> {
    let root = crate::model::cc_user_dir()
        .ok_or("no Claude Code folder")?
        .join("projects");
    let slug = crate::path::claude_project_slug_in(&root, &crate::path::resolve_working_dir(working_dir));
    Ok(root.join(slug).join(format!("{uuid}.jsonl")))
}

/// Follow `uuid`'s transcript from its current end, emitting on `claude-stream:<uuid>`.
#[tauri::command]
pub async fn follow_shared(app: tauri::AppHandle, working_dir: String, uuid: String) -> Result<(), String> {
    crate::path::refuse_remote_path(&working_dir)?;
    crate::path::reject_unsafe_component(&uuid, "session uuid")?;
    let path = match crate::resume::transcript_path(&working_dir, &uuid) {
        Ok(p) => p,
        // MEASURED (2.1.331): a session nobody has written to yet has no transcript; Claude Code
        // writes it at the first message, here - the tail reads it from its first line then.
        Err(e) if e.starts_with(crate::resume::TRANSCRIPT_NOT_FOUND) => expected_path(&working_dir, &uuid)?,
        Err(e) => return Err(e),
    };
    stop(&uuid);
    let flag = Arc::new(AtomicBool::new(false));
    followers()
        .lock()
        .map_err(|e| e.to_string())?
        .insert(uuid.clone(), Arc::clone(&flag));
    log::info!("shared_follow: following {uuid} while another window holds it");
    tauri::async_runtime::spawn(async move {
        let event = format!("claude-stream:{uuid}");
        let mut tail = JsonlTail::new_from_end(path);
        let mut errors = 0u32;
        while !flag.load(Ordering::Relaxed) {
            match drain(&mut tail, &uuid) {
                Ok(events) => {
                    errors = 0;
                    for e in events {
                        let _ = app.emit(&event, e);
                    }
                }
                Err(e) => {
                    errors += 1;
                    if errors >= 20 {
                        log::warn!("shared_follow: {uuid}: the transcript is gone ({e}) - stopped");
                        break;
                    }
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(POLL_MS)).await;
        }
        if let Ok(mut map) = followers().lock() {
            if map.get(&uuid).is_some_and(|f| Arc::ptr_eq(f, &flag)) {
                map.remove(&uuid);
            }
        }
    });
    Ok(())
}

/// Stop following (take back, the pane closed). Nothing to stop is fine.
#[tauri::command]
pub async fn unfollow_shared(uuid: String) -> Result<(), String> {
    stop(&uuid);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn rec(v: serde_json::Value) -> String {
        format!("{v}\n")
    }

    /// E9: records the session appends after it moved reach the pane, and a turn end still ends
    /// the turn; what was there before the move is not sent again.
    #[test]
    fn e9_a_moved_session_keeps_appending_records_to_the_pane() {
        let dir = std::env::temp_dir().join(format!("b610-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s1.jsonl");
        std::fs::write(
            &path,
            rec(serde_json::json!({"type":"user","uuid":"u0","message":{"role":"user","content":"before the move"}})),
        )
        .unwrap();
        let mut tail = JsonlTail::new_from_end(path.clone());
        assert!(drain(&mut tail, "s1").unwrap().is_empty());
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        f.write_all(rec(serde_json::json!({"type":"user","uuid":"u1","timestamp":"2026-11-25T10:00:00Z","message":{"role":"user","content":"run the sync tests again"}})).as_bytes()).unwrap();
        f.write_all(rec(serde_json::json!({"type":"assistant","uuid":"a1","message":{"id":"m1","role":"assistant","content":[{"type":"text","text":"All 12 pass."}]}})).as_bytes()).unwrap();
        f.write_all(rec(serde_json::json!({"type":"system","subtype":"turn_duration","durationMs":4200,"uuid":"t1","timestamp":"2026-11-25T10:00:05Z"})).as_bytes()).unwrap();
        drop(f);
        let events = drain(&mut tail, "s1").unwrap();
        let lines: Vec<String> = events
            .iter()
            .map(|e| e["line"].as_str().unwrap().to_string())
            .collect();
        assert!(lines.iter().any(|l| l.contains("run the sync tests again")));
        assert!(lines.iter().any(|l| l.contains("All 12 pass.")));
        assert!(!lines.iter().any(|l| l.contains("before the move")));
        let result: serde_json::Value = serde_json::from_str(lines.last().unwrap()).unwrap();
        assert_eq!(result["type"], "result");
        assert_eq!(result["session_id"], "s1");
        assert!(drain(&mut tail, "s1").unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// E9 (MEASURED 2.1.331: an untouched session has no transcript yet): the follow waits for the
    /// file and reads it from its first line once Claude Code writes it.
    #[test]
    fn e9_a_transcript_written_later_is_read_from_its_first_line() {
        let dir = std::env::temp_dir().join(format!("b610-late-{}", uuid::Uuid::new_v4()));
        let path = dir.join("s2.jsonl");
        let mut tail = JsonlTail::new_from_end(path.clone());
        assert!(drain(&mut tail, "s2").unwrap().is_empty());
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            &path,
            rec(serde_json::json!({"type":"user","uuid":"u1","message":{"role":"user","content":"say pineapple"}})),
        )
        .unwrap();
        let events = drain(&mut tail, "s2").unwrap();
        assert!(events
            .iter()
            .any(|e| e["line"].as_str().unwrap().contains("say pineapple")));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
