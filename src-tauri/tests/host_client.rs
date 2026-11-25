//! T1819 H3/H4 (s849) — the launcher's client of the session host, driven the way
//! `spawn_session_pty` drives it: `host_client::spawn_or_attach` → the `MasterPty` / `Child` pair.
//!
//! The card's instrument: the client spawns a host with a ticking child → the client is dropped
//! → a NEW client re-attaches → ticks continue. FALSE ZERO guard: a "re-attach" that quietly
//! started a second host would also show ticks, so the second call must report `reattached` AND the
//! SAME host pid, and the child's pid must be the one the first client saw.
//!
//! The breakaway itself cannot be exercised under `cargo test` (cargo's job forbids it: measured,
//! see `a_breakaway_spawn_in_a_job_that_forbids_it_falls_back_and_starts_nothing`); these tests
//! spawn without the flag and pin everything else.
//!
//! The ticking child is PowerShell, not `claude`: no model turn, no hooks, no session registry.
#![cfg(windows)]

use claude_launcher_lib::host_client::{self, HostConfig};
use claude_launcher_lib::host_protocol::HostPlan;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::Command;
use std::sync::mpsc;
use std::time::{Duration, Instant};

const HOST: &str = env!("CARGO_BIN_EXE_claude-session-host");
const TICKER: &str =
    "$i=0; while($true){ $i++; Write-Output ('tick {0:D6}' -f $i); Start-Sleep -Milliseconds 200 }";

fn max_tick(s: &str) -> u32 {
    s.match_indices("tick ")
        .filter_map(|(i, _)| s.get(i + 5..i + 11)?.parse().ok())
        .max()
        .unwrap_or(0)
}

/// Read the pair's stream on a thread (a `Read` has no timeout) until `max tick >= want`.
fn read_ticks(mut reader: Box<dyn Read + Send>, want: u32, secs: u64) -> (u32, Box<dyn Read + Send>) {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut text = String::new();
        loop {
            let n = reader.read(&mut buf).unwrap_or(0);
            if n == 0 {
                let _ = tx.send((max_tick(&text), reader));
                return;
            }
            text.push_str(&String::from_utf8_lossy(&buf[..n]));
            if max_tick(&text) >= want {
                let _ = tx.send((max_tick(&text), reader));
                return;
            }
        }
    });
    rx.recv_timeout(Duration::from_secs(secs))
        .unwrap_or_else(|_| panic!("no tick >= {want} within {secs} s"))
}

fn pid_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, FALSE, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
        if h.is_null() {
            return false;
        }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(h, &mut code);
        CloseHandle(h);
        ok != 0 && code == STILL_ACTIVE as u32
    }
}

fn wait_dead(pid: u32, secs: u64) -> bool {
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_secs(secs) {
        if !pid_alive(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    !pid_alive(pid)
}

/// Stops the host THIS test started (by the pid its HELLO_OK reported) if an assert fails half-way,
/// and removes the temp home.
struct Cleanup {
    home: PathBuf,
    host_pid: Option<u32>,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        if let Some(pid) = self.host_pid {
            if pid_alive(pid) {
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .output();
            }
        }
        std::thread::sleep(Duration::from_millis(300));
        let _ = std::fs::remove_dir_all(&self.home);
    }
}

#[test]
fn a_new_client_re_attaches_to_the_same_host_and_the_ticks_continue() {
    let uuid = uuid::Uuid::new_v4().to_string();
    let home = std::env::temp_dir().join(format!("lc-host-client-{}", &uuid[..8]));
    std::fs::create_dir_all(&home).unwrap();
    let mut cleanup = Cleanup {
        home: home.clone(),
        host_pid: None,
    };
    let cfg = HostConfig {
        home: home.clone(),
        source_exe: PathBuf::from(HOST),
        // MEASURED (first run): `cargo test` runs its tests inside cargo's own job, which does not
        // allow breakaway, so a breakaway spawn fails there with os error 5 (the fallback test
        // below pins that). These hosts stay in cargo's job, which also ends them with the run.
        breakaway: false,
    };
    let plan = || HostPlan {
        session_uuid: uuid.clone(),
        program: "powershell.exe".into(),
        args: vec!["-NoProfile".into(), "-Command".into(), TICKER.into()],
        env: std::env::vars().collect(),
        cwd: home.to_string_lossy().into_owned(),
        cols: 200,
        rows: 50,
        token: String::new(),
        log_path: home.join("host.log").to_string_lossy().into_owned(),
        exit_grace_secs: Some(2),
    };
    let log = || std::fs::read_to_string(home.join("host.log")).unwrap_or_default();

    // 1. The first client STARTS a host (through the trampoline) and sees the child tick.
    let first = host_client::spawn_or_attach(&cfg, plan()).expect("spawn");
    cleanup.host_pid = Some(first.hello.host_pid);
    assert!(!first.reattached, "nothing was running for a fresh uuid");
    let host_pid = first.hello.host_pid;
    let claude_pid = first.hello.claude_pid.expect("the host reports its child's pid");
    let exe_used = host_client::versioned_exe_path(&home, &std::fs::read(HOST).unwrap());
    assert!(exe_used.is_file(), "the host runs from the versioned copy");
    let reader = first.master.try_clone_reader().unwrap();
    let mut writer = first.master.take_writer().unwrap();
    let (tick_before, _reader) = read_ticks(reader, 3, 30);
    println!("first client: host pid {host_pid}, child {claude_pid}, tick {tick_before}");
    // B478 review: a session that ticks proves nothing, because portable-pty falls back to kernel32
    // silently. The host says which conpty.dll it loaded; `build.rs` puts the pair beside HOST, so
    // it must be the copy beside the versioned exe, not the one beside HOST or the system's.
    let sidecar = exe_used.parent().unwrap().join("conpty.dll");
    assert!(sidecar.is_file(), "the pair is copied beside the host");
    let wanted = format!("conpty: {}", sidecar.display()).to_lowercase();
    assert!(
        log().to_lowercase().lines().any(|l| l.ends_with(&wanted)),
        "the host must run on its own sidecar ({wanted}): {}",
        log()
    );
    // Keystrokes and a resize travel the same pipe while the reader sits in a read.
    writer.write_all(b"x").unwrap();
    first
        .master
        .resize(portable_pty::PtySize {
            rows: 40,
            cols: 150,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();

    // 2. The client goes away the way a closing launcher does: `kill` on the pair only detaches.
    let mut child = first.child;
    child.kill().unwrap();
    drop(child);
    drop(writer);
    drop(first.master);
    std::thread::sleep(Duration::from_secs(2));
    assert!(
        pid_alive(host_pid),
        "the host died with its client; log:\n{}",
        log()
    );
    assert!(pid_alive(claude_pid), "the child died with its client");
    assert!(
        host_client::is_hosted(&uuid),
        "the pipe listing shows the live host"
    );

    // 3. A NEW client re-attaches: same host, same child, and the ticks go on.
    let second = host_client::spawn_or_attach(&cfg, plan()).expect("re-attach");
    assert!(
        second.reattached,
        "the second call started something instead of re-attaching"
    );
    assert_eq!(
        second.hello.host_pid, host_pid,
        "FALSE ZERO: a different host pid"
    );
    assert_eq!(second.hello.claude_pid, Some(claude_pid), "a different child");
    assert_eq!(
        (second.hello.cols, second.hello.rows),
        (150, 40),
        "the resize reached the host"
    );
    let reader = second.master.try_clone_reader().unwrap();
    let (tick_after, _reader) = read_ticks(reader, tick_before + 5, 30);
    println!("re-attached: same host pid {host_pid}, tick {tick_after} (before the drop {tick_before})");
    assert!(tick_after >= tick_before + 5);

    // 4. Closing the TAB ends it: KILL through a separate connection, as `close_session` does.
    assert!(host_client::kill_if_hosted(&home, &uuid), "KILL not sent");
    assert!(wait_dead(claude_pid, 10), "KILL left the child running");
    assert!(wait_dead(host_pid, 10), "the host outlived KILL; log:\n{}", log());
    assert!(!host_client::is_hosted(&uuid), "the pipe is gone with its host");
    cleanup.host_pid = None;
    println!("KILL: child {claude_pid} and host {host_pid} gone");
}

/// T1872 (owner s851 09:15): after a launcher restart three hosts ran on as orphans nobody could
/// see or end. The relaunched launcher has no pair for them - it must find them by listing, say what
/// they are, and END one so that nothing of that session is left.
#[test]
fn a_session_kept_by_its_host_after_the_launcher_is_gone_is_listed_and_can_be_ended() {
    let uuid = uuid::Uuid::new_v4().to_string();
    let home = std::env::temp_dir().join(format!("lc-host-client-d-{}", &uuid[..8]));
    std::fs::create_dir_all(&home).unwrap();
    let mut cleanup = Cleanup {
        home: home.clone(),
        host_pid: None,
    };
    let cfg = HostConfig {
        home: home.clone(),
        source_exe: PathBuf::from(HOST),
        breakaway: false,
    };
    let plan = HostPlan {
        session_uuid: uuid.clone(),
        program: "powershell.exe".into(),
        args: vec!["-NoProfile".into(), "-Command".into(), TICKER.into()],
        env: std::env::vars().collect(),
        cwd: home.to_string_lossy().into_owned(),
        cols: 200,
        rows: 50,
        token: String::new(),
        // The default log path: `<home>/logs/<uuid>.log` is how the listing knows the host is ours.
        log_path: String::new(),
        exit_grace_secs: Some(2),
    };
    let first = host_client::spawn_or_attach(&cfg, plan).expect("spawn");
    let host_pid = first.hello.host_pid;
    let claude_pid = first.hello.claude_pid.expect("child pid");
    cleanup.host_pid = Some(host_pid);
    // The launcher goes away (Update, crash): the pair only detaches.
    let mut child = first.child;
    child.kill().unwrap();
    drop(child);
    drop(first.master);
    std::thread::sleep(Duration::from_secs(1));
    assert!(pid_alive(claude_pid), "the session died with its launcher");

    // A relaunched launcher: no pair, only the listing. Only THIS test's host is described (the
    // owner's own hosts may be live on this machine; they are never dialled - not started here).
    assert!(
        host_client::hosted_uuids().contains(&uuid),
        "the pipe listing misses the host"
    );
    let listed = host_client::describe_hosted(&home, &uuid).expect("the host describes itself");
    println!("listed: {listed:?}");
    assert_eq!(listed.session_uuid, uuid);
    assert_eq!(listed.host_pid, host_pid);
    assert_eq!(listed.claude_pid, Some(claude_pid));
    assert_eq!(
        listed.cwd.as_deref(),
        Some(home.to_string_lossy().as_ref()),
        "which project it is"
    );
    assert!(
        listed.memory_bytes.unwrap_or(0) > 1_000_000,
        "a live session holds memory: {listed:?}"
    );
    assert!(!listed.exited);
    assert!(host_client::started_here(&home, &uuid));
    assert!(
        pid_alive(claude_pid),
        "describing the session must not end it (a look, never an attach or a kill)"
    );

    // End: no process of that session is left.
    assert!(
        host_client::end_hosted(&home, &uuid),
        "End did not report the host gone"
    );
    assert!(wait_dead(claude_pid, 10), "the session's claude outlived End");
    assert!(wait_dead(host_pid, 10), "the host outlived End");
    assert!(!host_client::hosted_uuids().contains(&uuid));
    assert!(host_client::describe_hosted(&home, &uuid).is_none());
    cleanup.host_pid = None;
}

#[test]
fn a_host_of_another_launcher_identity_is_refused_never_replaced() {
    let uuid = uuid::Uuid::new_v4().to_string();
    let home = std::env::temp_dir().join(format!("lc-host-client-b-{}", &uuid[..8]));
    let other_home = home.join("other-identity");
    std::fs::create_dir_all(&other_home).unwrap();
    let mut cleanup = Cleanup {
        home: home.clone(),
        host_pid: None,
    };
    let plan = HostPlan {
        session_uuid: uuid.clone(),
        program: "powershell.exe".into(),
        args: vec!["-NoProfile".into(), "-Command".into(), TICKER.into()],
        env: std::env::vars().collect(),
        cwd: home.to_string_lossy().into_owned(),
        cols: 200,
        rows: 50,
        token: String::new(),
        log_path: home.join("host.log").to_string_lossy().into_owned(),
        exit_grace_secs: Some(2),
    };
    let mine = HostConfig {
        home: home.clone(),
        source_exe: PathBuf::from(HOST),
        // MEASURED (first run): `cargo test` runs its tests inside cargo's own job, which does not
        // allow breakaway, so a breakaway spawn fails there with os error 5 (the fallback test
        // below pins that). These hosts stay in cargo's job, which also ends them with the run.
        breakaway: false,
    };
    let a = host_client::spawn_or_attach(&mine, plan.clone()).expect("spawn");
    cleanup.host_pid = Some(a.hello.host_pid);
    let theirs = HostConfig {
        home: other_home.clone(),
        source_exe: PathBuf::from(HOST),
        // MEASURED (first run): `cargo test` runs its tests inside cargo's own job, which does not
        // allow breakaway, so a breakaway spawn fails there with os error 5 (the fallback test
        // below pins that). These hosts stay in cargo's job, which also ends them with the run.
        breakaway: false,
    };
    match host_client::spawn_or_attach(&theirs, plan) {
        Err(host_client::HostError::Refused(why)) => println!("refused: {why}"),
        Err(e) => panic!("expected a refusal, got {e}"),
        Ok(_) => panic!("another identity attached to this launcher's session"),
    }
    assert!(
        !host_client::kill_if_hosted(&other_home, &uuid),
        "a foreign KILL was accepted"
    );
    assert!(pid_alive(a.hello.host_pid), "the refusal hurt the running host");
    assert!(host_client::kill_if_hosted(&home, &uuid));
    assert!(wait_dead(a.hello.host_pid, 10));
    cleanup.host_pid = None;
}

#[test]
fn a_breakaway_spawn_in_a_job_that_forbids_it_falls_back_and_starts_nothing() {
    let uuid = uuid::Uuid::new_v4().to_string();
    let home = std::env::temp_dir().join(format!("lc-host-client-c-{}", &uuid[..8]));
    std::fs::create_dir_all(&home).unwrap();
    let mut cleanup = Cleanup {
        home: home.clone(),
        host_pid: None,
    };
    let cfg = HostConfig {
        home: home.clone(),
        source_exe: PathBuf::from(HOST),
        breakaway: true,
    };
    let plan = HostPlan {
        session_uuid: uuid.clone(),
        program: "powershell.exe".into(),
        args: vec!["-NoProfile".into(), "-Command".into(), TICKER.into()],
        env: std::env::vars().collect(),
        cwd: home.to_string_lossy().into_owned(),
        cols: 200,
        rows: 50,
        token: String::new(),
        log_path: home.join("host.log").to_string_lossy().into_owned(),
        exit_grace_secs: Some(2),
    };
    let allowed = host_client::own_job_allows_breakaway();
    println!("this test process: own_job_allows_breakaway = {allowed}");
    match host_client::spawn_or_attach(&cfg, plan) {
        Err(host_client::HostError::Fallback(why)) => {
            println!("fallback: {why}");
            assert!(
                !allowed,
                "the job allows breakaway, yet the spawn fell back: {why}"
            );
            assert!(why.contains("break away"), "{why}");
            assert!(!host_client::is_hosted(&uuid), "a fallback left a host behind");
            assert_eq!(
                std::fs::read_dir(home.join("plans"))
                    .map(|d| d.count())
                    .unwrap_or(0),
                0,
                "a fallback left its plan file (it carries the environment)"
            );
        }
        Ok(a) => {
            cleanup.host_pid = Some(a.hello.host_pid);
            assert!(
                allowed,
                "the job query said no breakaway, yet the spawn succeeded"
            );
            assert!(host_client::kill_if_hosted(&home, &uuid));
            assert!(wait_dead(a.hello.host_pid, 10));
            cleanup.host_pid = None;
        }
        Err(e) => panic!("{e}"),
    }
}
