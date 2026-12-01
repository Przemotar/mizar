use super::*;

/// A binary SID: revision 1, `subs` sub-authorities, authority 5 (NT), the given sub-authorities.
fn sid(subs: &[u32]) -> Vec<u8> {
    let mut b = vec![1u8, subs.len() as u8, 0, 0, 0, 0, 0, 5];
    for s in subs {
        b.extend_from_slice(&s.to_le_bytes());
    }
    b
}

#[test]
fn b418_only_a_pipe_served_by_the_same_user_is_ours() {
    let me = sid(&[21, 1_111, 2_222, 3_333, 1001]);
    assert!(same_user_sid(Some(&me), Some(&me.clone())));
    // Another account on the same machine: same domain part, another RID.
    let other = sid(&[21, 1_111, 2_222, 3_333, 1002]);
    assert!(!same_user_sid(Some(&other), Some(&me)));
    // SYSTEM (S-1-5-18) is not the owner either.
    assert!(!same_user_sid(Some(&sid(&[18])), Some(&me)));
    // Fail-closed: an unknown server or an unknown self is never a match.
    assert!(!same_user_sid(None, Some(&me)));
    assert!(!same_user_sid(Some(&me), None));
    assert!(!same_user_sid(None, None));
    // Malformed bytes (empty, truncated, wrong revision) never match, even equal ones.
    assert!(!same_user_sid(Some(&[]), Some(&[])));
    let truncated = me[..me.len() - 1].to_vec();
    assert!(!same_user_sid(Some(&truncated), Some(&truncated)));
    let mut wrong_rev = me.clone();
    wrong_rev[0] = 2;
    assert!(!same_user_sid(Some(&wrong_rev), Some(&wrong_rev)));
}

#[test]
fn b418_a_foreign_or_unreadable_pipe_owner_is_refused_by_name() {
    let me = sid(&[21, 1_111, 2_222, 3_333, 1001]);
    let other = sid(&[21, 1_111, 2_222, 3_333, 1002]);
    assert_eq!(pipe_owner_verdict(Ok(&me), Some(&me)), Ok(()));
    assert!(pipe_owner_verdict(Ok(&other), Some(&me))
        .unwrap_err()
        .contains("another account"));
    assert!(pipe_owner_verdict(Err("access denied"), Some(&me))
        .unwrap_err()
        .contains("access denied"));
    assert!(pipe_owner_verdict(Ok(&me), None)
        .unwrap_err()
        .contains("this process's own account"));
}

#[test]
fn b418_a_failed_read_is_not_cached_a_good_one_is() {
    let cell: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
    assert_eq!(cached_or_retry(&cell, || Err::<Vec<u8>, _>("busy")), None);
    assert!(cell.get().is_none(), "a failure is not remembered");
    assert_eq!(
        cached_or_retry(&cell, || Ok::<_, &str>(vec![1, 2])),
        Some(&vec![1, 2])
    );
    // Cached: the reader is not called again.
    assert_eq!(
        cached_or_retry(&cell, || -> Result<Vec<u8>, &str> { panic!("read twice") }),
        Some(&vec![1, 2])
    );
}

#[test]
fn the_trampoline_leaves_the_job_with_no_console_and_its_own_group() {
    assert_eq!(TRAMPOLINE_FLAGS, 0x0100_0208, "design § (1) scenario C");
    assert_ne!(TRAMPOLINE_FLAGS & CREATE_BREAKAWAY_FROM_JOB, 0);
    assert_ne!(TRAMPOLINE_FLAGS & DETACHED_PROCESS, 0);
    assert_ne!(TRAMPOLINE_FLAGS & CREATE_NEW_PROCESS_GROUP, 0);
}

#[test]
fn access_denied_on_the_spawn_falls_back_to_direct_and_names_the_job() {
    let e = io::Error::from_raw_os_error(5);
    match classify_spawn_error(&e) {
        HostError::Fallback(m) => assert!(m.contains("break away"), "{m}"),
        other => panic!("{other:?}"),
    }
    // Any other spawn failure started nothing either: a fallback, never a refusal.
    let e = io::Error::from_raw_os_error(2);
    assert!(matches!(classify_spawn_error(&e), HostError::Fallback(_)));
}

#[test]
fn breakaway_is_possible_outside_a_job_or_when_the_job_allows_it() {
    assert!(job_allows_breakaway(false, 0));
    assert!(job_allows_breakaway(true, JOB_OBJECT_LIMIT_BREAKAWAY_OK));
    assert!(job_allows_breakaway(
        true,
        JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK | 0x2000
    ));
    // Scenario D: KILL_ON_JOB_CLOSE (0x2000) alone.
    assert!(!job_allows_breakaway(true, 0x2000));
}

#[test]
fn the_versioned_copy_is_named_by_major_and_content() {
    let home = Path::new("h");
    let a = versioned_exe_path(home, b"build-a");
    let b = versioned_exe_path(home, b"build-b");
    assert_ne!(a, b);
    assert_eq!(a, versioned_exe_path(home, b"build-a"));
    let dir = a
        .parent()
        .unwrap()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert!(dir.starts_with(&format!("v{PROTO_MAJOR}-")), "{dir}");
    assert_eq!(a.file_name().unwrap(), HOST_EXE);
    assert_eq!(fnv1a64(b""), 0xcbf2_9ce4_8422_2325);
}

#[test]
fn the_copy_is_made_once_and_reused() {
    let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let src = dir.join("src.exe");
    std::fs::write(&src, b"fake host binary").unwrap();
    let home = dir.join("home");
    let first = versioned_copy(&home, &src).unwrap();
    assert_eq!(std::fs::read(&first).unwrap(), b"fake host binary");
    assert_eq!(versioned_copy(&home, &src).unwrap(), first);
    std::fs::write(&src, b"a rebuilt host binary").unwrap();
    assert_ne!(
        versioned_copy(&home, &src).unwrap(),
        first,
        "a new build gets a new dir"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

fn source_with_sidecar(dir: &Path) -> PathBuf {
    std::fs::create_dir_all(dir.join("x64")).unwrap();
    std::fs::write(dir.join("conpty.dll"), b"the dll").unwrap();
    std::fs::write(dir.join("x64").join("OpenConsole.exe"), b"the console").unwrap();
    let src = dir.join(HOST_EXE);
    std::fs::write(&src, b"the host").unwrap();
    src
}

/// B478 (d): the pair lands where the host looks, and `pty` counts it as a sidecar there.
#[test]
fn the_conpty_pair_goes_beside_the_host() {
    let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
    let src = source_with_sidecar(&dir.join("launcher"));
    let exe = versioned_copy(&dir.join("home"), &src).unwrap();
    let folder = exe.parent().unwrap();
    assert!(crate::pty::sidecar_conpty_in(folder));
    assert_eq!(std::fs::read(folder.join("conpty.dll")).unwrap(), b"the dll");
    assert_eq!(
        std::fs::read(folder.join("x64").join("OpenConsole.exe")).unwrap(),
        b"the console"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// The upgrade path: a folder an older build made holds this host and no pair.
#[test]
fn a_folder_from_an_older_build_gets_the_pair() {
    let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
    let launcher = dir.join("launcher");
    let src = source_with_sidecar(&launcher);
    let home = dir.join("home");
    let exe = versioned_exe_path(&home, b"the host");
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    std::fs::write(&exe, b"the host").unwrap();
    assert_eq!(versioned_copy(&home, &src).unwrap(), exe);
    assert!(crate::pty::sidecar_conpty_in(exe.parent().unwrap()));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn half_a_pair_or_none_is_not_copied() {
    let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
    let launcher = dir.join("launcher");
    let src = source_with_sidecar(&launcher);
    std::fs::remove_file(launcher.join("x64").join("OpenConsole.exe")).unwrap();
    let exe = versioned_copy(&dir.join("home"), &src).unwrap();
    let folder = exe.parent().unwrap();
    assert!(exe.is_file(), "the host itself is still copied");
    assert!(!folder.join("conpty.dll").exists());
    assert!(!folder.join("x64").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

/// A running host keeps `conpty.dll` loaded and `OpenConsole.exe` running from this folder: a new
/// spawn from the same build still works beside it.
#[cfg(windows)]
#[test]
fn a_pair_a_running_host_holds_does_not_fail_the_spawn() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
    let launcher = dir.join("launcher");
    let src = source_with_sidecar(&launcher);
    let home = dir.join("home");
    let exe = versioned_copy(&home, &src).unwrap();
    let held = exe.parent().unwrap().join("conpty.dll");
    std::fs::write(launcher.join("conpty.dll"), b"a new dll").unwrap();
    const FILE_SHARE_READ: u32 = 1;
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&held)
        .unwrap();
    assert_eq!(versioned_copy(&home, &src).unwrap(), exe);
    assert_eq!(std::fs::read(&held).unwrap(), b"the dll", "the held file stays");
    assert!(crate::pty::sidecar_conpty_in(exe.parent().unwrap()));
    drop(lock);
    let _ = std::fs::remove_dir_all(&dir);
}

/// The call only works if it comes before the first ConPTY: the DLL loads with the first session.
#[test]
fn the_host_narrows_its_dll_search_before_it_does_anything_else() {
    let src = include_str!("../bin/claude-session-host.rs");
    let run = &src[src.find("pub fn run() -> i32").unwrap()..];
    let call = run.find("restrict_dll_search()").expect("the host calls it");
    assert!(call < run.find("std::env::args()").unwrap());
}

/// B478 (g): a copy of the right length with other bytes in it is not the host.
#[test]
fn a_same_sized_copy_with_other_bytes_is_replaced() {
    let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let src = dir.join("src.exe");
    std::fs::write(&src, b"the real host").unwrap();
    let home = dir.join("home");
    let copy = versioned_copy(&home, &src).unwrap();
    std::fs::write(&copy, b"the fake host").unwrap();
    assert_eq!(versioned_copy(&home, &src).unwrap(), copy);
    assert_eq!(std::fs::read(&copy).unwrap(), b"the real host");
    let _ = std::fs::remove_dir_all(&dir);
}

/// B478 (g): the folder is named by the exe's hash, so an exe that differs is not a build that
/// moved on, and it must not run. The error is what makes the spawn a direct session.
#[cfg(windows)]
#[test]
fn a_differing_exe_that_cannot_be_replaced_is_refused() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let src = dir.join("src.exe");
    std::fs::write(&src, b"the real host").unwrap();
    let home = dir.join("home");
    let copy = versioned_copy(&home, &src).unwrap();
    std::fs::write(&copy, b"the fake host").unwrap();
    const FILE_SHARE_READ: u32 = 1;
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&copy)
        .unwrap();
    let e = versioned_copy(&home, &src).unwrap_err();
    assert!(e.to_string().contains("could not be replaced"), "{e}");
    assert_eq!(
        std::fs::read(&copy).unwrap(),
        b"the fake host",
        "the locked file stays"
    );
    let leftovers = std::fs::read_dir(copy.parent().unwrap()).unwrap().count();
    assert_eq!(leftovers, 1, "no temporary file stays behind");
    drop(lock);
    versioned_copy(&home, &src).unwrap();
    assert_eq!(
        std::fs::read(&copy).unwrap(),
        b"the real host",
        "free again: replaced"
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// A running host locks its exe too, and that is no reason to refuse: the bytes are right.
#[cfg(windows)]
#[test]
fn a_locked_exe_with_the_right_bytes_is_used() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let src = dir.join("src.exe");
    std::fs::write(&src, b"the real host").unwrap();
    let home = dir.join("home");
    let copy = versioned_copy(&home, &src).unwrap();
    const FILE_SHARE_READ: u32 = 1;
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&copy)
        .unwrap();
    assert_eq!(versioned_copy(&home, &src).unwrap(), copy);
    drop(lock);
    let _ = std::fs::remove_dir_all(&dir);
}

/// B478 review: the first spawns of a fresh home agree on one token, and none falls to direct.
#[test]
fn parallel_first_spawns_share_one_token() {
    let dir = std::env::temp_dir().join(format!("lc-host-token-{}", uuid::Uuid::new_v4()));
    let start = std::sync::Barrier::new(8);
    let tokens: Vec<String> = std::thread::scope(|s| {
        let all: Vec<_> = (0..8)
            .map(|_| {
                s.spawn(|| {
                    start.wait();
                    load_or_create_token(&dir).unwrap()
                })
            })
            .collect();
        all.into_iter().map(|t| t.join().unwrap()).collect()
    });
    assert!(tokens.iter().all(|t| t == &tokens[0]), "{tokens:?}");
    let held = std::fs::read_to_string(dir.join("token")).unwrap();
    assert_eq!(held.trim(), tokens[0]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_token_is_created_once_and_then_read_back() {
    let dir = std::env::temp_dir().join(format!("lc-host-token-{}", uuid::Uuid::new_v4()));
    let t = load_or_create_token(&dir).unwrap();
    assert_eq!(t.len(), 64);
    assert_eq!(load_or_create_token(&dir).unwrap(), t);
    let _ = std::fs::remove_dir_all(&dir);
}

/// B478 (c): a token an older build left with the folder's ACL is closed on its next read, and
/// stays the same token: running hosts know it, and it is what lets a new launcher reach them.
#[cfg(windows)]
#[test]
fn a_token_from_an_older_build_is_kept_and_closed() {
    let dir = std::env::temp_dir().join(format!("lc-host-token-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("token");
    std::fs::write(&path, "from-an-older-build\n").unwrap();
    assert!(!owner_acl::is_owner_only(&path));
    assert_eq!(load_or_create_token(&dir).unwrap(), "from-an-older-build");
    assert!(owner_acl::is_owner_only(&dir));
    assert!(owner_acl::is_owner_only(&path));
    assert_eq!(load_or_create_token(&dir).unwrap(), "from-an-older-build");
    assert!(std::fs::remove_dir_all(&dir).is_ok());
}

#[cfg(windows)]
#[test]
fn a_new_token_is_owner_only_from_the_start() {
    let dir = std::env::temp_dir().join(format!("lc-host-token-{}", uuid::Uuid::new_v4()));
    let t = load_or_create_token(&dir).unwrap();
    assert!(owner_acl::is_owner_only(&dir));
    assert!(owner_acl::is_owner_only(&dir.join("token")));
    assert_eq!(std::fs::read_to_string(dir.join("token")).unwrap().trim(), t);
    assert!(std::fs::remove_dir_all(&dir).is_ok());
}

#[test]
fn the_host_env_is_complete_deduplicated_and_scrubbed() {
    let env = vec![
        ("Path".to_string(), "C:\\a".to_string()),
        ("CLAUDECODE".to_string(), "1".to_string()),
        ("TERM".to_string(), "dumb".to_string()),
        ("PATH".to_string(), "C:\\b".to_string()),
        ("TERM".to_string(), "xterm-256color".to_string()),
    ];
    let out = complete_env(&env, &["CLAUDECODE".to_string()]);
    assert_eq!(
        out,
        vec![
            ("Path".to_string(), "C:\\b".to_string()),
            ("TERM".to_string(), "xterm-256color".to_string()),
        ]
    );
}

/// T1872: a background session's project, from its transcript when the host is too old to say.
#[test]
fn the_transcript_names_the_working_dir_of_a_session() {
    let text = concat!(
        r#"{"type":"permission-mode","permissionMode":"default"}"#,
        "\n",
        r#"{"type":"user","cwd":"C:\\Bare\\website-opus55","message":{"role":"user","content":"hi"}}"#,
        "\n"
    );
    assert_eq!(
        crate::resume::parse_first_cwd(text).as_deref(),
        Some(r"C:\Bare\website-opus55")
    );
    assert_eq!(crate::resume::parse_first_cwd("not json\n{}\n"), None);

    let root = std::env::temp_dir().join(format!("lc-t1872-proj-{}", uuid::Uuid::new_v4()));
    let uuid = "e685864b-0467-45a9-8133-e6db1348949a";
    std::fs::create_dir_all(root.join("C--Bare-website-opus55")).unwrap();
    std::fs::write(
        root.join("C--Bare-website-opus55").join(format!("{uuid}.jsonl")),
        text,
    )
    .unwrap();
    assert_eq!(
        cwd_from_transcript(&root, uuid).as_deref(),
        Some(r"C:\Bare\website-opus55")
    );
    assert_eq!(
        cwd_from_transcript(&root, "59132923-d0e6-4333-ae1b-4cb1bdd4ed50"),
        None
    );
    // T1907: the transcript moved to the worktree's dir; the session belongs to its first cwd.
    std::fs::create_dir_all(root.join("C--Bare--claude-worktrees-w")).unwrap();
    std::fs::rename(
        root.join("C--Bare-website-opus55").join(format!("{uuid}.jsonl")),
        root.join("C--Bare--claude-worktrees-w")
            .join(format!("{uuid}.jsonl")),
    )
    .unwrap();
    assert_eq!(
        cwd_from_transcript(&root, uuid).as_deref(),
        Some(r"C:\Bare\website-opus55")
    );
    let _ = std::fs::remove_dir_all(&root);
}

/// T1872: only hosts THIS identity started are dialled (their log is under its home).
#[test]
fn only_hosts_this_identity_started_are_listed() {
    let home = std::env::temp_dir().join(format!("lc-t1872-home-{}", uuid::Uuid::new_v4()));
    let mine = "59132923-d0e6-4333-ae1b-4cb1bdd4ed50";
    std::fs::create_dir_all(home.join("logs")).unwrap();
    std::fs::write(home.join("logs").join(format!("{mine}.log")), "start").unwrap();
    assert!(started_here(&home, mine));
    assert!(!started_here(&home, "f0915d77-7c58-4b47-99b0-e9bc74969033"));
    assert!(!started_here(&home, "../token"), "not a uuid");
    let _ = std::fs::remove_dir_all(&home);
}

/// B378: the idle rule - pinned, off, unknown, under and over the threshold.
#[test]
fn an_idle_session_is_due_only_past_the_threshold_unpinned_and_on_evidence() {
    const H: u64 = 3_600_000;
    let now = 100 * H;
    let last = Some(now - 24 * H);
    assert!(idle_exit_due(last, now, 24, false), "exactly 24 h idle is due");
    assert!(idle_exit_due(Some(now - 30 * H), now, 24, false));
    assert!(
        !idle_exit_due(Some(now - 24 * H + 1), now, 24, false),
        "a millisecond short"
    );
    assert!(!idle_exit_due(last, now, 24, true), "a pin keeps it alive");
    assert!(
        !idle_exit_due(last, now, 0, false),
        "0 hours = the setting is off"
    );
    assert!(
        !idle_exit_due(None, now, 24, false),
        "unknown activity never ends a session"
    );
    assert!(
        !idle_exit_due(Some(now + H), now, 1, false),
        "a clock step back is not idleness"
    );
    assert!(
        idle_exit_due(Some(now - 2 * H), now, 1, false),
        "the hours are configurable"
    );
}

/// B378: last activity is the newer of the transcript's mtime and the host's start.
#[test]
fn last_activity_is_the_newer_of_the_transcript_and_the_host_start() {
    assert_eq!(last_activity_ms(Some(500), 100), Some(500));
    assert_eq!(
        last_activity_ms(Some(50), 100),
        Some(100),
        "a resumed session's old transcript"
    );
    assert_eq!(
        last_activity_ms(None, 100),
        Some(100),
        "no transcript yet: idle since the start"
    );
    assert_eq!(last_activity_ms(Some(50), 0), Some(50));
    assert_eq!(last_activity_ms(None, 0), None);
}

/// B378: activity is the newest `*.jsonl` of the session's project, wide on purpose: every folder
/// holding the uuid's transcript (it moved with a worktree), a sibling transcript (`/clear`
/// moved the process to a new id), its subagents, and the cwd's own folder - never an
/// unrelated project.
#[test]
fn project_activity_counts_every_folder_of_the_session_and_nothing_else() {
    use std::time::{Duration, UNIX_EPOCH};
    const H: u64 = 3_600_000;
    let t0 = 1_800_000_000_000u64;
    let root = std::env::temp_dir().join(format!("lc-b378-proj-{}", uuid::Uuid::new_v4()));
    let uuid = "e685864b-0467-45a9-8133-e6db1348949a";
    let put = |rel: &str, at: u64| {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, "{}\n").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&p)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_millis(at))
            .unwrap();
    };
    assert_eq!(project_activity_ms(&root, None, uuid), None, "no projects root");
    put(&format!("-mock-alpha/{uuid}.jsonl"), t0 + H);
    put(&format!("-mock-beta/{uuid}.jsonl"), t0 + 2 * H);
    put(
        "-mock-gamma/f0915d77-7c58-4b47-99b0-e9bc74969033.jsonl",
        t0 + 9 * H,
    );
    assert_eq!(
        project_activity_ms(&root, None, uuid),
        Some(t0 + 2 * H),
        "the uuid in two folders: the newer one, not the first match"
    );
    put(
        "-mock-beta/4dcadefe-1041-40fc-aa05-c76dbfe2f857.jsonl",
        t0 + 5 * H,
    );
    assert_eq!(
        project_activity_ms(&root, None, uuid),
        Some(t0 + 5 * H),
        "after /clear"
    );
    put(
        &format!("-mock-alpha/{uuid}/subagents/agent-a1.jsonl"),
        t0 + 7 * H,
    );
    assert_eq!(
        project_activity_ms(&root, None, uuid),
        Some(t0 + 7 * H),
        "a subagent works"
    );
    put(
        "-mock-delta/59132923-d0e6-4333-ae1b-4cb1bdd4ed50.jsonl",
        t0 + 8 * H,
    );
    assert_eq!(
        project_activity_ms(&root, Some("/mock/delta"), uuid),
        Some(t0 + 8 * H),
        "the cwd's own project folder"
    );
    assert!(
        project_activity_ms(&root, None, uuid) < Some(t0 + 9 * H),
        "an unrelated project never counts"
    );
    let _ = std::fs::remove_dir_all(&root);
}

/// B378: the quiet window's one read, and the deadline's headroom for the keys.
#[test]
fn output_in_the_quiet_window_or_a_short_deadline_refuses_the_keys() {
    use std::time::Duration;
    let w = QUIET_WINDOW;
    let aborted = || Err(io::Error::from_raw_os_error(995));
    assert_eq!(
        quiet_after(aborted(), w, w),
        Ok(()),
        "cancelled at the window: quiet"
    );
    assert!(
        quiet_after(Ok(1), Duration::from_millis(40), w).is_err(),
        "a spinner frame"
    );
    assert!(quiet_after(Ok(64), w, w).is_err(), "output, however late");
    assert!(quiet_after(Ok(0), w, w).is_err(), "the host went away");
    assert!(
        quiet_after(aborted(), Duration::from_millis(10), w).is_err(),
        "a real failure"
    );

    let deadline = Duration::from_secs(10);
    assert!(keys_fit(Duration::from_secs(2), deadline));
    assert!(keys_fit(Duration::from_secs(8), deadline), "exactly 2 s left");
    assert!(!keys_fit(Duration::from_millis(8_001), deadline));
    assert!(!keys_fit(Duration::MAX, deadline), "no overflow");
}

/// B378: each write is one `INPUT` frame, in order.
#[test]
fn every_write_becomes_one_input_frame() {
    use crate::host_protocol::{encode_frame, read_frame, FrameType};
    use std::io::Write;
    let mut w = InputFrames(Vec::new());
    w.write_all(b"/exit").unwrap();
    w.write_all(b"\r").unwrap();
    let wire = w.0;
    assert_eq!(
        wire,
        [
            encode_frame(FrameType::Input, b"/exit"),
            encode_frame(FrameType::Input, b"\r")
        ]
        .concat()
    );
    let mut r = &wire[..];
    let first = read_frame(&mut r).unwrap().unwrap();
    assert_eq!(
        (first.kind, first.payload.as_slice()),
        (FrameType::Input, &b"/exit"[..])
    );
}

#[test]
fn a_spawn_fallback_is_remembered_for_the_banner() {
    // Process-global and one-way: once set, the banner may not promise survival this run.
    note_fallback();
    assert!(fell_back());
}

// B690: a launcher started from cargo's deps folder is told to start the real binary; any other folder
// says nothing.
#[test]
fn b690_a_launcher_in_a_cargo_deps_folder_names_the_binary_to_start() {
    let release = std::path::Path::new("/mock/repo/src-tauri/target/release");
    let w =
        deps_build_warning(&release.join("deps").join("claude_launcher.exe")).expect("a deps folder warns");
    assert!(w.contains("cargo's build folder"), "{w}");
    let name = if cfg!(windows) {
        "claude-launcher.exe"
    } else {
        "claude-launcher"
    };
    assert!(w.contains(&release.join(name).display().to_string()), "{w}");
    assert_eq!(deps_build_warning(&release.join("claude-launcher.exe")), None);
    assert_eq!(
        deps_build_warning(std::path::Path::new("/opt/Mizar/Mizar.exe")),
        None
    );
}
