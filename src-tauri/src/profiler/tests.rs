use super::*;

const ME: u32 = 100;
const HOME: &str = "C:/mock/alpha/AppData/Local/com.example.mizar/session-host";

fn row(pid: u32, ppid: u32, exe: &str, cmd: &str) -> WinProc {
    WinProc {
        pid,
        ppid,
        exe: exe.into(),
        cmd: (!cmd.is_empty()).then(|| cmd.to_string()),
        elapsed_s: 60,
    }
}

fn launcher() -> ProcIdentity {
    ProcIdentity {
        pid: ME,
        ppid: 1,
        role: "launcher".into(),
        label: "launcher".into(),
        elapsed_s: 60,
        session_id: None,
    }
}

fn reg(pid: i32, sid: &str, job: &str, name: &str) -> CcProcess {
    CcProcess {
        pid,
        session_id: sid.into(),
        cwd: "/mock/alpha".into(),
        status: "idle".into(),
        status_updated_at: 0,
        started_at: 0,
        name: name.into(),
        kind: "bg".into(),
        entrypoint: "cli".into(),
        job_id: Some(job.into()),
    }
}

/// His machine's shape on 28.11 (names replaced): the daemon (WMI's child), two background sessions
/// each under its pty host, one pane attached to the first, a second Mizar's host, another app.
fn machine() -> Vec<WinProc> {
    vec![
        row(ME, 1, "claude-launcher.exe", ""),
        row(
            900,
            50,
            "claude.exe",
            r"C:\mock\bin\claude.exe daemon run --origin transient",
        ),
        row(
            910,
            900,
            "claude.exe",
            r"C:\mock\bin\claude.exe --bg-pty-host \\.\pipe\cc-daemon-9b2e-pty-a4a4f6ae 200 50 -- C:\mock\bin\claude.exe --session-id a4a4f6ae-e787-4a26-979a-9d2e4621ab39",
        ),
        row(
            911,
            910,
            "claude.exe",
            r"C:\mock\bin\claude.exe --session-id a4a4f6ae-e787-4a26-979a-9d2e4621ab39 --name alpha",
        ),
        row(
            920,
            900,
            "claude.exe",
            r"C:\mock\bin\claude.exe --bg-pty-host \\.\pipe\cc-daemon-9b2e-pty-93cfa097 200 50 -- C:\mock\bin\claude.exe --resume 93cfa097-cda8-455b-856f-ddd0d8cbf58b",
        ),
        row(
            921,
            920,
            "claude.exe",
            r"C:\mock\bin\claude.exe --resume 93cfa097-cda8-455b-856f-ddd0d8cbf58b --name beta",
        ),
        row(930, ME, "claude.exe", r"C:\mock\bin\claude.exe attach a4a4f6ae"),
        row(
            940,
            7,
            "claude.exe",
            r#""C:\Program Files\Other App\claude.exe" --type=renderer"#,
        ),
    ]
}

fn registry() -> Vec<CcProcess> {
    vec![
        // after a /clear the row names the new session id; the job stays the process's own
        reg(911, "77e948f6-6f09-45c7-a705-7392a3269275", "a4a4f6ae", "alpha"),
        reg(921, "93cfa097-cda8-455b-856f-ddd0d8cbf58b", "93cfa097", "beta"),
    ]
}

fn roles(tree: &[ProfProc]) -> Vec<(u32, &str)> {
    let mut v: Vec<(u32, &str)> = tree.iter().map(|n| (n.pid, n.role.as_str())).collect();
    v.sort();
    v
}

#[test]
fn b691_a_panes_background_session_is_found_by_its_attach_job_after_a_clear() {
    let tree = classify(&[launcher()], &machine(), ME, Some(HOME), &registry(), &[]);
    assert_eq!(
        roles(&tree),
        vec![
            (ME, "launcher"),
            (900, "daemon"),
            (910, "pty-host"),
            (911, "background"),
            (930, "attach")
        ]
    );
    let bg = tree.iter().find(|n| n.pid == 911).unwrap();
    assert!(bg.pane);
    assert_eq!(bg.job.as_deref(), Some("a4a4f6ae"));
    assert_eq!(
        bg.session_id.as_deref(),
        Some("77e948f6-6f09-45c7-a705-7392a3269275")
    );
    assert_eq!(bg.name.as_deref(), Some("alpha"));
    assert_eq!(bg.ppid, 910, "the daemon's tree, not Mizar's");
}

#[test]
fn b691_a_pane_session_id_finds_a_background_session_with_no_attach_client() {
    let ids = vec!["93cfa097-cda8-455b-856f-ddd0d8cbf58b".to_string()];
    let tree = classify(&[launcher()], &machine(), ME, Some(HOME), &registry(), &ids);
    let r = roles(&tree);
    assert!(r.contains(&(921, "background")) && r.contains(&(920, "pty-host")));
    assert!(r.contains(&(911, "background")), "the attached one stays");
}

#[test]
fn b691_a_session_no_pane_shows_and_a_dead_registry_row_are_left_out() {
    let mut reg = registry();
    reg.push(reg_dead());
    let tree = classify(&[launcher()], &machine(), ME, Some(HOME), &reg, &[]);
    let pids: Vec<u32> = tree.iter().map(|n| n.pid).collect();
    assert!(!pids.contains(&921) && !pids.contains(&920), "beta is no pane's");
    assert!(!pids.contains(&4242), "a crashed process leaves its file");
    assert!(!pids.contains(&940), "another app's claude.exe");
}

fn reg_dead() -> CcProcess {
    reg(4242, "f696315a-6966-46fe-9cb7-c0592de2f4f9", "a4a4f6ae", "gone")
}

#[test]
fn b691_panes_under_this_mizars_session_host_are_ours_and_another_mizars_are_not() {
    let mut rows = machine();
    rows.retain(|r| r.pid != 930);
    rows.push(row(
        500,
        4,
        "claude-session-host.exe",
        &format!(
            r#""{}\bin\v1-ab\claude-session-host.exe" C:\mock\plan.json"#,
            HOME.replace('/', r"\")
        ),
    ));
    rows.push(row(
        501,
        500,
        "claude.exe",
        r"C:\mock\bin\claude.exe attach a4a4f6ae",
    ));
    rows.push(row(
        510,
        500,
        "claude.exe",
        r"C:\mock\bin\claude.exe --session-id 2b9c0e1d-0000-4000-8000-000000000001",
    ));
    rows.push(row(
        600,
        4,
        "claude-session-host.exe",
        r"C:\mock\beta\session-host\bin\v1-ab\claude-session-host.exe C:\mock\plan.json",
    ));
    rows.push(row(
        601,
        600,
        "claude.exe",
        r"C:\mock\bin\claude.exe attach 93cfa097",
    ));
    let tree = classify(&[launcher()], &rows, ME, Some(HOME), &registry(), &[]);
    let r = roles(&tree);
    assert!(
        r.contains(&(500, "session-host")) && r.contains(&(501, "attach")) && r.contains(&(510, "claude"))
    );
    assert!(
        r.contains(&(911, "background")),
        "found through the host's attach client"
    );
    assert!(
        !r.iter().any(|(p, _)| [600, 601, 921].contains(p)),
        "the other Mizar's host and its session"
    );
}

fn at(t: &str, k: &str) -> String {
    format!(r#"{{"t":"{t}","k":"{k}","ms":1}}"#)
}

#[test]
fn b691_the_ring_is_the_last_ten_minutes_of_the_kinds_shown() {
    let now = chrono::DateTime::parse_from_rfc3339("2026-11-28T18:30:00.000Z")
        .unwrap()
        .to_utc();
    let lines = vec![
        at("2026-11-28T18:19:59.999Z", "ipc-slow"),
        at("2026-11-28T18:20:00.000Z", "main-slow"),
        at("2026-11-28T18:25:00.000Z", "pane-ready"),
        "not json".to_string(),
        r#"{"k":"proc"}"#.to_string(),
        at("2026-11-28T18:29:59.000Z", "proc"),
        at("2026-11-28T18:29:59.500Z", "long-frame"),
    ];
    let ring = ring_window(&lines, now, RING_MINUTES);
    let kinds: Vec<&str> = ring.iter().map(|v| v["k"].as_str().unwrap()).collect();
    assert_eq!(kinds, vec!["main-slow", "proc", "long-frame"]);
}

#[test]
fn b691_command_lines_name_their_kind() {
    assert_eq!(
        claude_kind(r#""C:\a b\claude.exe" attach 1a2b3c4d"#),
        ClaudeKind::Attach("1a2b3c4d".into())
    );
    assert_eq!(claude_kind("/opt/bin/claude daemon run"), ClaudeKind::Daemon);
    assert_eq!(claude_kind("/opt/bin/claude --resume"), ClaudeKind::Other);
}

#[test]
fn b691_7_the_page_memory_is_read_from_the_devtools_answers() {
    let dom = serde_json::json!({ "documents": 3, "nodes": 11262, "jsEventListeners": 2210 });
    let heap = serde_json::json!({ "usedSize": 46137344.0, "totalSize": 52428800.0, "embedderHeapUsedSize": 99614720.0, "backingStorageSize": 1048576.0 });
    let m = page_memory_from(&dom, &heap);
    assert!(m.supported);
    assert_eq!(
        (m.nodes, m.documents, m.listeners),
        (Some(11262), Some(3), Some(2210))
    );
    assert_eq!(
        (m.js_used_kb, m.js_total_kb, m.embedder_kb, m.backing_kb),
        (Some(45056), Some(51200), Some(97280), Some(1024))
    );
    // an older engine without the embedder and backing numbers
    let old = page_memory_from(
        &dom,
        &serde_json::json!({ "usedSize": 1024.0, "totalSize": 2048.0 }),
    );
    assert_eq!((old.embedder_kb, old.backing_kb), (None, None));
}

#[test]
fn b691_9_a_period_of_reads_becomes_one_sample_of_its_low_point() {
    let mut p = PagePeriod::default();
    let t0 = 1_000_000;
    // open: 15 minutes; the heap swings with the page's own collections, the low point is kept
    assert_eq!(p.read(t0, 50_000, Some(900), true), None);
    assert_eq!(p.read(t0 + 60_000, 41_000, None, true), None);
    assert_eq!(
        p.read(t0 + PAGE_PERIOD_OPEN_MS - 1, 55_000, Some(950), true),
        None
    );
    let s = p.read(t0 + PAGE_PERIOD_OPEN_MS, 48_000, Some(960), true).unwrap();
    assert_eq!(
        (s.js_min_kb, s.nodes, s.reads, s.period_ms),
        (41_000, Some(960), 4, PAGE_PERIOD_OPEN_MS)
    );
    // the next period starts at its first read; closed, it lasts an hour
    let t1 = t0 + PAGE_PERIOD_OPEN_MS + 60_000;
    assert_eq!(p.read(t1, 60_000, None, false), None);
    assert_eq!(p.read(t1 + PAGE_PERIOD_OPEN_MS, 59_000, None, false), None);
    let s = p.read(t1 + PAGE_PERIOD_CLOSED_MS, 62_000, None, false).unwrap();
    assert_eq!((s.js_min_kb, s.nodes, s.reads), (59_000, None, 3));
}
