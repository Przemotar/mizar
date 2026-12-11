//! Closing a session and what it reports.
//! B83: split out of `sessions.rs`; every item is re-exported from `crate::sessions`.

use super::*;

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct CloseOutcome {
    /// The session id was in the live registry (false = already closed, or never ours).
    pub was_registered: bool,
    /// The child process was killed successfully.
    pub killed: bool,
    /// Present only when the kill FAILED — a claude process is likely orphaned and still holds
    /// its checkout. The message is for the operator, not for matching on.
    pub kill_error: Option<String>,
}

/// The background job of the conversation this pane shows. B841: after a `/clear` Claude Code's registry
/// names the process by its new id only, and a close that asked for the pane's own ended nothing.
fn pane_background_job(session_id: &str) -> Option<String> {
    crate::occupancy::cc_background_job(session_id)
        .or_else(|| crate::occupancy::cc_background_job(&crate::transcript_follow::current(session_id)))
}

#[tauri::command]
pub async fn close_session(
    app: tauri::AppHandle,
    registry: State<'_, SessionRegistry>,
    observability: State<'_, crate::observability::ObservabilityState>,
    session_id: String,
    // B518 (the maintainer's pick 2026-11-17): the pane's "Keep running in background": the pane lets go, the
    // session keeps running (Claude Code's background, or its session host) and shows under Running
    // in background. Absent = end it, as before.
    keep: Option<bool>,
) -> Result<CloseOutcome, String> {
    if keep == Some(true) {
        // B645: a session in Claude Code's background needs no `claude attach` of ours once the pane
        // lets go: its host ends (with the attach), the session runs on in Claude Code's background,
        // and Claude Code's own idle stop applies to it again. Read before the pane lets go.
        let background = pane_background_job(&session_id).is_some();
        let outcome = keep_running(&registry, &observability, &session_id);
        if background {
            end_attach(&app, &session_id).await;
        }
        return Ok(outcome);
    }
    // B518: a session in Claude Code's background is ended there too (`claude stop` + `rm`); the
    // job is read before the host goes (it runs the `claude attach` that names it).
    let background_job = pane_background_job(&session_id);
    // T320 P2.5: drop the SessionHandle Arc — its Drop aborts the transcript tail task and
    // `SessionChild::drop` kills the PTY child. Drop sequence (declaration order in the struct):
    //   writer Arc → reader_handle (tokio task) → child
    //
    // B3 (s813-batch): the removal is scoped so the registry lock is RELEASED before the kill.
    // Previously the `guard` lived to the end of the function, so `remove()` → Arc drop →
    // `SessionChild::drop` → the blocking OS kill all ran while every concurrent
    // write_session / spawn_session / list_active_sessions was parked on `registry.sessions.lock()`.
    let removed = {
        let mut guard = registry.sessions.lock();
        guard.remove(&session_id)
    };
    // T1411 (s702): remember that WE killed it — its transcript will look "live" for another 30 min
    // and would otherwise haunt the next spawn into this checkout.
    registry.closed.lock().insert(session_id.clone());
    // s668 L3: KNOWN_ISSUES class #5 on the RUST side — the s545 fix cleared only the
    // frontend mirrors; the backend per-session event/turn maps accumulated for every
    // session ever opened (up to 1000 events each). Free them with the session.
    observability.clear_session(&session_id);
    // B483: the pane's followed conversation goes with it.
    crate::transcript_follow::forget(&session_id);

    let Some(handle) = removed else {
        // T1872: a pane can hold a session this run never attached to (restored after an Update,
        // or its attach failed) while its host keeps `claude` running. Closing that pane used to
        // return here and leave the host alive - an orphan nobody could see. The pane's close is
        // the explicit end, registered or not.
        crate::tmux_host::kill_session_if_hosted(&session_id);
        let ended = match session_host_home(&app) {
            Some(home) => {
                let uuid = session_id.clone();
                tauri::async_runtime::spawn_blocking(move || crate::host_client::end_hosted(&home, &uuid))
                    .await
                    .unwrap_or(false)
            }
            None => false,
        };
        log::warn!(
            "close_session uuid={session_id}: not in the live registry (already closed?); its session \
             host {}",
            if ended { "was ended" } else { "was not running" }
        );
        return Ok(CloseOutcome {
            was_registered: false,
            killed: ended,
            kill_error: None,
        });
    };
    // Kill EXPLICITLY rather than relying on the Arc drop. Another clone of this Arc may still be
    // alive (interrupt_session clones it), in which case the drop — and therefore the only kill
    // this code ever performed — would be deferred for as long as that clone lives.
    let kill = handle.lock().kill_child();
    drop(handle);
    // T1753: on the tmux host, killing the child kills the ATTACH CLIENT — the whole point of the
    // host is that this does not end the session. Closing a TAB is the explicit end, so the tmux
    // session goes too. A no-op on the direct host (no session by that name exists).
    crate::tmux_host::kill_session_if_hosted(&session_id);
    // T1819 H3: the same rule on the Windows session host — the pair's `kill` above only detached.
    // A no-op when no host of this launcher serves the uuid (the direct host, macOS).
    if let Some(home) = session_host_home(&app) {
        let uuid = session_id.clone();
        let _ =
            tauri::async_runtime::spawn_blocking(move || crate::host_client::kill_if_hosted(&home, &uuid))
                .await;
    }
    if let Some(job) = background_job {
        if let Ok(claude) = resolve_claude_path() {
            super::background::stop_background(claude, job).await;
        }
    }
    match kill {
        Ok(()) => {
            log::info!("close_session uuid={session_id}: child killed");
            Ok(CloseOutcome {
                was_registered: true,
                killed: true,
                kill_error: None,
            })
        }
        Err(e) => {
            log::error!(
                "close_session uuid={session_id}: KILL FAILED ({e}) — a claude process is likely \
                 orphaned and still holds its checkout"
            );
            Ok(CloseOutcome {
                was_registered: true,
                killed: false,
                kill_error: Some(e),
            })
        }
    }
}

/// B518: the pane lets go of a session that keeps running: its handle leaves the registry and the
/// pane's end of the PTY is dropped (on the session host and on tmux that only DETACHES; a
/// background session's `claude attach` client ends and the session runs on). Not marked closed: it
/// is alive, and Running in background / Take back open it again.
fn keep_running(
    registry: &SessionRegistry,
    observability: &crate::observability::ObservabilityState,
    session_id: &str,
) -> CloseOutcome {
    let removed = registry.sessions.lock().remove(session_id);
    observability.clear_session(session_id);
    crate::transcript_follow::forget(session_id);
    let was_registered = removed.is_some();
    if let Some(handle) = removed {
        let _ = handle.lock().kill_child();
    }
    log::info!("close_session uuid={session_id}: kept running in the background (the pane let go)");
    CloseOutcome {
        was_registered,
        killed: false,
        kill_error: None,
    }
}

/// B645: end what this launcher runs to show a background session - its session host (Windows) or
/// tmux session (macOS), whose child is the `claude attach` client. The session itself is Claude
/// Code's (`claude --bg`, its own process tree), so it is not touched.
async fn end_attach(app: &tauri::AppHandle, session_id: &str) {
    crate::tmux_host::kill_session_if_hosted(session_id);
    if let Some(home) = session_host_home(app) {
        let uuid = session_id.to_string();
        let _ =
            tauri::async_runtime::spawn_blocking(move || crate::host_client::kill_if_hosted(&home, &uuid))
                .await;
    }
    log::info!(
        "close_session uuid={session_id}: its attach ended; the session stays in Claude Code's background"
    );
}

#[cfg(test)]
mod close_outcome_tests {
    //! B3 (s813-batch): `close_session` returned a bare `Ok(())` for three very different
    //! outcomes — killed / unknown id / kill FAILED — so "a live claude is still holding that
    //! checkout" was indistinguishable from success. These pin the wire shape the UI branches on.
    use super::CloseOutcome;

    fn json(o: &CloseOutcome) -> serde_json::Value {
        serde_json::to_value(o).unwrap()
    }

    #[test]
    fn the_three_outcomes_are_distinguishable_on_the_wire() {
        let killed = CloseOutcome {
            was_registered: true,
            killed: true,
            kill_error: None,
        };
        let unknown = CloseOutcome {
            was_registered: false,
            killed: false,
            kill_error: None,
        };
        let failed = CloseOutcome {
            was_registered: true,
            killed: false,
            kill_error: Some("pty kill: access denied".into()),
        };
        assert_ne!(json(&killed), json(&unknown));
        assert_ne!(json(&killed), json(&failed));
        assert_ne!(json(&unknown), json(&failed));
    }

    #[test]
    fn field_names_are_the_contract_the_ui_reads() {
        let v = json(&CloseOutcome {
            was_registered: true,
            killed: true,
            kill_error: None,
        });
        let o = v.as_object().expect("serializes as an object");
        assert_eq!(
            o.len(),
            3,
            "an added/removed field changes the UI contract: {o:?}"
        );
        assert_eq!(o["was_registered"], serde_json::json!(true));
        assert_eq!(o["killed"], serde_json::json!(true));
        assert_eq!(o["kill_error"], serde_json::Value::Null);
    }

    #[test]
    fn an_orphan_is_reported_as_an_ok_value_not_an_err() {
        // Deliberate: the tab MUST still close in the UI (refusing to close because a kill failed
        // would strand the operator), but the orphan has to be sayable. So it rides on Ok.
        let failed = CloseOutcome {
            was_registered: true,
            killed: false,
            kill_error: Some("pty kill: os error 5".into()),
        };
        assert!(!failed.killed && failed.kill_error.is_some());
    }
}
