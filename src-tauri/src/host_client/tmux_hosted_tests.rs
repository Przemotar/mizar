//! B385: a tmux session becomes the same "Running in background" row a Windows host gives.
use super::*;
use crate::tmux_host::ListedSession;

fn listed(cwd: Option<&str>, dead: bool) -> ListedSession {
    ListedSession {
        uuid: "1b2c3d4e-0000-4000-8000-000000000001".into(),
        created_s: 1_761_400_000,
        pane_pid: Some(4242),
        server_pid: Some(900),
        dead,
        cwd: cwd.map(String::from),
    }
}

#[test]
fn the_row_carries_the_start_the_pids_the_memory_and_the_folder() {
    let h = hosted_from_tmux(&listed(Some("/mock/alpha"), false), None, |pid| {
        (pid == 4242).then_some(300 << 20)
    });
    assert_eq!(h.session_uuid, "1b2c3d4e-0000-4000-8000-000000000001");
    assert_eq!(h.started_at, 1_761_400_000_000);
    assert_eq!(h.claude_pid, Some(4242));
    assert_eq!(h.host_pid, 900);
    assert_eq!(h.memory_bytes, Some(300 << 20));
    assert_eq!(h.cwd.as_deref(), Some("/mock/alpha"));
    assert!(!h.exited);
    // no transcript known: activity falls back to the start, never before it
    assert_eq!(h.last_activity_ms, Some(1_761_400_000_000));
}

#[test]
fn a_dead_pane_reads_as_ended_and_a_missing_reading_stays_unknown() {
    let h = hosted_from_tmux(&listed(None, true), None, |_| None);
    assert!(h.exited);
    assert_eq!(h.memory_bytes, None);
    assert_eq!(h.cwd, None);
}
