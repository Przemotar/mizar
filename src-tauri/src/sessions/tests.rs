//! sessions.rs's tests, in their own file (B751, the ratchet).

use super::transcript_jsonl_path;
use std::path::PathBuf;

/// B492: a new process starts now; a host re-attach keeps the host's start; joining a running
/// process of unknown start sends no cutoff.
#[test]
fn process_started_at_follows_the_process_not_the_pane() {
    let now = "2026-11-08T10:00:00+00:00".to_string();
    assert_eq!(
        super::process_started_at(false, false, 0, now.clone()),
        Some(now.clone())
    );
    let hosted = super::process_started_at(true, true, 1_761_400_000_000, now.clone()).unwrap();
    assert_eq!(
        chrono::DateTime::parse_from_rfc3339(&hosted)
            .unwrap()
            .timestamp_millis(),
        1_761_400_000_000
    );
    assert_eq!(super::process_started_at(true, false, 0, now.clone()), None);
    assert_eq!(super::process_started_at(true, true, 0, now), None);
}

/// B25: a missing folder is refused with the machine-greppable prefix; an existing one passes.
#[test]
fn check_spawn_dir_refuses_a_missing_folder() {
    let here = std::env::temp_dir();
    assert!(super::check_spawn_dir(&here).is_ok());
    let gone = here.join("claude-launcher-b25-no-such-folder-7f3a");
    let err = super::check_spawn_dir(&gone).unwrap_err();
    assert!(err.starts_with("MISSING_DIR: "), "{err}");
    assert!(err.contains("claude-launcher-b25-no-such-folder-7f3a"), "{err}");
    // A FILE where the folder should be is not a folder either.
    let file = here.join("claude-launcher-b25-a-file.txt");
    std::fs::write(&file, "x").unwrap();
    assert!(super::check_spawn_dir(&file).is_err());
    let _ = std::fs::remove_file(&file);
}

/// s698 T1415: a child with the parent's CLAUDECODE / CLAUDE_CODE_SESSION_ID thinks it is nested
/// and writes no transcript. The scrub drops identity/nesting vars and keeps auth, PATH, marker.
#[test]
fn cc_nesting_env_scrub_list() {
    for k in [
        "CLAUDECODE",
        "CLAUDE_CODE_CHILD_SESSION",
        "CLAUDE_CODE_SESSION_ID",
        "CLAUDE_CODE_ENTRYPOINT",
        "CLAUDE_PROJECT_DIR",
        "CLAUDE_EFFORT",
    ] {
        assert!(super::is_cc_nesting_env(k), "{k} must be scrubbed");
    }
    for k in [
        "PATH",
        "ANTHROPIC_API_KEY",
        "CLAUDE_LAUNCHER_SESSION",
        "HOME",
        "COMSPEC",
    ] {
        assert!(!super::is_cc_nesting_env(k), "{k} must be forwarded");
    }
}

#[test]
fn backlog_append_capped_drops_oldest() {
    // T1371: the replay buffer keeps the NEWEST bytes (a late joiner needs the current screen).
    let mut b = Vec::new();
    super::append_capped(&mut b, b"aaaa", 8);
    super::append_capped(&mut b, b"bbbb", 8);
    assert_eq!(b, b"aaaabbbb");
    super::append_capped(&mut b, b"cc", 8);
    assert_eq!(b, b"aabbbbcc"); // oldest 2 dropped
                                // One chunk larger than the cap → keep its TAIL.
    super::append_capped(&mut b, b"0123456789", 8);
    assert_eq!(b, b"23456789");
}

#[test]
fn session_state_labels_are_stable_wire_format() {
    // T1371: these strings are an external contract (frontend + /orchestrator/sessions).
    use crate::SessionState;
    assert_eq!(super::session_state_label(SessionState::Active), "active");
    assert_eq!(
        super::session_state_label(SessionState::PausedExternal),
        "paused-external"
    );
    assert_eq!(super::session_state_label(SessionState::Crashed), "crashed");
}

#[test]
fn pty_identity_args_resume_vs_fresh() {
    // Resume passes --resume with the SAME uuid; fresh passes --session-id (T1368 F1).
    assert_eq!(
        super::pty_identity_args(true, "abc-123"),
        ["--resume".to_string(), "abc-123".to_string()]
    );
    assert_eq!(
        super::pty_identity_args(false, "abc-123"),
        ["--session-id".to_string(), "abc-123".to_string()]
    );
}

// T1107 #1 - the None branch is the orphan-child path: it must surface an Err.
#[test]
fn transcript_path_errors_when_home_missing() {
    let r = transcript_jsonl_path(None, "C--proj", "uuid-1", false);
    assert!(r.is_err(), "missing home dir must be an error, got {r:?}");
}

/// T1907: resuming a session whose transcript EnterWorktree moved tails the moved file.
#[test]
fn a_resumed_session_tails_its_moved_transcript() {
    let home = std::env::temp_dir().join(format!("t1907-home-{}", uuid::Uuid::new_v4()));
    let moved = home
        .join(".claude")
        .join("projects")
        .join("C--Repo--claude-worktrees-wt");
    std::fs::create_dir_all(&moved).unwrap();
    std::fs::write(moved.join("abc-123.jsonl"), "{}\n").unwrap();
    let p = transcript_jsonl_path(Some(home.clone()), "C--Repo", "abc-123", true).unwrap();
    assert_eq!(p, moved.join("abc-123.jsonl"));
    // A fresh session never adopts another dir's file.
    let p = transcript_jsonl_path(Some(home.clone()), "C--Repo", "abc-123", false).unwrap();
    assert!(p.ends_with("C--Repo/abc-123.jsonl"), "{p:?}");
    std::fs::remove_dir_all(&home).ok();
}

#[test]
fn transcript_path_builds_under_home_claude_projects() {
    let p = transcript_jsonl_path(Some(PathBuf::from("/fakehome")), "C--Repo-x", "abc-123", false)
        .expect("home present → Ok");
    // Assert on the PathBuf components (separator-agnostic — avoids Windows `\` vs `/`).
    let comps: Vec<String> = p
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect();
    let tail = &comps[comps.len().saturating_sub(4)..];
    assert_eq!(
        tail,
        [".claude", "projects", "C--Repo-x", "abc-123.jsonl"],
        "unexpected transcript path tail: {tail:?}"
    );
}

/// B793 (qa-run C52, Mac twin): a restored pane of a session that never got a message ended at once
/// ('exit 1: claude --resume <id>', "No conversation found"): running nowhere with no transcript, it
/// starts fresh; a session running in a host or Claude Code's background is joined, not restarted.
#[test]
fn b793_a_resume_with_nothing_to_open_starts_fresh() {
    let dir = std::path::Path::new("C:/no/such/b793-project");
    let uuid = "b793-0000-4c1d-9e0a-000000000000";
    assert!(super::guard::resume_finds_nothing(false, dir, uuid));
    assert!(
        !super::guard::resume_finds_nothing(true, dir, uuid),
        "running somewhere: joined"
    );
}
