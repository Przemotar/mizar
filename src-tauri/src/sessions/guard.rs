//! The live-session guard every spawn passes through (T1411, T1741): no second writer in a
//! linked worktree somebody is still working in.
//! B83: moved out of `spawn_session` unchanged.

use super::*;

/// `Ok` when the spawn may go ahead; `Err` carries the refusal the UI shows.
pub(super) fn occupancy_guard(
    registry: &SessionRegistry,
    planned_cwd: &std::path::Path,
    overrides: Option<&SessionOverrides>,
) -> Result<(), String> {
    // T1411 (s702): refuse to spawn into a checkout somebody is still working in (s690: two writers
    // in one worktree; the newcomer committed the live session's staged work). Here because every
    // spawn path (UI, ⎇, Resume, the orchestrator endpoint) funnels through this seam.
    // The guard is for WORKTREES only (s702): the main checkout may hold as many sessions as wanted.
    // s825 F3: the three cases are named, so a plain main-checkout spawn does not log "OVERRIDDEN".
    let decision = crate::occupancy::guard_decision(
        crate::occupancy::is_linked_worktree(planned_cwd),
        overrides.and_then(|o| o.allow_occupied).unwrap_or(false),
    );
    // T1819 H4: re-attaching to a session its host still runs adds no process to the checkout.
    // B49: the same for a session Claude Code runs in its own background (`claude attach`).
    let attaching_to_host = overrides
        .as_ref()
        .and_then(|o| o.resume_uuid.as_deref())
        .is_some_and(|u| {
            crate::host_client::is_hosted(u) || crate::occupancy::cc_background_job(u).is_some()
        });
    if attaching_to_host {
        log::info!("spawn_session: the resumed session runs in a live session host or in Claude Code's background — attaching, occupancy guard not needed");
    } else if let Err(e) = check_spawn_dir(planned_cwd) {
        // B25: before the occupancy guard and before any process exists.
        log::warn!("spawn_session: refused, {e}");
        return Err(e);
    }
    if decision == crate::occupancy::GuardDecision::Check && !attaching_to_host {
        let resume_uuid = overrides
            .as_ref()
            .and_then(|o| o.resume_uuid.as_deref())
            .filter(|s| !s.is_empty());
        // The registry snapshot is taken HERE so the guard core stays pure. s702: the transcript
        // signal is blind until the first user message writes <uuid>.jsonl; the registry sees a
        // fresh spawn instantly.
        let live: Vec<(String, String, &'static str)> = {
            let guard = registry.sessions.lock();
            guard
                .iter()
                .map(|(id, handle)| {
                    let h = handle.lock();
                    let state = *h.state.lock();
                    (id.clone(), h.working_dir.clone(), session_state_label(state))
                })
                .collect()
        };
        let known_dead = registry.closed.lock().clone();
        // T1741 (s830): the verdict comes from CC's OWN process registry (`~/.claude/sessions/<pid>.json`):
        // dead pid or no entry = FREE, `busy` = refuse, `idle` = warn + override. The mtime rule is
        // the fallback when that registry is unreadable; `None` there means UNKNOWN, not free.
        let cc = crate::occupancy::read_cc_registry();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if let Err(refusal) = crate::occupancy::decide_spawn(
            cc.as_deref(),
            &crate::occupancy::pid_alive,
            now,
            &live,
            planned_cwd,
            resume_uuid,
            &known_dead,
        ) {
            log::warn!("spawn_session REFUSED (T1411/T1741 live-session guard): {refusal}");
            return Err(refusal);
        }
    } else if decision == crate::occupancy::GuardDecision::Overridden {
        // T1741: the log names WHICH other process (by pid) the override waved through.
        let planned =
            crate::occupancy::normalize_path(&crate::path::claude_cwd(planned_cwd).to_string_lossy());
        let others: Vec<String> = crate::occupancy::read_cc_registry()
            .unwrap_or_default()
            .into_iter()
            .filter(|p| {
                crate::occupancy::normalize_path(&p.cwd) == planned && crate::occupancy::pid_alive(p.pid)
            })
            .map(|p| format!("{} (pid {}, {})", p.name, p.pid, p.status))
            .collect();
        log::warn!(
            "occupancy_override: operator resumed into cwd={} despite [{}]; launcher pid {} \
             — two sessions may now write to one checkout",
            planned_cwd.display(),
            if others.is_empty() {
                "no live CC process found now".to_string()
            } else {
                others.join(", ")
            },
            std::process::id()
        );
    } else {
        log::debug!(
            "spawn_session: T1411 occupancy guard does not cover cwd={} (not a linked worktree)",
            planned_cwd.display()
        );
    }
    Ok(())
}

/// B793 (qa-run C52): a restored pane of a session that never got a message asked for `--resume` of
/// it, and Claude Code exited 1 ("No conversation found"). A resume that finds nothing to open - the
/// session runs nowhere (no background job, no host) and has no transcript - starts fresh under its id.
pub(super) fn resume_finds_nothing(running: bool, working_dir: &std::path::Path, uuid: &str) -> bool {
    let projects = crate::model::cc_user_dir().map(|d| d.join("projects"));
    let on_disk = projects.is_some_and(|p| {
        crate::path::locate_transcript(&p, &claude_project_slug(working_dir), uuid).is_some()
    });
    let nothing = !running && !on_disk;
    if nothing {
        log::info!(
            "spawn_session_pty: {uuid} has no transcript and runs nowhere - a fresh session under its id"
        );
    }
    nothing
}
