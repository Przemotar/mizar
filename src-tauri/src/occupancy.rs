//! T1411: the live-session guard - never spawn a session into an OCCUPIED checkout (s690: a spawn
//! into a worktree with a live session committed that session's staged work under its own message).
//!
//! It sits at `spawn_session`, the last point every spawn passes: Resume (an old session's cwd),
//! the orchestrator endpoint and a second spawn into an agent's working dir all target an EXISTING
//! dir. The transcript (`~/.claude/projects/<sanitized-cwd>/<uuid>.jsonl`) is the one signal that
//! also sees sessions the launcher did not spawn. A false BLOCK costs one override click, a false
//! PASS the user's work: "live" is generous (30 min idle) and the refusal names the session.

/// A session seen in a checkout's transcript dir, with the epoch seconds of its last activity.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionActivity {
    pub uuid: String,
    pub last_activity: u64,
}

/// Idle for LESS than this = LIVE (one long turn can sit 20+ minutes).
pub const LIVE_IDLE_THRESHOLD_SECS: u64 = 1800;

/// Pure core: the freshest live session in this checkout, or None. `exclude_uuid` = the session
/// being RESUMED, whose own transcript is the freshest file (else every resume blocks on itself).
pub(crate) fn find_occupant<'a>(
    sessions: &'a [SessionActivity],
    now: u64,
    threshold_secs: u64,
    exclude_uuid: Option<&str>,
) -> Option<&'a SessionActivity> {
    sessions
        .iter()
        .filter(|s| exclude_uuid != Some(s.uuid.as_str()))
        // saturating_sub: a clock skew that puts last_activity in the future reads as idle 0
        // (live), not as a huge age (free) — fail toward refusing, never toward clobbering.
        .filter(|s| now.saturating_sub(s.last_activity) < threshold_secs)
        .max_by_key(|s| s.last_activity)
}

/// Human-readable idle time — the operator needs "23 min ago", not an epoch delta.
pub(crate) fn format_idle(idle_secs: u64) -> String {
    if idle_secs < 60 {
        format!("{idle_secs}s")
    } else {
        format!("{}min", idle_secs / 60)
    }
}

/// The refusal for an occupied spawn: the occupant, its idle time and the safe alternative.
pub(crate) fn occupancy_refusal(uuid: &str, idle_secs: u64, dir: &str) -> String {
    format!(
        "OCCUPIED: a live session is already working in {dir} \
         (session {uuid}, last active {} ago). Two sessions in one checkout overwrite each \
         other's files and commits. Spawn a fresh worktree (⎇) instead, or pick another agent — \
         override only if you know that session is dead.",
        format_idle(idle_secs)
    )
}

/// The refusal for RESUMING a session that is still RUNNING (s702): resuming it would put two
/// processes on one session id; "spawn a fresh worktree" would be the wrong advice here.
pub(crate) fn resume_of_live_session_refusal(uuid: &str, idle_secs: u64) -> String {
    format!(
        "RUNNING: session {uuid} has not finished — it was active {} ago, so there is nothing to \
         resume. Two processes on one session id would interleave into the same transcript. If it \
         is open in another window, switch to it; override only if you are certain it is dead.",
        format_idle(idle_secs)
    )
}

/// Normalize a Windows path for comparison: the registry keeps `C:\Repo\projects\alpha`, the spawn
/// resolver produces `C:/Repo\projects/alpha` (MEASURED in the log); a naive compare never matched.
pub(crate) fn normalize_path(p: &str) -> String {
    p.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// Is one of OUR OWN live sessions already in this checkout? s702: claude writes `<uuid>.jsonl`
/// only on the first message, so two spawns back to back both landed in one checkout with the guard
/// on. The two signals complement each other:
///   registry   -> sessions WE spawned (instant; blind to foreign ones)
///   transcript -> ANY session (the s690 occupant; lags)
/// `Crashed` does not occupy; `PausedExternal` does.
pub(crate) fn registry_occupant<'a>(
    sessions: &'a [(String, String, &'static str)], // (session_id, working_dir, state)
    working_dir: &str,
) -> Option<&'a (String, String, &'static str)> {
    let target = normalize_path(working_dir);
    sessions
        .iter()
        .find(|(_, dir, state)| *state != "crashed" && normalize_path(dir) == target)
}

/// Sessions THIS launcher spawned, remembered across restarts (s702): after a restart its own dead
/// sessions' transcripts look alive for 30 min and it refused its own checkouts. A launcher-spawned
/// session is a PTY child, dead with the previous run (but see `partition_previous_run`); foreign
/// sessions are never in this file.
fn spawned_ledger_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    let dir = app.path().app_data_dir().ok()?;
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join("spawned-sessions.json"))
}

/// T1872: since the Windows host (T1819) sessions can outlive the launcher. The previous run's list
/// is split: a session a host still serves stays in the ledger and is never seeded as dead.
pub(crate) fn partition_previous_run(
    previous: Vec<String>,
    still_hosted: impl Fn(&str) -> bool,
) -> (std::collections::HashSet<String>, Vec<String>) {
    let mut dead = std::collections::HashSet::new();
    let mut alive = Vec::new();
    for uuid in previous {
        if still_hosted(&uuid) {
            if !alive.contains(&uuid) {
                alive.push(uuid);
            }
        } else {
            dead.insert(uuid);
        }
    }
    (dead, alive)
}

/// Called at startup: every session of the previous run that no host keeps alive is dead → seed
/// `known_dead`; the ledger keeps only the ones still hosted, and this run adds its own.
pub(crate) fn reap_previous_run(app: &tauri::AppHandle) -> std::collections::HashSet<String> {
    let Some(path) = spawned_ledger_path(app) else {
        return Default::default();
    };
    let previous: Vec<String> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    let (dead, alive) = partition_previous_run(previous, crate::host_client::is_hosted);
    if !dead.is_empty() || !alive.is_empty() {
        log::info!(
            "T1411: reaped {} session(s) from the previous launcher run — they died with it; T1872: {} \
             still run in their session host",
            dead.len(),
            alive.len()
        );
    }
    let _ = std::fs::write(
        &path,
        serde_json::to_string(&alive).unwrap_or_else(|_| "[]".into()),
    );
    dead
}

/// Called on every spawn: remember the uuid, so the NEXT run knows it is dead.
pub(crate) fn record_spawned(app: &tauri::AppHandle, uuid: &str) {
    let Some(path) = spawned_ledger_path(app) else {
        return;
    };
    let mut list: Vec<String> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    if !list.iter().any(|u| u == uuid) {
        list.push(uuid.to_string());
        let _ = std::fs::write(
            &path,
            serde_json::to_string(&list).unwrap_or_else(|_| "[]".into()),
        );
    }
}

/// The sessions claude-code recorded for this checkout, through the existing
/// `sanitize_claude_project_dir` + `read_last_activity_secs`. A missing dir = nobody worked here.
pub(crate) fn scan_checkout_sessions(working_dir: &std::path::Path) -> Vec<SessionActivity> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    scan_checkout_sessions_in(&home.join(".claude").join("projects"), working_dir)
}

/// The IO seam of [`scan_checkout_sessions`]. T1907: CC files a transcript under the session's
/// CURRENT cwd (EnterWorktree / ExitWorktree move it), so the per-dir scan stays right after a move.
pub(crate) fn scan_checkout_sessions_in(
    projects_root: &std::path::Path,
    working_dir: &std::path::Path,
) -> Vec<SessionActivity> {
    // B328: the real path's slug (a symlinked checkout is filed under its target).
    let sanitized = crate::path::claude_project_slug_in(projects_root, working_dir);
    let project_dir = projects_root.join(sanitized);
    let Ok(entries) = std::fs::read_dir(&project_dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        let Some(uuid) = path.file_stem().map(|s| s.to_string_lossy().to_string()) else {
            continue;
        };
        let mtime = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        // The jsonl's last transcript timestamp beats its mtime (a tail-read touch would lie);
        // mtime is the fallback the existing helper already implements.
        let last_activity = crate::resume::read_last_activity_secs(&path, mtime);
        out.push(SessionActivity { uuid, last_activity });
    }
    out
}

/// Is one of OUR OWN live children already in this checkout? (s830: shared with the registry-first path.)
pub(crate) fn own_registry_refusal(
    registry_sessions: &[(String, String, &'static str)],
    working_dir: &std::path::Path,
    resume_uuid: Option<&str>,
) -> Option<String> {
    let dir = working_dir.to_string_lossy();
    let own: Vec<(String, String, &'static str)> = registry_sessions
        .iter()
        .filter(|(id, _, _)| resume_uuid != Some(id.as_str()))
        .cloned()
        .collect();
    let (id, _, state) = registry_occupant(&own, &dir)?;
    Some(format!(
        "OCCUPIED: this launcher already runs a session in {dir} (session {id}, {state}). \
         Two sessions in one checkout overwrite each other's files and commits. Spawn a fresh \
         worktree (⎇) instead — override only if you know that session is dead."
    ))
}

/// The guard as the spawn seam calls it: `Err(refusal)` when occupied. `resume_uuid` is excluded
/// from both signals. The registry first (instant, authoritative for our own sessions), then the
/// transcript scan.
pub(crate) fn check_checkout_free(
    registry_sessions: &[(String, String, &'static str)],
    working_dir: &std::path::Path,
    resume_uuid: Option<&str>,
    // Sessions THIS launcher closed: without this, spawn -> close -> spawn again in one checkout
    // would be refused for 30 minutes.
    known_dead: &std::collections::HashSet<String>,
) -> Result<(), String> {
    if let Some(refusal) = own_registry_refusal(registry_sessions, working_dir, resume_uuid) {
        return Err(refusal);
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let sessions: Vec<SessionActivity> = scan_checkout_sessions(working_dir)
        .into_iter()
        .filter(|s| !known_dead.contains(&s.uuid))
        .collect();
    // s702: exclude the resumed session ONLY if we know it is dead; a session still running
    // elsewhere would get two processes on one session id. Fresh and not closed by us = alive.
    let exclude = match resume_uuid {
        Some(id) if known_dead.contains(id) => Some(id),
        _ => None,
    };
    match find_occupant(&sessions, now, LIVE_IDLE_THRESHOLD_SECS, exclude) {
        Some(occupant) => {
            let idle = now.saturating_sub(occupant.last_activity);
            // s702: the occupant IS the resumed session - one session that never stopped, not a
            // collision; it gets its own words.
            if resume_uuid == Some(occupant.uuid.as_str()) {
                Err(resume_of_live_session_refusal(&occupant.uuid, idle))
            } else {
                Err(occupancy_refusal(
                    &occupant.uuid,
                    idle,
                    &working_dir.to_string_lossy(),
                ))
            }
        }
        None => Ok(()),
    }
}

#[cfg(test)]
mod t1872_reap_tests {
    use super::partition_previous_run;

    /// T1872 (MEASURED): the previous run's ledger held 10 sessions, three ran on in their hosts,
    /// and all 10 were declared dead.
    #[test]
    fn a_session_its_host_still_serves_is_not_reaped_and_stays_in_the_ledger() {
        let previous: Vec<String> = [
            "59132923-d0e6-4333-ae1b-4cb1bdd4ed50",
            "d6675b47-5b21-43cf-afee-ad2c3304cfcc",
            "f0915d77-7c58-4b47-99b0-e9bc74969033",
            "e55c52ca-31f2-4272-88f1-71e851dc15c7",
            "e685864b-0467-45a9-8133-e6db1348949a",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let live = ["59132923", "f0915d77", "e685864b"];
        let (dead, alive) = partition_previous_run(previous, |u| live.iter().any(|p| u.starts_with(p)));
        assert_eq!(dead.len(), 2);
        assert!(dead.contains("d6675b47-5b21-43cf-afee-ad2c3304cfcc"));
        assert_eq!(alive.len(), 3, "the three hosted sessions stay known: {alive:?}");
        assert!(!dead.contains("59132923-d0e6-4333-ae1b-4cb1bdd4ed50"));
    }

    #[test]
    fn without_a_host_everything_of_the_previous_run_is_dead_as_before() {
        let (dead, alive) = partition_previous_run(vec!["a".into(), "b".into()], |_| false);
        assert_eq!(dead.len(), 2);
        assert!(alive.is_empty());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// T1907: after EnterWorktree the worktree reads occupied and the checkout it left does not.
    #[test]
    fn a_session_that_entered_a_worktree_occupies_the_worktree_not_the_checkout_it_left() {
        let root = std::env::temp_dir().join(format!("t1907-occ-{}", uuid::Uuid::new_v4()));
        let (main, wt) = (
            std::path::Path::new("C:/Repo/a"),
            std::path::Path::new("C:/Repo/.claude/worktrees/w"),
        );
        let slug = |p: &std::path::Path| crate::path::sanitize_claude_project_dir(&p.to_string_lossy());
        std::fs::create_dir_all(root.join(slug(main))).unwrap();
        std::fs::create_dir_all(root.join(slug(wt))).unwrap();
        std::fs::write(root.join(slug(wt)).join("u1.jsonl"), "{}\n").unwrap();
        assert!(scan_checkout_sessions_in(&root, main).is_empty());
        let in_wt = scan_checkout_sessions_in(&root, wt);
        assert_eq!(in_wt.iter().map(|s| s.uuid.as_str()).collect::<Vec<_>>(), ["u1"]);
        std::fs::remove_dir_all(&root).ok();
    }

    fn s(uuid: &str, last: u64) -> SessionActivity {
        SessionActivity {
            uuid: uuid.into(),
            last_activity: last,
        }
    }

    // The s690 incident: a session active 2 minutes ago is LIVE.
    #[test]
    fn fresh_session_occupies_the_checkout() {
        let sessions = vec![s("S690", 10_000 - 120)];
        let hit = find_occupant(&sessions, 10_000, LIVE_IDLE_THRESHOLD_SECS, None);
        assert_eq!(hit.map(|h| h.uuid.as_str()), Some("S690"));
    }

    // A checkout whose last session went quiet hours ago is free — otherwise the guard would
    // block every ordinary re-spawn and get disabled.
    #[test]
    fn long_idle_session_does_not_occupy() {
        let sessions = vec![s("old", 10_000 - 7_200)];
        assert!(find_occupant(&sessions, 10_000, LIVE_IDLE_THRESHOLD_SECS, None).is_none());
    }

    // A fresh worktree has no transcript dir at all.
    #[test]
    fn empty_checkout_is_free() {
        assert!(find_occupant(&[], 10_000, LIVE_IDLE_THRESHOLD_SECS, None).is_none());
    }

    // Resuming X reads X's own fresh transcript: it must not block itself.
    #[test]
    fn resumed_session_does_not_block_itself() {
        let sessions = vec![s("X", 10_000 - 30)];
        assert!(find_occupant(&sessions, 10_000, LIVE_IDLE_THRESHOLD_SECS, Some("X")).is_none());
    }

    // ...but a DIFFERENT live session in the checkout still blocks the resume (s690's shape).
    #[test]
    fn resume_still_blocked_by_a_foreign_live_session() {
        let sessions = vec![s("X", 10_000 - 30), s("S690", 10_000 - 60)];
        let hit = find_occupant(&sessions, 10_000, LIVE_IDLE_THRESHOLD_SECS, Some("X"));
        assert_eq!(hit.map(|h| h.uuid.as_str()), Some("S690"));
    }

    // Report the FRESHEST occupant — that is the one most likely to be typing right now.
    #[test]
    fn reports_the_freshest_occupant() {
        let sessions = vec![s("older", 10_000 - 900), s("newer", 10_000 - 60)];
        let hit = find_occupant(&sessions, 10_000, LIVE_IDLE_THRESHOLD_SECS, None);
        assert_eq!(hit.map(|h| h.uuid.as_str()), Some("newer"));
    }

    // Clock skew (a transcript stamped in the future) must not read as "very old" and wave the
    // spawn through — fail toward refusing.
    #[test]
    fn future_timestamp_reads_as_live_not_ancient() {
        let sessions = vec![s("skewed", 10_500)];
        assert!(find_occupant(&sessions, 10_000, LIVE_IDLE_THRESHOLD_SECS, None).is_some());
    }

    // Exactly at the threshold = free (strict `<`), so the boundary is defined, not accidental.
    #[test]
    fn threshold_boundary_is_exclusive() {
        let sessions = vec![s("edge", 10_000 - LIVE_IDLE_THRESHOLD_SECS)];
        assert!(find_occupant(&sessions, 10_000, LIVE_IDLE_THRESHOLD_SECS, None).is_none());
    }

    // The message must carry the facts the operator needs to decide: who, how long, where, and
    // what to do instead.
    #[test]
    fn refusal_names_session_idle_and_alternative() {
        let msg = occupancy_refusal("S690", 120, "C:/repo/.claude/worktrees/wt-1");
        assert!(msg.contains("S690"), "names the occupant: {msg}");
        assert!(msg.contains("2min"), "states how long it has been idle: {msg}");
        assert!(msg.contains("wt-1"), "names the checkout: {msg}");
        assert!(msg.contains("⎇"), "offers the safe alternative: {msg}");
        assert!(msg.starts_with("OCCUPIED:"), "machine-greppable prefix: {msg}");
    }

    // ---- registry signal: the window the transcript cannot see (s702: two spawns 2.5 min
    // apart both entered one checkout before claude wrote the first transcript) ----

    fn reg(id: &str, dir: &str, state: &'static str) -> (String, String, &'static str) {
        (id.into(), dir.into(), state)
    }

    #[test]
    fn a_just_spawned_session_with_no_transcript_still_occupies() {
        let live = vec![reg("77d6f7b2", "C:\\Repo\\projects\\alpha", "active")];
        assert!(registry_occupant(&live, "C:\\Repo\\projects\\alpha").is_some());
    }

    // MEASURED in the log: both spellings of one path (`C:\Repo\projects\alpha` / `C:/Repo\projects/alpha`).
    #[test]
    fn mixed_separators_and_case_still_match_the_same_checkout() {
        let live = vec![reg("s1", "C:\\Repo\\projects\\alpha", "active")];
        assert!(registry_occupant(&live, "C:/Repo\\projects/alpha").is_some());
        assert!(registry_occupant(&live, "c:/repo/projects/alpha/").is_some());
    }

    #[test]
    fn a_different_checkout_is_not_occupied() {
        let live = vec![reg("s1", "C:\\Repo\\projects\\alpha", "active")];
        assert!(registry_occupant(&live, "C:/Repo/.claude/worktrees/wt-9/projects/alpha").is_none());
    }

    // A crashed child no longer writes — refusing on it would block the respawn that fixes it.
    #[test]
    fn a_crashed_session_does_not_occupy() {
        let live = vec![reg("dead", "C:/repo", "crashed")];
        assert!(registry_occupant(&live, "C:/repo").is_none());
    }

    // …but one handed to an external terminal is still ALIVE and still writing to that checkout.
    #[test]
    fn a_paused_external_session_still_occupies() {
        let live = vec![reg("ext", "C:/repo", "paused-external")];
        assert!(registry_occupant(&live, "C:/repo").is_some());
    }

    #[test]
    fn check_checkout_free_refuses_on_the_registry_alone() {
        let live = vec![reg("77d6f7b2", "C:/repo/wt", "active")];
        let err = check_checkout_free(
            &live,
            std::path::Path::new("C:/repo/wt"),
            None,
            &Default::default(),
        )
        .expect_err("a live registry session must refuse the spawn");
        assert!(err.starts_with("OCCUPIED:"), "{err}");
        assert!(err.contains("77d6f7b2"), "names the occupant: {err}");
    }

    // Resume must not trip over ITSELF in the registry either (the tab that is being restarted is
    // still registered when the new spawn is requested).
    #[test]
    fn resumed_session_is_not_its_own_registry_occupant() {
        let live = vec![reg("X", "C:/repo/wt", "active")];
        assert!(check_checkout_free(
            &live,
            std::path::Path::new("C:/repo/wt"),
            Some("X"),
            &Default::default()
        )
        .is_ok());
    }

    // Close a session and open another in the same checkout: the launcher KNOWS it killed the first.
    #[test]
    fn a_session_we_closed_ourselves_does_not_haunt_the_checkout() {
        let mut dead = std::collections::HashSet::new();
        dead.insert("just-closed".to_string());
        let sessions = vec![s("just-closed", 10_000 - 30)];
        let live: Vec<SessionActivity> = sessions.into_iter().filter(|x| !dead.contains(&x.uuid)).collect();
        assert!(find_occupant(&live, 10_000, LIVE_IDLE_THRESHOLD_SECS, None).is_none());
    }

    // s702: the Resume list offers a session still RUNNING in a terminal; excluding the resume target
    // holds only for a session we closed.
    #[test]
    fn resuming_a_session_that_is_still_alive_is_refused() {
        let fresh = vec![s("still-running", 10_000 - 60)];
        let hit = find_occupant(&fresh, 10_000, LIVE_IDLE_THRESHOLD_SECS, None);
        assert_eq!(hit.map(|h| h.uuid.as_str()), Some("still-running"));
    }

    #[test]
    fn resuming_a_session_we_closed_is_allowed_even_if_its_transcript_is_fresh() {
        let mut dead = std::collections::HashSet::new();
        dead.insert("we-closed-it".to_string());
        let sessions = vec![s("we-closed-it", 10_000 - 60)];
        let live: Vec<SessionActivity> = sessions.into_iter().filter(|x| !dead.contains(&x.uuid)).collect();
        assert!(find_occupant(&live, 10_000, LIVE_IDLE_THRESHOLD_SECS, Some("we-closed-it")).is_none());
    }

    // s702 ruling: the guard covers WORKTREES only. git writes a `.git` FILE in a linked worktree and
    // a `.git` DIRECTORY in the main clone.
    #[test]
    fn a_linked_worktree_is_guarded_and_the_main_clone_is_not() {
        let tmp = std::env::temp_dir().join(format!("t1411-wt-{}", std::process::id()));
        let main_clone = tmp.join("main");
        let linked = tmp.join("linked");
        std::fs::create_dir_all(main_clone.join(".git")).unwrap();
        std::fs::create_dir_all(&linked).unwrap();
        std::fs::write(linked.join(".git"), "gitdir: ../main/.git/worktrees/x").unwrap();

        assert!(
            is_linked_worktree(&linked),
            "a .git FILE = linked worktree → guarded"
        );
        assert!(
            !is_linked_worktree(&main_clone),
            "a .git DIR = main clone → user wants it free"
        );

        // …and the rule must hold from a SUBDIRECTORY (agents live in `projects/<agent>`).
        let sub = linked.join("projects").join("alpha");
        std::fs::create_dir_all(&sub).unwrap();
        assert!(is_linked_worktree(&sub), "walks up to the worktree root");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    // s825 F3: "the guard does not apply" and "the operator overrode it" were one `else` that logged
    // a fake override; three named cases now, only the real override warns.
    #[test]
    fn guard_decision_only_calls_it_an_override_when_one_was_passed() {
        use GuardDecision::*;
        // a plain spawn into a main checkout / non-repo dir: nothing to warn about
        assert_eq!(guard_decision(false, false), NotApplicable);
        // an override flag on a cwd the guard never covered is still not an override
        assert_eq!(guard_decision(false, true), NotApplicable);
        // a linked worktree, no flag → the guard actually runs
        assert_eq!(guard_decision(true, false), Check);
        // the one case that deserves the warning
        assert_eq!(guard_decision(true, true), Overridden);
    }

    #[test]
    fn a_path_outside_any_repo_is_not_guarded() {
        // the external `bare` lane (C:\Bare) is not a checkout — there is no index to protect
        assert!(!is_linked_worktree(std::path::Path::new(
            "C:/definitely/not/a/repo/xyz"
        )));
    }

    // s702: the resume refusal had the words of another situation.
    #[test]
    // Emphasis caps are deliberate (house style): the name IS the finding.
    #[allow(non_snake_case)]
    fn resuming_a_live_session_says_RUNNING_not_OCCUPIED() {
        let live = vec![reg("s-live", "C:/repo/wt", "active")];
        // registry path names the occupant as an ordinary collision when it is NOT the resume target
        let err = check_checkout_free(
            &live,
            std::path::Path::new("C:/repo/wt"),
            Some("someone-else"),
            &Default::default(),
        )
        .expect_err("a live registry session still blocks a foreign resume");
        assert!(err.starts_with("OCCUPIED:"), "{err}");

        // …but resuming THE live session itself is a different story, and gets different words
        let msg = resume_of_live_session_refusal("s-live", 8);
        assert!(
            msg.starts_with("RUNNING:"),
            "distinct machine-greppable prefix: {msg}"
        );
        assert!(
            msg.contains("nothing to resume"),
            "names the actual situation: {msg}"
        );
        assert!(
            !msg.contains("⎇"),
            "must NOT advise spawning a worktree on a resume: {msg}"
        );
    }

    #[test]
    fn format_idle_reads_in_seconds_below_a_minute() {
        assert_eq!(format_idle(45), "45s");
        assert_eq!(format_idle(60), "1min");
        assert_eq!(format_idle(3_600), "60min");
    }
}

/// What the spawn path does with the T1411 guard for one call. The guard covers LINKED WORKTREES
/// only (s702 ruling: the main checkout is the daily surface; a worktree exists so one session owns
/// one branch + index). Structural, not a path guess: git gives a linked worktree a `.git` FILE.
/// s825 F3: three named cases, so a main-checkout spawn no longer logs a fake operator override.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GuardDecision {
    /// Run the guard — this is a linked worktree and no override was passed.
    Check,
    /// The operator really did pass `allow_occupied` on a guarded checkout — warn.
    Overridden,
    /// The guard does not cover this cwd (main clone / non-repo): not an override.
    NotApplicable,
}

pub(crate) fn guard_decision(is_linked_worktree: bool, allow_occupied: bool) -> GuardDecision {
    if !is_linked_worktree {
        return GuardDecision::NotApplicable;
    }
    if allow_occupied {
        return GuardDecision::Overridden;
    }
    GuardDecision::Check
}

pub(crate) fn is_linked_worktree(cwd: &std::path::Path) -> bool {
    let mut dir = Some(cwd);
    while let Some(d) = dir {
        let git = d.join(".git");
        if git.is_file() {
            return true; // linked worktree → the guard applies
        }
        if git.is_dir() {
            return false; // main clone → the user wants no restriction here
        }
        dir = d.parent();
    }
    false // not a repo at all (e.g. the external `bare` lane) → nothing to protect
}

// ===========================================================================================
// T1741 (s830): Claude Code's own process registry replaces the mtime heuristic, which cannot
// tell DEAD from WORKING from WAITING (a closed terminal session refused a Resume for 30 min).
//
// MEASURED on CC 2.1.270: `~/.claude/sessions/<pid>.json`, one file per LIVE process, e.g.
//   {"pid":5679,"sessionId":"6dea4830-…","cwd":"…/projects/alpha","kind":"interactive",
//    "entrypoint":"cli","name":"alpha-01","status":"busy","statusUpdatedAt":1789295232874, …}
// `status`: `busy` (a turn in flight) or `idle`. A crashed process leaves its file, so every entry
// is checked against the OS (`kill -0` / `OpenProcess`):
//   dead pid / no entry -> FREE
//   alive + busy        -> REFUSE (two writers mid-turn; no override)
//   alive + idle        -> WARN + informed override (s830)
// Registry unreadable -> the mtime rule, and the text says so (unknown is not free).
// ===========================================================================================

/// One live Claude Code process as its `~/.claude/sessions/<pid>.json` describes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CcProcess {
    pub pid: i32,
    pub session_id: String,
    pub cwd: String,
    /// `busy` | `idle` | whatever a future CC adds (an unknown status is treated as BUSY — the
    /// conservative side: refusing costs a click, waving a working session through costs work).
    pub status: String,
    /// Epoch SECONDS of the last status change (the file stores milliseconds).
    pub status_updated_at: u64,
    /// B459: epoch SECONDS the process started; 0 = the file does not say.
    pub started_at: u64,
    pub name: String,
    pub kind: String,
    pub entrypoint: String,
    /// B49: the short id `claude attach` / `stop` take (`jobId`); written for a background session.
    pub job_id: Option<String>,
}

/// What the CC registry says about a target checkout / resumed session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CcVerdict {
    /// No live process holds it — proceed, regardless of how fresh any transcript is.
    Free,
    /// A live process is mid-turn there. Refusal, no override.
    Busy {
        name: String,
        pid: i32,
        kind: String,
        entrypoint: String,
        idle_secs: u64,
    },
    /// A live process is waiting for the user there. Warning + an informed override.
    Idle { name: String, pid: i32, idle_secs: u64 },
}

/// Where the registry lives. `CLAUDE_LAUNCHER_SESSIONS_DIR` overrides it — the only way to test the
/// IO path (and to demo the three cards) without touching the operator's real live processes.
pub(crate) fn cc_sessions_dir() -> Option<std::path::PathBuf> {
    if let Ok(dir) = std::env::var("CLAUDE_LAUNCHER_SESSIONS_DIR") {
        if !dir.trim().is_empty() {
            return Some(std::path::PathBuf::from(dir));
        }
    }
    Some(dirs::home_dir()?.join(".claude").join("sessions"))
}

/// Read the registry. `None` = the directory is not there or not readable — which is NOT "free":
/// the caller falls back to the mtime rule and says so in the refusal.
pub(crate) fn read_cc_registry() -> Option<Vec<CcProcess>> {
    let dir = cc_sessions_dir()?;
    let entries = std::fs::read_dir(&dir).ok()?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue; // the dir also holds `<pid>.<hash>.key` files
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        // B611: this launcher's own headless probe is not a session of the folder
        if let Some(p) = parse_cc_process(&text).filter(|p| !crate::cc_probe::is_probe_pid(p.pid)) {
            out.push(p);
        }
    }
    Some(out)
}

/// Parse one registry file. A malformed or half-written file is skipped, not guessed at.
pub(crate) fn parse_cc_process(text: &str) -> Option<CcProcess> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let pid = v.get("pid")?.as_i64()? as i32;
    let session_id = v.get("sessionId")?.as_str()?.to_string();
    let cwd = v.get("cwd").and_then(|x| x.as_str()).unwrap_or("").to_string();
    // An entry with no status at all is not evidence of idleness → treat as busy (see module note).
    let status = v
        .get("status")
        .and_then(|x| x.as_str())
        .unwrap_or("busy")
        .to_string();
    // Milliseconds in the file; seconds everywhere in this module. Fall back down the chain of
    // timestamps CC writes so a missing field degrades to "idle 0", never to "idle forever".
    let ms = ["statusUpdatedAt", "updatedAt", "startedAt"]
        .iter()
        .find_map(|k| v.get(*k).and_then(|x| x.as_u64()))
        .unwrap_or(0);
    Some(CcProcess {
        pid,
        session_id,
        cwd,
        status,
        status_updated_at: ms / 1000,
        started_at: v.get("startedAt").and_then(|x| x.as_u64()).unwrap_or(0) / 1000,
        name: v.get("name").and_then(|x| x.as_str()).unwrap_or("?").to_string(),
        kind: v.get("kind").and_then(|x| x.as_str()).unwrap_or("?").to_string(),
        entrypoint: v
            .get("entrypoint")
            .and_then(|x| x.as_str())
            .unwrap_or("?")
            .to_string(),
        job_id: v.get("jobId").and_then(|x| x.as_str()).map(str::to_string),
    })
}

/// B49 (CC 2.1.287): a session in Claude Code's OWN background (agent view, `claude --bg`, or `←` on
/// an empty prompt). The file says `"kind":"bg"`, `claude agents --json` says `"background"`.
pub(crate) fn is_background_kind(kind: &str) -> bool {
    kind == "bg" || kind == "background"
}

/// B49: the job id to `claude attach` when CC keeps `uuid` in its background, or None. `claude
/// --resume` of such a session exits 1, so the resume attaches. With no `jobId` in the file, the
/// id is the uuid's first 8 characters (MEASURED on 2.1.287).
pub(crate) fn background_job_for(
    procs: &[CcProcess],
    uuid: &str,
    self_pid: i32,
    alive: &dyn Fn(i32) -> bool,
) -> Option<String> {
    let p = procs
        .iter()
        .find(|p| p.session_id == uuid && is_background_kind(&p.kind) && p.pid != self_pid && alive(p.pid))?;
    let job = p
        .job_id
        .clone()
        .filter(|j| !j.is_empty())
        .unwrap_or_else(|| uuid.chars().take(8).collect());
    // The id becomes an argv token: only what Claude Code itself prints for one.
    job.chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-')
        .then_some(job)
}

/// B49: the same question asked of the live registry (the spawn seam's impure wrapper).
pub(crate) fn cc_background_job(uuid: &str) -> Option<String> {
    let procs = read_cc_registry()?;
    background_job_for(&procs, uuid, std::process::id() as i32, &pid_alive)
}

/// Does this pid still exist? (T1741: a file whose process is gone = the checkout is FREE.)
#[cfg(unix)]
pub(crate) fn pid_alive(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    // kill(pid, 0) probes without signalling. 0 = alive; EPERM = alive but owned by someone else
    // (still a writer!); ESRCH = gone.
    unsafe {
        if libc::kill(pid, 0) == 0 {
            return true;
        }
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(windows)]
pub(crate) fn pid_alive(pid: i32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, FALSE, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    if pid <= 0 {
        return false;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid as u32);
        if handle.is_null() {
            return false; // no such process (or no rights to look — treated as gone, see below)
        }
        // A handle can outlive the process, so ask for the exit code too: STILL_ACTIVE (259) is the
        // only answer that means "running".
        let mut code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        ok != 0 && code == STILL_ACTIVE as u32
    }
}

/// Pure core: what the registry says about this spawn (`alive` injected; pid 999999 = DEAD). Match
/// by `sessionId` (RESUME) or `cwd` (OCCUPANCY); BUSY beats IDLE.
pub(crate) fn classify_cc_registry(
    procs: &[CcProcess],
    working_dir: &str,
    resume_uuid: Option<&str>,
    now: u64,
    alive: &dyn Fn(i32) -> bool,
) -> CcVerdict {
    let target = normalize_path(working_dir);
    let mut matches: Vec<&CcProcess> = procs
        .iter()
        .filter(|p| resume_uuid == Some(p.session_id.as_str()) || normalize_path(&p.cwd) == target)
        .filter(|p| alive(p.pid))
        .collect();
    if matches.is_empty() {
        return CcVerdict::Free;
    }
    // Freshest first, so the name in the message is the window the user most likely just left.
    matches.sort_by_key(|p| std::cmp::Reverse(p.status_updated_at));
    // saturating_sub: a clock skew that stamps the future reads as idle 0, never as ancient.
    let idle = |p: &CcProcess| now.saturating_sub(p.status_updated_at);
    if let Some(p) = matches.iter().find(|p| p.status != "idle") {
        return CcVerdict::Busy {
            name: p.name.clone(),
            pid: p.pid,
            kind: p.kind.clone(),
            entrypoint: p.entrypoint.clone(),
            idle_secs: idle(p),
        };
    }
    let p = matches[0];
    CcVerdict::Idle {
        name: p.name.clone(),
        pid: p.pid,
        idle_secs: idle(p),
    }
}

/// A session mid-turn in another window: no override (the s690 clobber).
pub(crate) fn busy_refusal(name: &str, pid: i32, kind: &str, entrypoint: &str, idle_secs: u64) -> String {
    format!(
        "BUSY: session \"{name}\" is working in another window ({kind}/{entrypoint}, pid {pid}) — \
         busy for {}. Answer it there, or wait until the turn ends. Two processes writing one \
         transcript mid-turn overwrite each other's work, so there is no override here.",
        format_idle(idle_secs)
    )
}

/// A session WAITING for the user in another window (s830): his risk to take, named precisely.
pub(crate) fn idle_warning(name: &str, pid: i32, idle_secs: u64) -> String {
    format!(
        "IDLE: session \"{name}\" is waiting for your reply in another window (pid {pid}, idle {}). \
         That process is still alive: if you type anything THERE after resuming here, the two will \
         write over each other's transcript. Resume here only if you are done with that window.",
        format_idle(idle_secs)
    )
}

/// The note on a fallback verdict: only a file's mtime was seen, not the process (s830).
pub(crate) const FALLBACK_NOTE: &str =
    " — NOTE: no session registry (~/.claude/sessions) is readable here, so I cannot check whether \
     that process is actually alive; this verdict is the 30-minute idle rule.";

/// The pre-T1741 verdict (its text pinned by the `find_occupant` tests) plus the note. Only when
/// the registry is unreadable.
pub(crate) fn mtime_fallback(
    registry_sessions: &[(String, String, &'static str)],
    working_dir: &std::path::Path,
    resume_uuid: Option<&str>,
    known_dead: &std::collections::HashSet<String>,
) -> Result<(), String> {
    check_checkout_free(registry_sessions, working_dir, resume_uuid, known_dead)
        .map_err(|e| format!("{e}{FALLBACK_NOTE}"))
}

/// The front door the spawn seam calls (T1741), strictest signal first:
///   1. OUR OWN live children (sees a session spawned seconds ago);
///   2. CC's process registry: dead / absent -> FREE, busy -> refuse, idle -> warn;
///   3. registry unreadable -> the old mtime rule plus the note.
// allow(too_many_arguments): `decide_spawn` takes its whole world as explicit parameters (clock,
// process list, liveness probe, registry) so it stays a pure function the tests can drive; a
// context struct would hide which input each of the three rules above reads.
#[allow(clippy::too_many_arguments)]
pub(crate) fn decide_spawn(
    cc: Option<&[CcProcess]>,
    alive: &dyn Fn(i32) -> bool,
    now: u64,
    registry_sessions: &[(String, String, &'static str)],
    working_dir: &std::path::Path,
    resume_uuid: Option<&str>,
    known_dead: &std::collections::HashSet<String>,
) -> Result<(), String> {
    if let Some(refusal) = own_registry_refusal(registry_sessions, working_dir, resume_uuid) {
        return Err(refusal);
    }
    let Some(procs) = cc else {
        return mtime_fallback(registry_sessions, working_dir, resume_uuid, known_dead);
    };
    // B328: CC's registry `cwd` is the REAL path; compare it with the real form of ours.
    let real_cwd = crate::path::claude_cwd(working_dir);
    match classify_cc_registry(procs, &real_cwd.to_string_lossy(), resume_uuid, now, alive) {
        CcVerdict::Free => Ok(()),
        CcVerdict::Busy {
            name,
            pid,
            kind,
            entrypoint,
            idle_secs,
        } => Err(busy_refusal(&name, pid, &kind, &entrypoint, idle_secs)),
        CcVerdict::Idle { name, pid, idle_secs } => Err(idle_warning(&name, pid, idle_secs)),
    }
}

#[cfg(test)]
mod t1741_registry_tests {
    use super::*;

    fn now() -> u64 {
        1_789_295_000
    }

    fn proc_json(pid: i32, session: &str, cwd: &str, status: &str, status_ms: u64) -> String {
        format!(
            "{{\"pid\":{pid},\"sessionId\":\"{session}\",\"cwd\":\"{cwd}\",\"startedAt\":1789290529207,\
             \"version\":\"2.1.270\",\"kind\":\"interactive\",\"entrypoint\":\"cli\",\
             \"name\":\"alpha-01\",\"status\":\"{status}\",\"statusUpdatedAt\":{status_ms}}}"
        )
    }

    fn cc(pid: i32, session: &str, cwd: &str, status: &str, secs_ago: u64) -> CcProcess {
        parse_cc_process(&proc_json(pid, session, cwd, status, (now() - secs_ago) * 1000)).unwrap()
    }

    /// B328: a checkout registered through a symlink: its transcript sits under the REAL path's slug
    /// and Claude Code's registry names the real path, so both the scan and the live-session guard
    /// must look there.
    #[cfg(unix)]
    #[test]
    fn a_symlinked_checkout_finds_its_transcript_and_its_live_session_under_the_real_path() {
        let root = std::env::temp_dir().join(format!("b328-occ-{}", uuid::Uuid::new_v4()));
        let (projects, real) = (root.join("projects"), root.join("real-gamma"));
        std::fs::create_dir_all(&real).unwrap();
        let link = root.join("gamma");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let real_c = std::fs::canonicalize(&real).unwrap();
        let real_slug = crate::path::sanitize_claude_project_dir(&real_c.to_string_lossy());
        std::fs::create_dir_all(projects.join(&real_slug)).unwrap();
        std::fs::write(projects.join(&real_slug).join("u1.jsonl"), "{}\n").unwrap();

        let found = scan_checkout_sessions_in(&projects, &link);
        assert_eq!(found.iter().map(|s| s.uuid.as_str()).collect::<Vec<_>>(), ["u1"]);

        let procs = vec![cc(4242, "u1", &real_c.to_string_lossy(), "busy", 5)];
        let err = decide_spawn(
            Some(&procs),
            &|_| true,
            now(),
            &[],
            &link,
            None,
            &Default::default(),
        )
        .expect_err("the session in the real folder occupies the symlinked spelling too");
        assert!(err.starts_with("BUSY:"), "{err}");
        std::fs::remove_dir_all(&root).ok();
    }

    // The MEASURED file (s830, CC 2.1.270) must parse field for field.
    #[test]
    fn parses_the_real_registry_file_measured_on_the_box() {
        let p = parse_cc_process(&proc_json(
            5679,
            "6dea4830-38c1-478f-8414-e49a8a7a1185",
            "/work/wt/projects/alpha",
            "busy",
            1_789_295_232_874,
        ))
        .expect("the shipped CC format must parse");
        assert_eq!(p.pid, 5679);
        assert_eq!(p.session_id, "6dea4830-38c1-478f-8414-e49a8a7a1185");
        assert_eq!(p.status, "busy");
        assert_eq!(p.name, "alpha-01");
        assert_eq!(p.kind, "interactive");
        assert_eq!(p.entrypoint, "cli");
        // ms → s, the unit every comparison in this module uses
        assert_eq!(p.status_updated_at, 1_789_295_232);
        assert_eq!(p.job_id, None);
    }

    // B49: the background session's file as Claude Code 2.1.287 wrote it (paths neutral).
    const BG_FILE: &str = r#"{"pid":50684,"sessionId":"977dd82a-20c8-40e1-a07e-5e97e8dd42fa","cwd":"/work/alpha","startedAt":1790943494890,"version":"2.1.287","kind":"bg","entrypoint":"cli","name":"alpha","jobId":"977dd82a","status":"idle","updatedAt":1790943797871,"statusUpdatedAt":1790943797871}"#;

    #[test]
    fn b49_a_background_session_resumes_by_its_job_id() {
        let p = parse_cc_process(BG_FILE).expect("the 2.1.287 bg file must parse");
        assert_eq!(p.kind, "bg");
        assert_eq!(p.job_id.as_deref(), Some("977dd82a"));
        let uuid = "977dd82a-20c8-40e1-a07e-5e97e8dd42fa";
        assert_eq!(
            background_job_for(std::slice::from_ref(&p), uuid, 1, &|_| true).as_deref(),
            Some("977dd82a")
        );
        // dead process, another session, or an ordinary interactive one: no attach
        assert_eq!(
            background_job_for(std::slice::from_ref(&p), uuid, 1, &|_| false),
            None
        );
        assert_eq!(
            background_job_for(std::slice::from_ref(&p), "other", 1, &|_| true),
            None
        );
        let interactive = CcProcess {
            kind: "interactive".into(),
            ..p.clone()
        };
        assert_eq!(background_job_for(&[interactive], uuid, 1, &|_| true), None);
        // no jobId in the file: the first 8 characters, as Claude Code prints them
        let no_job = CcProcess {
            job_id: None,
            kind: "background".into(),
            ..p
        };
        assert_eq!(
            background_job_for(&[no_job], uuid, 1, &|_| true).as_deref(),
            Some("977dd82a")
        );
    }

    // THE bug this task fixes: the process is gone, the file is stale → the checkout is FREE, with
    // no 30-minute wait on a transcript nobody is writing.
    #[test]
    fn a_registry_entry_whose_pid_is_dead_means_free() {
        let procs = vec![cc(999_999, "S1", "/repo/wt", "idle", 30)];
        let v = classify_cc_registry(&procs, "/repo/wt", None, now(), &|_| false);
        assert_eq!(v, CcVerdict::Free);
    }

    #[test]
    fn alive_and_busy_refuses_with_no_override() {
        let procs = vec![cc(5679, "S1", "/repo/wt", "busy", 120)];
        let v = classify_cc_registry(&procs, "/repo/wt", None, now(), &|_| true);
        match v {
            CcVerdict::Busy { pid, idle_secs, .. } => {
                assert_eq!(pid, 5679);
                assert_eq!(idle_secs, 120);
            }
            other => panic!("expected Busy, got {other:?}"),
        }
        let msg = busy_refusal("alpha-01", 5679, "interactive", "cli", 120);
        assert!(msg.starts_with("BUSY:"), "machine-greppable prefix: {msg}");
        assert!(msg.contains("2min"), "names how long: {msg}");
        assert!(
            msg.contains("no override"),
            "states that there is no way through: {msg}"
        );
    }

    // The case the user asked for back: the other window is sitting on HIS input.
    #[test]
    fn alive_and_idle_warns_and_offers_the_override() {
        let procs = vec![cc(5679, "S1", "/repo/wt", "idle", 600)];
        let v = classify_cc_registry(&procs, "/repo/wt", None, now(), &|_| true);
        assert_eq!(
            v,
            CcVerdict::Idle {
                name: "alpha-01".into(),
                pid: 5679,
                idle_secs: 600
            }
        );
        let msg = idle_warning("alpha-01", 5679, 600);
        assert!(
            msg.starts_with("IDLE:"),
            "distinct prefix (the UI switches on it): {msg}"
        );
        assert!(msg.contains("10min"));
        assert!(
            msg.contains("still alive"),
            "names the risk, not just the state: {msg}"
        );
    }

    // Resume matches by sessionId, because the live process may sit in another cwd entirely.
    #[test]
    fn resume_matches_by_session_id_even_from_a_different_cwd() {
        let procs = vec![cc(5679, "resume-me", "/somewhere/else", "idle", 5)];
        let v = classify_cc_registry(&procs, "/repo/wt", Some("resume-me"), now(), &|_| true);
        assert!(matches!(v, CcVerdict::Idle { .. }), "{v:?}");
    }

    // Mixed separators / case: the same trap that made the old registry compare decoration.
    #[test]
    fn cwd_matching_survives_mixed_separators() {
        // Built directly, not through the json helper: a Windows cwd carries backslashes, which a
        // JSON string literal would eat as escapes — the test would then pass for the wrong reason.
        let mut p = cc(1, "S1", "/placeholder", "busy", 10);
        p.cwd = "C:\\Repo\\projects\\alpha".to_string();
        let procs = vec![p];
        let v = classify_cc_registry(&procs, "C:/Repo\\projects/alpha/", None, now(), &|_| true);
        assert!(matches!(v, CcVerdict::Busy { .. }), "{v:?}");
    }

    // BUSY wins over IDLE — one mid-turn writer decides the verdict for the whole checkout.
    #[test]
    fn busy_beats_idle_in_the_same_checkout() {
        let procs = vec![
            cc(1, "a", "/repo/wt", "idle", 5),
            cc(2, "b", "/repo/wt", "busy", 300),
        ];
        let v = classify_cc_registry(&procs, "/repo/wt", None, now(), &|_| true);
        match v {
            CcVerdict::Busy { pid, .. } => assert_eq!(pid, 2),
            other => panic!("expected Busy, got {other:?}"),
        }
    }

    // A status CC has not shipped yet is not evidence of idleness — no override on a guess.
    #[test]
    fn an_unknown_status_is_treated_as_busy() {
        let procs = vec![cc(1, "a", "/repo/wt", "compacting", 5)];
        assert!(matches!(
            classify_cc_registry(&procs, "/repo/wt", None, now(), &|_| true),
            CcVerdict::Busy { .. }
        ));
    }

    // Clock skew: a statusUpdatedAt in the future must read as idle 0, never as free/ancient.
    #[test]
    fn a_future_timestamp_reads_as_idle_zero_not_as_free() {
        let mut p = cc(1, "a", "/repo/wt", "idle", 0);
        p.status_updated_at = now() + 5_000;
        let v = classify_cc_registry(&[p], "/repo/wt", None, now(), &|_| true);
        assert_eq!(
            v,
            CcVerdict::Idle {
                name: "alpha-01".into(),
                pid: 1,
                idle_secs: 0
            }
        );
    }

    #[test]
    fn an_empty_registry_is_free_immediately() {
        assert_eq!(
            classify_cc_registry(&[], "/repo/wt", None, now(), &|_| true),
            CcVerdict::Free
        );
    }

    // Our OWN live child still wins: it is the one signal that sees a session spawned seconds ago.
    #[test]
    fn our_own_live_child_still_refuses_before_the_cc_registry_is_consulted() {
        let live = vec![("77d6f7b2".to_string(), "/repo/wt".to_string(), "active")];
        let err = decide_spawn(
            Some(&[]),
            &|_| true,
            now(),
            &live,
            std::path::Path::new("/repo/wt"),
            None,
            &Default::default(),
        )
        .expect_err("the launcher's own live session must still block");
        assert!(err.starts_with("OCCUPIED:"), "{err}");
    }

    // REGRESSION PIN: the fallback is the old rule's text VERBATIM plus the note.
    fn old_rule_baseline() -> String {
        let live = vec![("s-live".to_string(), "/repo/wt".to_string(), "active")];
        check_checkout_free(
            &live,
            std::path::Path::new("/repo/wt"),
            Some("someone-else"),
            &Default::default(),
        )
        .expect_err("baseline")
    }

    #[test]
    fn the_fallback_keeps_the_old_words_and_adds_the_honesty_note() {
        let live = vec![("s-live".to_string(), "/repo/wt".to_string(), "active")];
        let got = mtime_fallback(
            &live,
            std::path::Path::new("/repo/wt"),
            Some("someone-else"),
            &Default::default(),
        )
        .expect_err("the old rule still refuses");
        assert_eq!(got, format!("{}{FALLBACK_NOTE}", old_rule_baseline()));
        assert!(got.contains("30-minute idle rule"), "{got}");
        assert!(
            got.contains("cannot check"),
            "names what it could not verify: {got}"
        );
    }

    // An unreadable registry does NOT become "free": the verdict still refuses, via the old rule.
    #[test]
    fn an_unreadable_registry_still_refuses_a_live_checkout() {
        let live = vec![("s-live".to_string(), "/repo/wt".to_string(), "active")];
        let err = decide_spawn(
            None,
            &|_| true,
            now(),
            &live,
            std::path::Path::new("/repo/wt"),
            Some("someone-else"),
            &Default::default(),
        )
        .expect_err("unknown must not read as free");
        assert!(err.starts_with("OCCUPIED:"), "{err}");
    }

    // A live registry with a DEAD entry proceeds even though the transcript is seconds old — the
    // exact situation the user hit (he closed the window he was typing in and was refused).
    #[test]
    fn the_s830_case_a_closed_window_no_longer_blocks_the_resume() {
        let procs = vec![cc(999_999, "the-resumed-one", "/repo/wt", "idle", 20)];
        assert!(decide_spawn(
            Some(&procs),
            &pid_alive, // the REAL prober: pid 999999 does not exist on this box
            now(),
            &[],
            std::path::Path::new("/repo/wt"),
            Some("the-resumed-one"),
            &Default::default(),
        )
        .is_ok());
    }

    // The IO path, end to end, through the env override (the same door the shot script uses).
    #[test]
    fn reads_a_planted_registry_dir_through_the_env_override() {
        let dir = std::env::temp_dir().join(format!("t1741-reg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("4242.json"),
            proc_json(4242, "S-planted", "/repo/wt", "idle", 1_789_295_000_000),
        )
        .unwrap();
        // the `.key` sibling CC writes next to it must be ignored, not parsed
        std::fs::write(dir.join("4242.abc.key"), "not json").unwrap();
        std::env::set_var("CLAUDE_LAUNCHER_SESSIONS_DIR", &dir);
        let procs = read_cc_registry().expect("a readable dir must not read as unknown");
        std::env::remove_var("CLAUDE_LAUNCHER_SESSIONS_DIR");
        assert_eq!(procs.len(), 1, "{procs:?}");
        assert_eq!(procs[0].session_id, "S-planted");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_registry_dir_reads_as_unknown_not_as_empty() {
        let dir = std::env::temp_dir().join(format!("t1741-gone-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::env::set_var("CLAUDE_LAUNCHER_SESSIONS_DIR", &dir);
        let got = read_cc_registry();
        std::env::remove_var("CLAUDE_LAUNCHER_SESSIONS_DIR");
        assert!(
            got.is_none(),
            "an absent dir must be None (→ fallback), not Some(vec![])"
        );
    }

    // The live check (s830): `cargo test --lib live_check_ -- --ignored --nocapture`. Ignored by
    // default: it spawns a real process and reads the REAL registry (read-only; no claude session).
    #[test]
    #[ignore]
    fn live_check_real_process_then_killed() {
        let dir = std::env::temp_dir().join("t1741-live");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // A REAL live process stands in for the other window's claude.
        let mut child = std::process::Command::new("sleep").arg("120").spawn().unwrap();
        let pid = child.id() as i32;
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        std::fs::write(
            dir.join(format!("{pid}.json")),
            proc_json(
                pid,
                "live-uuid",
                "/tmp/t1741-live-checkout",
                "idle",
                now_ms - 600_000,
            ),
        )
        .unwrap();
        std::env::set_var("CLAUDE_LAUNCHER_SESSIONS_DIR", &dir);

        let live = read_cc_registry().unwrap();
        let now_s = now_ms / 1000;
        let alive = decide_spawn(
            Some(&live),
            &pid_alive,
            now_s,
            &[],
            std::path::Path::new("/tmp/t1741-live-checkout"),
            Some("live-uuid"),
            &Default::default(),
        );
        println!("LIVE (process running, status=idle): {alive:?}");
        assert!(alive.as_ref().unwrap_err().starts_with("IDLE:"), "{alive:?}");

        // …now the other window is closed. Same registry file, dead pid.
        let _ = child.kill();
        let _ = child.wait();
        let dead = decide_spawn(
            Some(&read_cc_registry().unwrap()),
            &pid_alive,
            now_s,
            &[],
            std::path::Path::new("/tmp/t1741-live-checkout"),
            Some("live-uuid"),
            &Default::default(),
        );
        println!("LIVE (process killed, stale registry file): {dead:?}");
        assert!(
            dead.is_ok(),
            "a stale file with a dead pid must read as FREE: {dead:?}"
        );

        std::env::remove_var("CLAUDE_LAUNCHER_SESSIONS_DIR");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Read-only observation of the operator's REAL registry: what would the guard say about each
    /// live Claude Code process on this box right now? Spawns nothing, touches nothing.
    #[test]
    #[ignore]
    fn live_check_reads_the_real_registry_read_only() {
        let Some(procs) = read_cc_registry() else {
            println!("LIVE REAL: no registry dir → the guard would fall back to the 30-min rule");
            return;
        };
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        println!("LIVE REAL: {} entr(ies) in ~/.claude/sessions", procs.len());
        for p in &procs {
            let verdict = classify_cc_registry(std::slice::from_ref(p), &p.cwd, None, now, &pid_alive);
            println!(
                "  pid {} name {} status {} alive {} cwd {} → {:?}",
                p.pid,
                p.name,
                p.status,
                pid_alive(p.pid),
                p.cwd,
                verdict
            );
        }
    }

    // The prober itself, on this machine: our own pid is alive, a fabricated one is not.
    #[test]
    fn pid_alive_sees_this_process_and_not_a_fabricated_one() {
        assert!(pid_alive(std::process::id() as i32));
        assert!(!pid_alive(999_999));
        assert!(!pid_alive(0));
    }
}
