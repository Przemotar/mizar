//! T1819 H2 (s849) — the gate of the Windows session host (`src/bin/claude-session-host.rs`),
//! driven exactly as the launcher will drive it: a plan file, the named pipe, the v1 frames.
//!
//! The card's instrument: spawn a host with a ticking child → attach → drop the client → wait →
//! re-attach → the replay holds a newer tick than the one seen before the drop, and live output
//! continues; kill the host → the child is gone. FALSE ZERO guard: ticks must have been SEEN
//! before the drop, so a child that never started cannot pass.
//!
//! The ticking child is PowerShell (always present on Windows), not `claude`: no model turn, no
//! hooks, no session registry.
#![cfg(windows)]

use claude_launcher_lib::host_protocol::*;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const HOST: &str = env!("CARGO_BIN_EXE_claude-session-host");
const TICKER: &str =
    "$i=0; while($true){ $i++; Write-Output ('tick {0:D6}' -f $i); Start-Sleep -Milliseconds 200 }";

/// Every host this test binary started — the watchdog stops exactly these, nothing else.
static STARTED: Mutex<Vec<u32>> = Mutex::new(Vec::new());

/// ONE watchdog for the whole binary (a per-test one outlives its test and fires in the next).
fn watchdog(secs: u64) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| spawn_watchdog(secs * 3));
}

fn spawn_watchdog(secs: u64) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(secs));
        for pid in STARTED.lock().unwrap().iter() {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .output();
        }
        eprintln!("session_host watchdog: {secs} s elapsed, test hung — hosts stopped");
        std::process::exit(101);
    });
}

/// A fresh session id per host (the lib's `uuid` dependency, v4).
fn new_uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}

struct Host {
    child: Child,
    uuid: String,
    token: String,
    dir: PathBuf,
}

/// A test that fails half-way still stops its host (TerminateProcess closes the ConPTY and its
/// child with it — the property the first test measures) and removes its temp dir.
impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        std::thread::sleep(Duration::from_millis(300));
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn spawn_host(tag: &str, program: &str, args: &[&str], grace: u64) -> Host {
    let uuid = new_uuid();
    let dir = std::env::temp_dir().join(format!("lc-host-test-{tag}-{}", &uuid[..8]));
    std::fs::create_dir_all(&dir).unwrap();
    let token = format!("tok-{}", &uuid[24..]);
    let plan = HostPlan {
        session_uuid: uuid.clone(),
        program: program.into(),
        args: args.iter().map(|s| s.to_string()).collect(),
        env: std::env::vars().collect(),
        cwd: dir.to_string_lossy().into_owned(),
        cols: 120,
        rows: 30,
        token: token.clone(),
        log_path: dir.join("host.log").to_string_lossy().into_owned(),
        exit_grace_secs: Some(grace),
    };
    let plan_path = dir.join("plan.json");
    std::fs::write(&plan_path, serde_json::to_vec(&plan).unwrap()).unwrap();
    let child = Command::new(HOST)
        .arg(&plan_path)
        .spawn()
        .expect("start the host binary");
    STARTED.lock().unwrap().push(child.id());
    Host {
        child,
        uuid,
        token,
        dir,
    }
}

fn open_pipe(uuid: &str) -> File {
    let name = pipe_name(uuid).unwrap();
    let t0 = Instant::now();
    loop {
        match OpenOptions::new().read(true).write(true).open(&name) {
            Ok(f) => return f,
            // 2 = not created yet, 231 = all instances busy (the host re-arms after each connect)
            Err(e)
                if matches!(e.raw_os_error(), Some(2) | Some(231))
                    && t0.elapsed() < Duration::from_secs(15) =>
            {
                std::thread::sleep(Duration::from_millis(50))
            }
            Err(e) => panic!("open {name}: {e}"),
        }
    }
}

fn send(f: &mut File, bytes: Vec<u8>) {
    f.write_all(&bytes).unwrap();
}

fn hello(f: &mut File, token: &str) -> Frame {
    send(
        f,
        encode_json(
            FrameType::Hello,
            &Hello {
                proto_major: PROTO_MAJOR,
                proto_minor: PROTO_MINOR,
                launcher_version: "test".into(),
                token: token.into(),
            },
        ),
    );
    read_frame(f).unwrap().expect("a reply to HELLO")
}

fn max_tick(bytes: &[u8]) -> u32 {
    let s = String::from_utf8_lossy(bytes);
    s.match_indices("tick ")
        .filter_map(|(i, _)| s.get(i + 5..i + 11)?.parse().ok())
        .max()
        .unwrap_or(0)
}

/// Read Output frames until `pred(max tick seen)` or the deadline; returns (max tick, frames read).
fn read_until(f: &mut File, secs: u64, mut pred: impl FnMut(u32) -> bool) -> (u32, usize) {
    let t0 = Instant::now();
    let mut best = 0;
    let mut n = 0;
    let mut last_seq = 0;
    while t0.elapsed() < Duration::from_secs(secs) {
        let fr = read_frame(f).unwrap().expect("host closed the stream while live");
        if fr.kind != FrameType::Output {
            continue;
        }
        let (seq, bytes) = decode_seq(&fr.payload).unwrap();
        assert!(seq > last_seq, "output seqs increase: {seq} after {last_seq}");
        last_seq = seq;
        n += 1;
        best = best.max(max_tick(bytes));
        if pred(best) {
            break;
        }
    }
    (best, n)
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

fn log_of(dir: &Path) -> String {
    std::fs::read_to_string(dir.join("host.log")).unwrap_or_default()
}

#[test]
fn a_session_survives_its_viewer_dropping_and_re_attaching_and_dies_with_its_host() {
    watchdog(120);
    let mut host = spawn_host(
        "survive",
        "powershell.exe",
        &["-NoProfile", "-Command", TICKER],
        60,
    );

    // 1. attach, see ticks (FALSE ZERO guard: the child really runs).
    let mut c = open_pipe(&host.uuid);
    let ok = hello(&mut c, &host.token);
    assert_eq!(ok.kind, FrameType::HelloOk, "log:\n{}", log_of(&host.dir));
    let ok: HelloOk = decode_json(&ok).unwrap();
    accept_hello_ok(&ok).unwrap();
    assert_eq!(ok.session_uuid, host.uuid);
    let claude_pid = ok.claude_pid.expect("the host reports its child's pid");
    send(
        &mut c,
        encode_json(FrameType::Attach, &Attach { since_seq: None }),
    );
    let replay = read_frame(&mut c).unwrap().unwrap();
    assert_eq!(replay.kind, FrameType::Replay);
    let (tick_before, frames) = read_until(&mut c, 20, |t| t >= 3);
    println!("before the drop: tick {tick_before} after {frames} live frames");
    assert!(
        tick_before >= 3,
        "the ticker never started (tick {tick_before}); log:\n{}",
        log_of(&host.dir)
    );

    // Design note DON'T-KNOW: can the launcher LIST hosts by reading `\\.\pipe\`? (H4's `list`.)
    let listed: Vec<String> = std::fs::read_dir(r"\\.\pipe\")
        .map(|rd| {
            rd.flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    let ours = listed
        .iter()
        .filter_map(|n| session_from_pipe_entry(n))
        .any(|u| u == host.uuid);
    println!("pipe listing: {} entries, this host listed: {ours}", listed.len());
    assert!(ours, "read_dir(\\\\.\\pipe\\) did not list this host's pipe");

    // 2. drop the viewer; the host keeps reading while nobody is attached.
    drop(c);
    std::thread::sleep(Duration::from_secs(3));
    assert!(pid_alive(claude_pid), "the child died with its viewer");

    // 3. re-attach: the replay holds NEWER ticks than the drop, and live output continues.
    let mut c = open_pipe(&host.uuid);
    assert_eq!(hello(&mut c, &host.token).kind, FrameType::HelloOk);
    send(
        &mut c,
        encode_json(FrameType::Attach, &Attach { since_seq: None }),
    );
    let replay = read_frame(&mut c).unwrap().unwrap();
    assert_eq!(replay.kind, FrameType::Replay);
    let (replay_seq, replay_bytes) = decode_seq(&replay.payload).unwrap();
    let tick_replay = max_tick(replay_bytes);
    println!(
        "re-attach: replay seq {replay_seq}, {} bytes, max tick {tick_replay}",
        replay_bytes.len()
    );
    assert!(
        tick_replay > tick_before + 5,
        "3 s detached at 5 ticks/s: replay tick {tick_replay} vs {tick_before}"
    );
    let (tick_live, _) = read_until(&mut c, 10, |t| t > tick_replay);
    println!("live after re-attach: tick {tick_live}");
    assert!(
        tick_live > tick_replay,
        "live output did not continue after the replay"
    );

    // 4. kill the host (not the child): the ConPTY closes with it and the child is gone.
    host.child.kill().unwrap();
    let _ = host.child.wait();
    assert!(
        wait_dead(claude_pid, 5),
        "the child outlived its host (pid {claude_pid})"
    );
    println!("host killed -> child {claude_pid} gone");
}

#[test]
fn a_wrong_token_is_refused_and_the_session_is_untouched() {
    watchdog(120);
    let mut host = spawn_host("token", "powershell.exe", &["-NoProfile", "-Command", TICKER], 60);
    let mut c = open_pipe(&host.uuid);
    let fr = hello(&mut c, "not-the-token");
    assert_eq!(fr.kind, FrameType::Error);
    let r: Refusal = decode_json(&fr).unwrap();
    assert_eq!(r.reason, "wrong token");
    let mut c2 = open_pipe(&host.uuid);
    assert_eq!(
        hello(&mut c2, &host.token).kind,
        FrameType::HelloOk,
        "the refusal did not break the host"
    );
    host.child.kill().unwrap();
    let _ = host.child.wait();
}

#[test]
fn kill_ends_the_child_and_then_the_host() {
    watchdog(120);
    let mut host = spawn_host("kill", "powershell.exe", &["-NoProfile", "-Command", TICKER], 60);
    let mut c = open_pipe(&host.uuid);
    let ok: HelloOk = decode_json(&hello(&mut c, &host.token)).unwrap();
    let claude_pid = ok.claude_pid.unwrap();
    send(
        &mut c,
        encode_json(
            FrameType::Kill,
            &Kill {
                reason: "close tab".into(),
            },
        ),
    );
    assert!(wait_dead(claude_pid, 10), "KILL left the child running");
    let t0 = Instant::now();
    let status = loop {
        if let Some(s) = host.child.try_wait().unwrap() {
            break Some(s);
        }
        if t0.elapsed() > Duration::from_secs(10) {
            break None;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    assert!(
        status.is_some(),
        "the host did not exit after KILL; log:\n{}",
        log_of(&host.dir)
    );
}

/// T1819 L2 — MEASURED in H5 (s849): closing a tab ended claude, but its background Bash loop
/// (`bash.exe`, parent = claude) kept writing after the host had exited. The child here starts a
/// long-lived grandchild (as claude starts a background shell), prints its pid, then ticks; after
/// KILL the grandchild must be gone too, and the log must not call a working kill a failure.
#[test]
fn kill_ends_the_childs_background_children_too() {
    watchdog(120);
    const SPAWNS_A_GRANDCHILD: &str =
        "$p = Start-Process -PassThru -WindowStyle Hidden ping -ArgumentList '-n','300','127.0.0.1'; \
         Write-Output ('grandchild {0:D6}' -f $p.Id); \
         $i=0; while($true){ $i++; Write-Output ('tick {0:D6}' -f $i); Start-Sleep -Milliseconds 200 }";
    let mut host = spawn_host(
        "tree",
        "powershell.exe",
        &["-NoProfile", "-Command", SPAWNS_A_GRANDCHILD],
        60,
    );
    let mut c = open_pipe(&host.uuid);
    let ok: HelloOk = decode_json(&hello(&mut c, &host.token)).unwrap();
    let claude_pid = ok.claude_pid.unwrap();
    send(
        &mut c,
        encode_json(FrameType::Attach, &Attach { since_seq: None }),
    );
    // Read until the child has named its grandchild (and ticked, so it is past the spawn).
    let t0 = Instant::now();
    let mut seen = String::new();
    let grandchild: u32 = loop {
        assert!(
            t0.elapsed() < Duration::from_secs(20),
            "no grandchild line; output: {seen}"
        );
        let fr = read_frame(&mut c)
            .unwrap()
            .expect("host closed the stream while live");
        if fr.kind != FrameType::Output {
            continue;
        }
        let (_, bytes) = decode_seq(&fr.payload).unwrap();
        seen.push_str(&String::from_utf8_lossy(bytes));
        if let Some(i) = seen.find("grandchild ") {
            if let Some(pid) = seen.get(i + 11..i + 17).and_then(|s| s.parse().ok()) {
                if seen.contains("tick ") {
                    break pid;
                }
            }
        }
    };
    assert!(
        pid_alive(grandchild),
        "FALSE ZERO: the grandchild {grandchild} never ran"
    );
    send(
        &mut c,
        encode_json(
            FrameType::Kill,
            &Kill {
                reason: "close tab".into(),
            },
        ),
    );
    assert!(wait_dead(claude_pid, 10), "KILL left the child running");
    assert!(
        wait_dead(grandchild, 10),
        "KILL left the child's background process {grandchild} running; log:\n{}",
        log_of(&host.dir)
    );
    let _ = host.child.wait();
    let log = log_of(&host.dir);
    assert!(log.contains("child is in the session job"), "log:\n{log}");
    assert!(
        !log.contains("kill failed"),
        "a working kill was logged as a failure:\n{log}"
    );
}

#[test]
fn an_exited_child_is_reported_and_the_host_leaves_after_its_grace() {
    watchdog(120);
    let mut host = spawn_host("exit", "cmd.exe", &["/c", "echo bye-from-child & exit 3"], 3);
    let mut c = open_pipe(&host.uuid);
    let ok: HelloOk = decode_json(&hello(&mut c, &host.token)).unwrap();
    send(
        &mut c,
        encode_json(FrameType::Attach, &Attach { since_seq: None }),
    );
    let mut exited = ok.exited.clone();
    let t0 = Instant::now();
    while exited.is_none() && t0.elapsed() < Duration::from_secs(10) {
        match read_frame(&mut c).unwrap() {
            Some(f) if f.kind == FrameType::Exited => exited = Some(decode_json(&f).unwrap()),
            Some(_) => {}
            None => break,
        }
    }
    assert_eq!(exited, Some(Exited { code: 3 }), "log:\n{}", log_of(&host.dir));
    let t0 = Instant::now();
    let status = loop {
        if let Some(s) = host.child.try_wait().unwrap() {
            break Some(s);
        }
        if t0.elapsed() > Duration::from_secs(12) {
            break None;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let took = t0.elapsed();
    assert!(
        status.is_some(),
        "the host outlived its grace; log:\n{}",
        log_of(&host.dir)
    );
    println!("host left {:.1} s after EXITED (grace 3 s)", took.as_secs_f32());
}

#[test]
fn a_second_host_for_the_same_session_refuses_to_start() {
    watchdog(120);
    let mut first = spawn_host("dup", "powershell.exe", &["-NoProfile", "-Command", TICKER], 60);
    let mut c = open_pipe(&first.uuid);
    assert_eq!(hello(&mut c, &first.token).kind, FrameType::HelloOk);
    // Same uuid, second plan: FILE_FLAG_FIRST_PIPE_INSTANCE must make it give up.
    let plan = HostPlan {
        session_uuid: first.uuid.clone(),
        program: "powershell.exe".into(),
        args: vec!["-NoProfile".into(), "-Command".into(), TICKER.into()],
        env: std::env::vars().collect(),
        cwd: first.dir.to_string_lossy().into_owned(),
        cols: 80,
        rows: 24,
        token: "other".into(),
        log_path: first.dir.join("host2.log").to_string_lossy().into_owned(),
        exit_grace_secs: Some(1),
    };
    let p = first.dir.join("plan2.json");
    std::fs::write(&p, serde_json::to_vec(&plan).unwrap()).unwrap();
    let mut second = Command::new(HOST).arg(&p).spawn().unwrap();
    STARTED.lock().unwrap().push(second.id());
    let t0 = Instant::now();
    let status = loop {
        if let Some(s) = second.try_wait().unwrap() {
            break Some(s);
        }
        if t0.elapsed() > Duration::from_secs(10) {
            break None;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let _ = second.kill();
    assert!(
        status.is_some_and(|s| !s.success()),
        "a second host for one session kept running: {status:?}"
    );
    assert!(std::fs::read_to_string(first.dir.join("host2.log"))
        .unwrap_or_default()
        .contains("already"));
    first.child.kill().unwrap();
    let _ = first.child.wait();
}

/// B571 part 2: the terminal owns the size. A child that resizes its own console (measured:
/// `claude attach` asked for 50x199 under a 200x50 viewer while the repaint nudge's two resizes
/// were on their way; the console stayed 199 wide and every row wrapped one cell early) is put
/// back on the viewer's grid. The child asks for one column less (`CSI 8 ; rows ; cols t`) and
/// then reports the width it sees.
#[test]
fn a_child_that_resizes_its_own_console_is_put_back_on_the_viewers_grid() {
    watchdog(120);
    const SHRINK_THEN_REPORT: &str = "[Console]::Write([char]27+'[8;30;119t'); while($true){ Write-Output ('tick {0:D6}' -f [Console]::WindowWidth); Start-Sleep -Milliseconds 200 }";
    let host = spawn_host(
        "ownsize",
        "powershell.exe",
        &["-NoProfile", "-Command", SHRINK_THEN_REPORT],
        60,
    );
    let mut c = open_pipe(&host.uuid);
    let ok = hello(&mut c, &host.token);
    assert_eq!(ok.kind, FrameType::HelloOk, "log:\n{}", log_of(&host.dir));
    send(
        &mut c,
        encode_json(FrameType::Attach, &Attach { since_seq: None }),
    );
    // the plan's grid is 120x30: the width the child reports must come back to 120
    let (width, _) = read_until(&mut c, 20, |w| w == 120);
    assert_eq!(
        width,
        120,
        "the child's console stayed at its own width; log:\n{}",
        log_of(&host.dir)
    );
    // FALSE ZERO guard: the child's request did take, and the host is what undid it
    let log = log_of(&host.dir);
    assert!(
        log.contains("put back on the viewer's 120x30"),
        "the host never corrected the console; log:\n{log}"
    );
}
