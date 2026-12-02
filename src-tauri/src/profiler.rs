//! B691.2 (his request 28.11, D0042; SPEC docs/redesign/b691-profiler/SPEC.md § Data and cost): the
//! profiler window's one read - the tree of everything Mizar runs, with CPU and memory, and the last
//! [`RING_MINUTES`] minutes of the flight recorder.
//!
//! The tree is the HUD's roster (perf.rs: Mizar, its WebView2 / WebKit processes) plus what the HUD
//! does not see:
//! - the session hosts of this Mizar (Windows: `claude-session-host.exe` started from this identity's
//!   session-host folder - a detached process, so ancestry alone cannot find it) and every pane
//!   process under Mizar or a host: a `claude attach <job>` client, a `claude` it runs directly;
//! - a pane's Claude Code BACKGROUND session: the daemon's child, not Mizar's. It is found in Claude
//!   Code's registry (`~/.claude/sessions/<pid>.json`, occupancy::read_cc_registry) by the job an
//!   attach client names or by a pane's session id. By the job first: after a `/clear` the registry
//!   row carries the new session id while the process and its job stay (MEASURED 28.11 on 2.1.332);
//! - the background session's pty host (`claude --bg-pty-host <pipe>-pty-<job>`) and the daemon
//!   (`claude daemon run`).
//!
//! macOS: a tmux-hosted pane's attach client is the tmux server's child, so it shows only when it
//! descends from Mizar; its background session is still found through the registry.

use crate::occupancy::CcProcess;
use crate::perf::{ProcIdentity, WinProc};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// The window of the flight recorder the profiler reads.
pub(crate) const RING_MINUTES: i64 = 10;
/// The most of the recorder read per snapshot (10 minutes is ~40 KB on his day, 28.11).
const RING_MAX_BYTES: u64 = 1024 * 1024;
/// The recorder kinds the profiler shows (stalls, IPC, frames, the 30 s samples with the spawns).
pub(crate) const RING_KINDS: &[&str] = &[
    "app-start",
    "ipc-slow",
    "main-slow",
    "main-blocked",
    "main-recovered",
    "long-frame",
    "long-task",
    "proc",
    "web",
    "page-mem",
];

#[derive(Debug, Clone, Serialize, PartialEq)]
pub(crate) struct ProfProc {
    pub pid: u32,
    pub ppid: u32,
    /// "launcher" | "webview" | "webkit" | "session-host" | "attach" | "claude" | "background" |
    /// "pty-host" | "daemon"
    pub role: String,
    pub label: String,
    /// Claude Code's short job id (attach client, background session, its pty host).
    pub job: Option<String>,
    pub session_id: Option<String>,
    /// The session's name in Claude Code's registry.
    pub name: Option<String>,
    /// Part of one of the panes (its attach client, its session, its pty host).
    pub pane: bool,
    pub cpu_ms: u64,
    pub rss_kb: u64,
    /// Private bytes (Windows); None where the platform does not say.
    pub private_kb: Option<u64>,
    pub elapsed_s: u64,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ProfilerSnapshot {
    pub supported: bool,
    pub note: Option<String>,
    pub sampled_at_ms: u64,
    pub cost_ms: f64,
    pub launcher_pid: u32,
    /// The flight recorder is compiled in (dev, his build:exe copy); false: `ring` is empty for that.
    pub recorder: bool,
    pub ring_minutes: i64,
    pub processes: Vec<ProfProc>,
    pub ring: Vec<Value>,
    /// B691.4: the main window's visible native child windows (Windows; B686's 149 drag regions).
    pub native_windows: Option<u32>,
    /// B691.9: the page's memory samples, oldest first (the last PAGE_SAMPLES_KEEP).
    pub page_samples: Vec<PageSample>,
}

// ---------------------------------------------------------------------------------------------
// B691.9: the page's memory over hours, for the "memory rising" flag. The SPEC asked for the page
// "after GC"; his rule since (L0029, 28.11: the profiler must not slow Mizar; a forced collection
// only on his click) forbids forcing one on a clock. V8 collects on its own all the time, so the
// LOW POINT of the JS heap over a period is the page after its collections: a cheap
// Runtime.getHeapUsage read (no pause) every PAGE_READ_EVERY while the profiler is open, every
// PAGE_READ_CLOSED_EVERY_N of them otherwise - and closed only in a build with the flight recorder
// (dev, his copy): a public build reads nothing while the profiler is closed. Each period's low
// point (15 minutes open, an hour closed) is one sample: kept here and written to the recorder.
// ---------------------------------------------------------------------------------------------

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) const PROFILER_LABEL: &str = "detached_profiler_main";
#[cfg_attr(not(windows), allow(dead_code))]
const PAGE_READ_EVERY: std::time::Duration = std::time::Duration::from_secs(60);
#[cfg_attr(not(windows), allow(dead_code))]
const PAGE_READ_CLOSED_EVERY_N: u64 = 5;
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
pub(crate) const PAGE_PERIOD_OPEN_MS: u64 = 15 * 60_000;
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
pub(crate) const PAGE_PERIOD_CLOSED_MS: u64 = 60 * 60_000;
const PAGE_SAMPLES_KEEP: usize = 48;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub(crate) struct PageSample {
    pub at_ms: u64,
    /// The JS heap's lowest use in the period (the page after its own collections).
    pub js_min_kb: u64,
    pub nodes: Option<u64>,
    pub reads: u32,
    /// The period's length (15 minutes with the profiler open, an hour otherwise).
    pub period_ms: u64,
}

/// One period's reads; `read` returns the period's sample once it is over. Pure.
#[derive(Debug, Default)]
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
pub(crate) struct PagePeriod {
    start_ms: u64,
    min_kb: Option<u64>,
    nodes: Option<u64>,
    reads: u32,
}

impl PagePeriod {
    #[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
    pub(crate) fn read(
        &mut self,
        now_ms: u64,
        js_used_kb: u64,
        nodes: Option<u64>,
        open: bool,
    ) -> Option<PageSample> {
        if self.reads == 0 {
            self.start_ms = now_ms;
        }
        self.reads += 1;
        self.min_kb = Some(self.min_kb.map_or(js_used_kb, |m| m.min(js_used_kb)));
        if nodes.is_some() {
            self.nodes = nodes;
        }
        let period_ms = if open {
            PAGE_PERIOD_OPEN_MS
        } else {
            PAGE_PERIOD_CLOSED_MS
        };
        if now_ms.saturating_sub(self.start_ms) < period_ms {
            return None;
        }
        let sample = PageSample {
            at_ms: now_ms,
            js_min_kb: self.min_kb.unwrap_or(js_used_kb),
            nodes: self.nodes,
            reads: self.reads,
            period_ms,
        };
        *self = PagePeriod::default();
        Some(sample)
    }
}

static PAGE_SAMPLES: std::sync::Mutex<Vec<PageSample>> = std::sync::Mutex::new(Vec::new());

#[cfg_attr(not(windows), allow(dead_code))]
fn keep_sample(s: PageSample) {
    crate::flight_recorder::note(
        "page-mem",
        serde_json::json!({ "js_min_kb": s.js_min_kb, "nodes": s.nodes, "reads": s.reads, "period_s": s.period_ms / 1000 }),
    );
    if let Ok(mut v) = PAGE_SAMPLES.lock() {
        v.push(s);
        let over = v.len().saturating_sub(PAGE_SAMPLES_KEEP);
        v.drain(..over);
    }
}

fn page_samples() -> Vec<PageSample> {
    PAGE_SAMPLES.lock().map(|v| v.clone()).unwrap_or_default()
}

/// Start the page sampler (Windows: the reads go through WebView2's DevTools channel).
#[cfg(windows)]
pub(crate) fn start_page_sampler(app: tauri::AppHandle) {
    use tauri::Manager;
    let spawned = std::thread::Builder::new()
        .name("profiler-page-sampler".into())
        .spawn(move || {
            let mut period = PagePeriod::default();
            let mut tick: u64 = 0;
            loop {
                std::thread::sleep(PAGE_READ_EVERY);
                tick += 1;
                let open = app.get_webview_window(PROFILER_LABEL).is_some();
                let read_now =
                    open || (crate::flight_recorder::enabled() && tick % PAGE_READ_CLOSED_EVERY_N == 0);
                if !read_now {
                    continue;
                }
                let Some(main) = app.get_webview_window("main") else {
                    continue;
                };
                let read = tauri::async_runtime::block_on(async {
                    let heap = devtools_call(&main, "Runtime.getHeapUsage").await?;
                    let dom = devtools_call(&main, "Memory.getDOMCounters").await.ok();
                    Ok::<_, String>((heap, dom))
                });
                match read {
                    Ok((heap, dom)) => {
                        let used = heap["usedSize"].as_f64().map(|b| (b / 1024.0) as u64);
                        let nodes = dom.as_ref().and_then(|d| d["nodes"].as_u64());
                        if let Some(kb) = used {
                            if let Some(s) = period.read(crate::perf::now_ms(), kb, nodes, open) {
                                keep_sample(s);
                            }
                        }
                    }
                    Err(e) => log::debug!("profiler page sampler: {e}"),
                }
            }
        });
    if let Err(e) = spawned {
        log::warn!("profiler page sampler did not start: {e}");
    }
}
#[cfg(not(windows))]
pub(crate) fn start_page_sampler(_app: tauri::AppHandle) {}

/// The visible native windows under `win` (all depths). Windows only; elsewhere None.
#[cfg(windows)]
fn native_child_windows(win: &tauri::WebviewWindow) -> Option<u32> {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumChildWindows, IsWindowVisible};
    unsafe extern "system" fn count(hwnd: HWND, lparam: LPARAM) -> BOOL {
        // SAFETY: lparam is the address of the u32 below, alive for the whole enumeration.
        if unsafe { IsWindowVisible(hwnd) } != 0 {
            unsafe { *(lparam as *mut u32) += 1 };
        }
        1
    }
    let hwnd = win.hwnd().ok()?.0 as HWND;
    let mut n: u32 = 0;
    // SAFETY: a live window handle; the callback only reads it and bumps the counter.
    unsafe { EnumChildWindows(hwnd, Some(count), &mut n as *mut u32 as LPARAM) };
    Some(n)
}
#[cfg(not(windows))]
fn native_child_windows(_win: &tauri::WebviewWindow) -> Option<u32> {
    None
}

/// argv0 of a command line (quoted or not), lower case with forward slashes.
fn argv0_norm(cmd: &str) -> String {
    let c = cmd.trim_start();
    let a = match c.strip_prefix('"') {
        Some(rest) => rest.split('"').next().unwrap_or(""),
        None => c.split_whitespace().next().unwrap_or(""),
    };
    a.replace('\\', "/").to_lowercase()
}

fn is_claude_exe(exe: &str) -> bool {
    let e = exe.to_ascii_lowercase();
    e == "claude" || e == "claude.exe"
}

/// The words of a command line after argv0 (argv0 may be quoted and hold spaces).
fn args_of(cmd: &str) -> Vec<&str> {
    let c = cmd.trim_start();
    let rest = match c.strip_prefix('"') {
        Some(r) => r.split_once('"').map(|(_, after)| after).unwrap_or(""),
        None => c
            .split_once(char::is_whitespace)
            .map(|(_, after)| after)
            .unwrap_or(""),
    };
    rest.split_whitespace().collect()
}

/// What a `claude` process is, from its arguments.
#[derive(Debug, PartialEq)]
enum ClaudeKind {
    Attach(String),
    Daemon,
    PtyHost(String),
    Session(String),
    Other,
}

fn claude_kind(cmd: &str) -> ClaudeKind {
    let args = args_of(cmd);
    match args.as_slice() {
        ["attach", job, ..] => return ClaudeKind::Attach((*job).to_string()),
        ["daemon", "run", ..] => return ClaudeKind::Daemon,
        _ => {}
    }
    if let Some(i) = args.iter().position(|a| *a == "--bg-pty-host") {
        // the pipe `\\.\pipe\cc-daemon-<hash>-pty-<job>`
        if let Some(job) = args.get(i + 1).and_then(|p| p.rsplit("-pty-").next()) {
            return ClaudeKind::PtyHost(job.trim_matches('"').to_string());
        }
    }
    match crate::perf::session_id_from_cmd(cmd) {
        Some(sid) => ClaudeKind::Session(sid),
        None => ClaudeKind::Other,
    }
}

fn node(pid: u32, ppid: u32, role: &str, label: String, elapsed_s: u64) -> ProfProc {
    ProfProc {
        pid,
        ppid,
        role: role.into(),
        label,
        job: None,
        session_id: None,
        name: None,
        pane: false,
        cpu_ms: 0,
        rss_kb: 0,
        private_kb: None,
        elapsed_s,
    }
}

/// The tree without its numbers. `roster` is the HUD's (its launcher / WebView2 / WebKit rows are
/// kept), `rows` the raw process rows, `host_home` this identity's session-host folder, `registry`
/// Claude Code's live sessions, `pane_sessions` the session ids the panes hold. Pure.
pub(crate) fn classify(
    roster: &[ProcIdentity],
    rows: &[WinProc],
    launcher_pid: u32,
    host_home: Option<&str>,
    registry: &[CcProcess],
    pane_sessions: &[String],
) -> Vec<ProfProc> {
    let mut out: Vec<ProfProc> = roster
        .iter()
        .filter(|r| r.role != "claude")
        .map(|r| node(r.pid, r.ppid, &r.role, r.label.clone(), r.elapsed_s))
        .collect();

    let parent: HashMap<u32, u32> = rows.iter().map(|r| (r.pid, r.ppid)).collect();
    let home = host_home.map(|h| h.replace('\\', "/").trim_end_matches('/').to_lowercase() + "/");
    let hosts: Vec<&WinProc> = rows
        .iter()
        .filter(|r| r.exe.eq_ignore_ascii_case(crate::host_client::HOST_EXE))
        .filter(|r| {
            let (Some(home), Some(cmd)) = (home.as_deref(), r.cmd.as_deref()) else {
                return false;
            };
            argv0_norm(cmd).starts_with(home)
        })
        .collect();
    for h in &hosts {
        out.push(node(
            h.pid,
            h.ppid,
            "session-host",
            "session host".into(),
            h.elapsed_s,
        ));
    }
    let ours = |pid: u32| {
        crate::perf::descends_from(&parent, pid, launcher_pid)
            || hosts
                .iter()
                .any(|h| crate::perf::descends_from(&parent, pid, h.pid))
    };

    let mut pane_jobs: HashSet<String> = pane_sessions
        .iter()
        .filter_map(|s| s.get(..8).map(str::to_string))
        .collect();
    let pane_ids: HashSet<&str> = pane_sessions.iter().map(String::as_str).collect();
    let mut direct: HashSet<u32> = HashSet::new();
    let mut pty_hosts: Vec<(&WinProc, String)> = Vec::new();
    for r in rows.iter().filter(|r| is_claude_exe(&r.exe)) {
        let Some(cmd) = r.cmd.as_deref() else { continue };
        match claude_kind(cmd) {
            ClaudeKind::Attach(job) if ours(r.pid) => {
                let mut n = node(
                    r.pid,
                    r.ppid,
                    "attach",
                    format!("claude attach {job}"),
                    r.elapsed_s,
                );
                n.pane = true;
                n.job = Some(job.clone());
                pane_jobs.insert(job);
                out.push(n);
            }
            ClaudeKind::Daemon => {
                out.push(node(
                    r.pid,
                    r.ppid,
                    "daemon",
                    "Claude Code daemon".into(),
                    r.elapsed_s,
                ));
            }
            ClaudeKind::PtyHost(job) => pty_hosts.push((r, job)),
            ClaudeKind::Session(sid) if ours(r.pid) => {
                let short = sid.get(..8).unwrap_or(&sid).to_string();
                let mut n = node(r.pid, r.ppid, "claude", format!("claude {short}"), r.elapsed_s);
                n.pane = true;
                n.session_id = Some(sid);
                direct.insert(r.pid);
                out.push(n);
            }
            _ => {}
        }
    }

    let by_pid: HashMap<u32, &WinProc> = rows.iter().map(|r| (r.pid, r)).collect();
    let mut matched_jobs: HashSet<String> = HashSet::new();
    for s in registry {
        let job = s.job_id.clone();
        let hit =
            job.as_ref().is_some_and(|j| pane_jobs.contains(j)) || pane_ids.contains(s.session_id.as_str());
        let pid = s.pid as u32;
        // a live process only (a crashed one leaves its file), and not a pane's own `claude`
        let Some(row) = by_pid.get(&pid).filter(|_| hit && !direct.contains(&pid)) else {
            continue;
        };
        let short = job
            .clone()
            .unwrap_or_else(|| s.session_id.get(..8).unwrap_or("").to_string());
        let mut n = node(
            pid,
            row.ppid,
            "background",
            format!("background {short}"),
            row.elapsed_s,
        );
        n.pane = true;
        n.job = job.clone();
        n.session_id = Some(s.session_id.clone());
        n.name = Some(s.name.clone());
        if let Some(j) = job {
            matched_jobs.insert(j);
        }
        out.push(n);
    }
    for (r, job) in pty_hosts.into_iter().filter(|(_, j)| matched_jobs.contains(j)) {
        let mut n = node(r.pid, r.ppid, "pty-host", format!("pty host {job}"), r.elapsed_s);
        n.pane = true;
        n.job = Some(job);
        out.push(n);
    }
    out
}

/// The recorder lines of the last `minutes` before `now` whose kind the profiler shows, oldest
/// first, parsed. Pure.
pub(crate) fn ring_window(lines: &[String], now: chrono::DateTime<chrono::Utc>, minutes: i64) -> Vec<Value> {
    let from = now - chrono::Duration::minutes(minutes);
    lines
        .iter()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|v| v["k"].as_str().is_some_and(|k| RING_KINDS.contains(&k)))
        .filter(|v| crate::flight_recorder::line_time(v).is_some_and(|t| t >= from && t <= now))
        .collect()
}

/// The profiler's snapshot: the tree with CPU and memory, and the recorder's last minutes.
/// `pane_sessions`: the session ids the panes hold (the attach clients name the rest).
#[tauri::command]
pub(crate) async fn profiler_snapshot(
    app: tauri::AppHandle,
    pane_sessions: Option<Vec<String>>,
) -> Result<ProfilerSnapshot, String> {
    use tauri::Manager;
    let launcher_pid = std::process::id();
    let log_dir = app.path().app_log_dir().ok();
    let host_home = crate::sessions::session_host_home(&app);
    let main_window = app.get_webview_window("main");
    tauri::async_runtime::spawn_blocking(move || {
        let started = std::time::Instant::now();
        let ring = log_dir
            .as_deref()
            .map(|d| crate::flight_recorder::recent_lines(d, RING_MAX_BYTES))
            .map(|lines| ring_window(&lines, chrono::Utc::now(), RING_MINUTES))
            .unwrap_or_default();
        let (supported, note, processes) = match crate::perf::profiler_scan(launcher_pid) {
            Ok((roster, rows)) => {
                let registry = crate::occupancy::read_cc_registry().unwrap_or_default();
                let home = host_home.as_deref().map(|p| p.to_string_lossy().into_owned());
                let tree = classify(
                    &roster,
                    &rows,
                    launcher_pid,
                    home.as_deref(),
                    &registry,
                    &pane_sessions.unwrap_or_default(),
                );
                let measured = tree
                    .into_iter()
                    .filter_map(|mut n| {
                        let (cpu_ms, rss_kb, private_kb) = crate::perf::proc_metrics(n.pid)?;
                        n.cpu_ms = cpu_ms;
                        n.rss_kb = rss_kb;
                        n.private_kb = private_kb;
                        Some(n)
                    })
                    .collect();
                (true, None, measured)
            }
            Err(e) => (false, Some(e), Vec::new()),
        };
        ProfilerSnapshot {
            supported,
            note,
            sampled_at_ms: crate::perf::now_ms(),
            cost_ms: started.elapsed().as_secs_f64() * 1000.0,
            launcher_pid,
            recorder: crate::flight_recorder::enabled(),
            ring_minutes: RING_MINUTES,
            processes,
            ring,
            native_windows: main_window.as_ref().and_then(native_child_windows),
            page_samples: page_samples(),
        }
    })
    .await
    .map_err(|e| format!("profiler_snapshot: {e}"))
}

/// B691.7: the main window's page memory by part, read through WebView2's own DevTools channel
/// (`ICoreWebView2::CallDevToolsProtocolMethod`: no port is opened). Windows; elsewhere `supported`
/// is false and `note` says why.
#[derive(Debug, Clone, Serialize, Default)]
pub(crate) struct PageMemory {
    pub supported: bool,
    pub note: Option<String>,
    /// A garbage collection ran first (his click).
    pub collected: bool,
    pub took_ms: f64,
    pub nodes: Option<u64>,
    pub documents: Option<u64>,
    pub listeners: Option<u64>,
    pub js_used_kb: Option<u64>,
    pub js_total_kb: Option<u64>,
    /// Blink's own (embedder) heap, where the engine reports it.
    pub embedder_kb: Option<u64>,
    /// Array buffers and other backing stores, where the engine reports it.
    pub backing_kb: Option<u64>,
}

/// Fill a PageMemory from `Memory.getDOMCounters` and `Runtime.getHeapUsage` answers. Pure.
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
pub(crate) fn page_memory_from(dom: &Value, heap: &Value) -> PageMemory {
    let kb = |v: &Value| v.as_f64().map(|b| (b / 1024.0).round() as u64);
    PageMemory {
        supported: true,
        nodes: dom["nodes"].as_u64(),
        documents: dom["documents"].as_u64(),
        listeners: dom["jsEventListeners"].as_u64(),
        js_used_kb: kb(&heap["usedSize"]),
        js_total_kb: kb(&heap["totalSize"]),
        embedder_kb: kb(&heap["embedderHeapUsedSize"]),
        backing_kb: kb(&heap["backingStorageSize"]),
        ..PageMemory::default()
    }
}

/// One DevTools method on `window`'s WebView2, its JSON answer.
#[cfg(windows)]
async fn devtools_call(window: &tauri::WebviewWindow, method: &'static str) -> Result<Value, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;
    let (tx, rx) = std::sync::mpsc::channel::<Result<String, String>>();
    let tx_err = tx.clone();
    window
        .with_webview(move |wv| {
            let started = (|| -> Result<(), String> {
                // SAFETY: COM calls on the UI thread (with_webview runs there) on a live controller.
                unsafe {
                    let core = wv
                        .controller()
                        .CoreWebView2()
                        .map_err(|e| format!("CoreWebView2: {e}"))?;
                    let done = tx.clone();
                    let handler =
                        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
                            let _ = done.send(result.map(|_| json).map_err(|e| format!("{method}: {e}")));
                            Ok(())
                        }));
                    core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from("{}"), &handler)
                        .map_err(|e| format!("{method}: {e}"))
                }
            })();
            if let Err(e) = started {
                let _ = tx_err.send(Err(e));
            }
        })
        .map_err(|e| format!("with_webview: {e}"))?;
    let answer = tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(std::time::Duration::from_secs(10))
            .map_err(|_| format!("{method} did not answer within 10 s"))?
    })
    .await
    .map_err(|e| format!("{method}: {e}"))??;
    serde_json::from_str(&answer).map_err(|e| format!("{method}: {e}"))
}

/// The main window's page memory; `collect` runs a garbage collection first (only on his click:
/// a collection pauses the page).
#[tauri::command]
pub(crate) async fn profiler_page_memory(app: tauri::AppHandle, collect: bool) -> Result<PageMemory, String> {
    #[cfg(windows)]
    {
        use tauri::Manager;
        let started = std::time::Instant::now();
        let main = app.get_webview_window("main").ok_or("no main window")?;
        if collect {
            devtools_call(&main, "HeapProfiler.collectGarbage").await?;
        }
        let dom = devtools_call(&main, "Memory.getDOMCounters").await?;
        let heap = devtools_call(&main, "Runtime.getHeapUsage").await?;
        let mut m = page_memory_from(&dom, &heap);
        m.collected = collect;
        m.took_ms = started.elapsed().as_secs_f64() * 1000.0;
        Ok(m)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, collect);
        Ok(PageMemory {
            supported: false,
            note: Some("the window's memory by part is read through WebView2's DevTools channel, which only Windows has".into()),
            ..PageMemory::default()
        })
    }
}

#[cfg(test)]
mod tests;
