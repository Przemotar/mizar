// s839 obs 14 - the debug perf HUD's backend: per-process CPU + RSS for the launcher, its WebKit
// helpers and every `claude` child, plus the snapshot writer.
//
// TWO TIERS: `ps -ax` per second MEASURED 29.4 ms CPU per call (2.9 % of a core vs a 1 % budget). So
// DISCOVERY (needs a command line, only `ps` has it) runs at most every 10 s, and METRICS come from
// `proc_pidinfo(PROC_PIDTASKINFO)` per known pid (microseconds, no subprocess). Not `sysinfo`: it
// would replace the cheap half and keep the expensive one.
//
// macOS limits: CPU is ACCUMULATED time (the HUD differentiates; `ps pcpu` is a decayed average).
// WebKit XPC helpers are re-parented to launchd; B339: they are attributed by the kernel's
// RESPONSIBLE pid (`responsibility_get_pid_responsible_for_pid`, MEASURED: the launcher's
// WebContent / GPU / Networking helpers name the launcher, another WebKit app's name that app), and
// only where that private call is missing by "started no earlier than the launcher" (best-effort).
// A `claude` is ours by ancestry (direct host) or through one of our tmux attach clients (tmux
// host: claude runs under the shared tmux server, not under us). Linux: unsupported, said rather
// than zeros.
//
// WINDOWS (B80): ToolHelp snapshot discovery; command lines via `NtQueryInformationProcess` for
// `claude.exe` / `msedgewebview2.exe` only; `GetProcessTimes` + `K32GetProcessMemoryInfo`. WebView2
// helpers are the launcher's by ancestry, so no start-time guess.

use serde::Serialize;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub(crate) struct ProcSample {
    pub pid: u32,
    pub ppid: u32,
    /// "launcher" | "webkit" | "claude"
    pub role: String,
    /// Short human label for the HUD row ("launcher", "WebContent", "claude 17d2fd41").
    pub label: String,
    pub rss_kb: u64,
    /// Accumulated CPU time in milliseconds — the HUD differentiates this into a live %.
    pub cpu_ms: u64,
    pub elapsed_s: u64,
    /// For a `claude` process: the session UUID from `--session-id` / `--resume`.
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct PerfSample {
    pub supported: bool,
    pub note: Option<String>,
    pub sampled_at_ms: u64,
    /// How long the sample itself took, in ms — part of the HUD's self-cost readout.
    pub sample_cost_ms: f64,
    pub launcher_pid: u32,
    pub processes: Vec<ProcSample>,
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// `ps -o time=` on macOS: `mm:ss.cc`, `hh:mm:ss.cc` or `dd-hh:mm:ss`. Returns milliseconds.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn parse_cpu_time_ms(raw: &str) -> u64 {
    let raw = raw.trim();
    let (days, rest) = match raw.split_once('-') {
        Some((d, r)) => (d.parse::<u64>().unwrap_or(0), r),
        None => (0, raw),
    };
    let mut secs = 0f64;
    for part in rest.split(':') {
        secs = secs * 60.0 + part.parse::<f64>().unwrap_or(0.0);
    }
    // Rounded, not truncated: 2.01 s in binary floating point is 2009.999… ms.
    ((days as f64 * 86_400.0 + secs) * 1000.0).round() as u64
}

/// `ps -o etime=`: `mm:ss`, `hh:mm:ss` or `dd-hh:mm:ss`. Returns seconds.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn parse_etime_s(raw: &str) -> u64 {
    parse_cpu_time_ms(raw) / 1000
}

/// The session UUID a `claude` command line carries, if any.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn session_id_from_cmd(cmd: &str) -> Option<String> {
    let tokens: Vec<&str> = cmd.split_whitespace().collect();
    for (i, t) in tokens.iter().enumerate() {
        if *t == "--session-id" || *t == "--resume" {
            if let Some(v) = tokens.get(i + 1) {
                // A `--resume` with no value is legal (it opens the picker) — only take a UUID.
                if v.len() >= 32 && v.contains('-') && !v.starts_with('-') {
                    return Some((*v).to_string());
                }
            }
        }
    }
    None
}

/// Is this command line a `claude` CLI process, not a wrapper whose ARGV mentions one (a tmux
/// server line carries the whole `env … /path/claude …` invocation)?
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn is_claude_cli(cmd: &str) -> bool {
    let argv0 = cmd.split_whitespace().next().unwrap_or("");
    let base = argv0.rsplit('/').next().unwrap_or(argv0);
    base == "claude" && session_id_from_cmd(cmd).is_some()
}

/// The WebKit helper's short name, e.g. `com.apple.WebKit.WebContent` → "WebContent".
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn webkit_label(cmd: &str) -> Option<String> {
    let idx = cmd.find("com.apple.WebKit.")?;
    let rest = &cmd[idx + "com.apple.WebKit.".len()..];
    let name: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
    if name.is_empty() {
        None
    } else {
        Some(name)
    }
}

/// Split the next whitespace-separated token off the front of `s`, advancing it past the token.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn next_field<'a>(s: &mut &'a str) -> Option<&'a str> {
    let t = s.trim_start();
    if t.is_empty() {
        return None;
    }
    let end = t.find(char::is_whitespace).unwrap_or(t.len());
    let (token, rest) = t.split_at(end);
    *s = rest;
    Some(token)
}

/// WHO a process is — everything that needs a command line, and therefore a `ps` scan.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ProcIdentity {
    pub pid: u32,
    pub ppid: u32,
    pub role: String,
    pub label: String,
    pub elapsed_s: u64,
    pub session_id: Option<String>,
}

/// The tmux session a launcher attach client shows: `tmux … attach-session -t <name>`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn tmux_attach_target(cmd: &str) -> Option<&str> {
    let mut tokens = cmd.split_whitespace();
    let argv0 = tokens.next()?;
    if argv0.rsplit('/').next() != Some("tmux") {
        return None;
    }
    let rest: Vec<&str> = tokens.collect();
    let at = rest.iter().position(|t| *t == "attach-session")?;
    let t = rest[at..].iter().position(|t| *t == "-t")?;
    rest.get(at + t + 1).copied()
}

/// Is `pid` a descendant of `ancestor` in this ppid table? The walk is bounded: a reused pid can
/// form a loop, so it is never trusted to end.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
pub(crate) fn descends_from(parent: &std::collections::HashMap<u32, u32>, pid: u32, ancestor: u32) -> bool {
    let mut at = pid;
    for _ in 0..16 {
        match parent.get(&at) {
            Some(&p) if p == ancestor => return true,
            Some(&p) if p != 0 && p != at => at = p,
            _ => return false,
        }
    }
    false
}

/// Turn `ps -axo pid=,ppid=,etime=,command=` output into the roster the HUD samples. Pure.
///
/// B339: only THIS launcher's processes. A `claude` counts when it descends from the launcher
/// (direct host) or when one of the launcher's own tmux attach clients shows its session (tmux
/// host: the server is shared by every launcher on the machine and is a child of launchd, so
/// ancestry cannot tell). A WebKit helper counts when `responsible` names the launcher as the
/// process responsible for it; `None` (the private call is unavailable) keeps the old guess: a
/// helper younger than the launcher.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn parse_roster(
    out: &str,
    launcher_pid: u32,
    responsible: Option<&dyn Fn(u32) -> Option<u32>>,
) -> Vec<ProcIdentity> {
    #[derive(Clone)]
    struct Row<'a> {
        pid: u32,
        ppid: u32,
        elapsed_s: u64,
        cmd: &'a str,
    }

    let rows: Vec<Row> = out
        .lines()
        .filter_map(|line| {
            // `ps` pads its columns: the leading fields are taken token by token, the rest is the command.
            let mut rest = line;
            let pid = next_field(&mut rest)?.parse::<u32>().ok()?;
            let ppid = next_field(&mut rest)?.parse::<u32>().ok()?;
            let elapsed_s = parse_etime_s(next_field(&mut rest)?);
            let cmd = rest.trim();
            if cmd.is_empty() {
                return None;
            }
            Some(Row {
                pid,
                ppid,
                elapsed_s,
                cmd,
            })
        })
        .collect();

    let launcher_elapsed = rows
        .iter()
        .find(|r| r.pid == launcher_pid)
        .map(|r| r.elapsed_s)
        .unwrap_or(u64::MAX);
    let parent: std::collections::HashMap<u32, u32> = rows.iter().map(|r| (r.pid, r.ppid)).collect();
    // The tmux sessions this launcher's own attach clients show.
    let attached: std::collections::HashSet<&str> = rows
        .iter()
        .filter(|r| descends_from(&parent, r.pid, launcher_pid))
        .filter_map(|r| tmux_attach_target(r.cmd))
        .collect();

    // A launcher started from a terminal is not responsible for itself: macOS names the terminal,
    // and its WebKit helpers likely the same - so a helper is ours when it names either.
    let me = responsible.and_then(|f| f(launcher_pid)).unwrap_or(launcher_pid);
    let mut out_rows: Vec<ProcIdentity> = Vec::new();
    for r in &rows {
        let (role, label, session_id) = if r.pid == launcher_pid {
            ("launcher", "launcher".to_string(), None)
        } else if let Some(name) = webkit_label(r.cmd) {
            let ours = match responsible {
                Some(responsible) => responsible(r.pid).is_some_and(|p| p == launcher_pid || p == me),
                // A helper older than the launcher belongs to some other WebKit app.
                None => r.elapsed_s <= launcher_elapsed,
            };
            if !ours {
                continue;
            }
            ("webkit", name, None)
        } else if is_claude_cli(r.cmd) {
            let sid = session_id_from_cmd(r.cmd);
            let via_tmux = sid
                .as_deref()
                .is_some_and(|s| attached.contains(crate::tmux_host::session_name(s).as_str()));
            if !via_tmux && !descends_from(&parent, r.pid, launcher_pid) {
                continue;
            }
            let short = sid.as_deref().map(|s| &s[..8]).unwrap_or("?");
            ("claude", format!("claude {short}"), sid)
        } else {
            continue;
        };
        out_rows.push(ProcIdentity {
            pid: r.pid,
            ppid: r.ppid,
            role: role.to_string(),
            label,
            elapsed_s: r.elapsed_s,
            session_id,
        });
    }
    out_rows
}

/// B80 - one row of the Windows process table: ToolHelp's pid, parent, exe name, plus the command
/// line for the exes the HUD cares about.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone)]
pub(crate) struct WinProc {
    pub pid: u32,
    pub ppid: u32,
    pub exe: String,
    pub cmd: Option<String>,
    pub elapsed_s: u64,
}

/// The WebView2 process kind from its `--type=` switch ("renderer", "gpu-process", …); the browser
/// process itself has none.
#[cfg_attr(not(windows), allow(dead_code))]
fn webview_label(cmd: Option<&str>) -> String {
    let kind = cmd
        .and_then(|c| c.split_whitespace().find_map(|t| t.strip_prefix("--type=")))
        .map(|t| t.trim_matches('"').to_string());
    match kind {
        Some(k) => format!("WebView2 {k}"),
        None => "WebView2".to_string(),
    }
}

/// The Windows roster. WebView2 processes stay in the launcher's process tree, so a helper is ours
/// by ancestry, not start time. A `claude` row is `claude.exe` with a session id on its command line. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn parse_windows_roster(rows: &[WinProc], launcher_pid: u32) -> Vec<ProcIdentity> {
    let parent: std::collections::HashMap<u32, u32> = rows.iter().map(|r| (r.pid, r.ppid)).collect();
    let descends_from_launcher = |pid: u32| descends_from(&parent, pid, launcher_pid);
    let mut out = Vec::new();
    for r in rows {
        let exe = r.exe.to_ascii_lowercase();
        let (role, label, session_id) = if r.pid == launcher_pid {
            ("launcher", "launcher".to_string(), None)
        } else if exe == "msedgewebview2.exe" && descends_from_launcher(r.pid) {
            ("webview", webview_label(r.cmd.as_deref()), None)
        } else if exe == "claude.exe" {
            let Some(sid) = r.cmd.as_deref().and_then(session_id_from_cmd) else {
                continue;
            };
            (
                "claude",
                format!("claude {}", &sid[..8.min(sid.len())]),
                Some(sid),
            )
        } else {
            continue;
        };
        out.push(ProcIdentity {
            pid: r.pid,
            ppid: r.ppid,
            role: role.to_string(),
            label,
            elapsed_s: r.elapsed_s,
            session_id,
        });
    }
    out
}

#[cfg(windows)]
mod win {
    use super::WinProc;
    use windows_sys::Win32::Foundation::{
        CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE, UNICODE_STRING,
    };
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
        PROCESS_VM_READ,
    };

    fn ft_100ns(ft: &FILETIME) -> u64 {
        ((ft.dwHighDateTime as u64) << 32) | ft.dwLowDateTime as u64
    }

    struct Proc(HANDLE);
    impl Drop for Proc {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }
    fn open(pid: u32) -> Option<Proc> {
        // VM_READ is refused for some processes; times and command line need only the limited right.
        let mut h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid) };
        if h.is_null() {
            h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        }
        (!h.is_null()).then_some(Proc(h))
    }

    /// (creation, kernel + user) in 100 ns units.
    fn times(h: &Proc) -> Option<(u64, u64)> {
        let z = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut c, mut e, mut k, mut u) = (z, z, z, z);
        let ok = unsafe { GetProcessTimes(h.0, &mut c, &mut e, &mut k, &mut u) };
        (ok != 0).then(|| (ft_100ns(&c), ft_100ns(&k) + ft_100ns(&u)))
    }

    /// The command line of another process (`ProcessCommandLineInformation`, Windows 8.1+): a
    /// `UNICODE_STRING` header followed by its characters, in one buffer.
    fn command_line(h: &Proc) -> Option<String> {
        use windows_sys::Wdk::System::Threading::{NtQueryInformationProcess, ProcessCommandLineInformation};
        let mut buf = vec![0u8; 4096];
        for _ in 0..2 {
            let mut need = 0u32;
            let status = unsafe {
                NtQueryInformationProcess(
                    h.0,
                    ProcessCommandLineInformation,
                    buf.as_mut_ptr().cast(),
                    buf.len() as u32,
                    &mut need,
                )
            };
            if status >= 0 {
                let us = unsafe { &*(buf.as_ptr() as *const UNICODE_STRING) };
                if us.Buffer.is_null() {
                    return None;
                }
                let chars = unsafe { std::slice::from_raw_parts(us.Buffer, (us.Length / 2) as usize) };
                return Some(String::from_utf16_lossy(chars));
            }
            if need as usize <= buf.len() {
                return None;
            }
            buf = vec![0u8; need as usize];
        }
        None
    }

    fn now_100ns() -> u64 {
        // FILETIME epoch is 1601-01-01; the Unix epoch is 11 644 473 600 s later.
        let unix = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64 / 100)
            .unwrap_or(0);
        unix + 116_444_736_000_000_000
    }

    /// The ToolHelp snapshot - no subprocess. Command lines and start times only for the exes the
    /// roster uses.
    pub(super) fn scan() -> Vec<WinProc> {
        // B691.2: the session hosts too (the profiler's tree: a pane's processes live under them)
        scan_named(|lower| {
            lower == "claude.exe" || lower == "msedgewebview2.exe" || lower == crate::host_client::HOST_EXE
        })
    }

    /// B865: ends the processes of this very program whose command line and age (s) `stuck` picks;
    /// says how many. Each is judged again on the handle that ends it: a pid can be reused.
    pub(super) fn end_own(stuck: impl Fn(&str, u64) -> bool) -> usize {
        let own = std::process::id();
        // the name it was started under: a running exe can be renamed
        let Some(name) = scan_named(|_| false)
            .into_iter()
            .find(|p| p.pid == own)
            .map(|p| p.exe.to_ascii_lowercase())
        else {
            return 0;
        };
        let picked = |cmd: Option<&str>, age: u64| cmd.is_some_and(|c| stuck(c, age));
        scan_named(|lower| lower == name)
            .into_iter()
            .filter(|p| p.pid != own && picked(p.cmd.as_deref(), p.elapsed_s))
            .filter(|p| {
                let h =
                    unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE, 0, p.pid) };
                if h.is_null() {
                    return false;
                }
                let h = Proc(h);
                let age =
                    times(&h).map_or(0, |(created, _)| now_100ns().saturating_sub(created) / 10_000_000);
                picked(command_line(&h).as_deref(), age) && unsafe { TerminateProcess(h.0, 0) } != 0
            })
            .count()
    }

    /// This process, and those whose exe name (lower case) `want` takes.
    fn scan_named(want: impl Fn(&str) -> bool) -> Vec<WinProc> {
        let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snap == INVALID_HANDLE_VALUE {
            return Vec::new();
        }
        let snap = Proc(snap);
        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let own = std::process::id();
        let now = now_100ns();
        let mut out = Vec::new();
        let mut more = unsafe { Process32FirstW(snap.0, &mut entry) } != 0;
        while more {
            let len = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            let exe = String::from_utf16_lossy(&entry.szExeFile[..len]);
            let lower = exe.to_ascii_lowercase();
            let pid = entry.th32ProcessID;
            if pid == own || want(&lower) {
                let h = open(pid);
                let cmd = if pid == own {
                    None
                } else {
                    h.as_ref().and_then(command_line)
                };
                let elapsed_s = h
                    .as_ref()
                    .and_then(times)
                    .map(|(created, _)| now.saturating_sub(created) / 10_000_000)
                    .unwrap_or(0);
                out.push(WinProc {
                    pid,
                    ppid: entry.th32ParentProcessID,
                    exe,
                    cmd,
                    elapsed_s,
                });
            }
            more = unsafe { Process32NextW(snap.0, &mut entry) } != 0;
        }
        out
    }

    /// CPU time (ms), working set and private bytes (KiB) for one pid. None = gone or not readable.
    pub(super) fn task_metrics(pid: u32) -> Option<(u64, u64, u64)> {
        let h = open(pid)?;
        let (_, cpu) = times(&h)?;
        let mut c: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
        c.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let ok = unsafe { K32GetProcessMemoryInfo(h.0, &mut c, c.cb) };
        (ok != 0).then_some((
            cpu / 10_000,
            c.WorkingSetSize as u64 / 1024,
            c.PagefileUsage as u64 / 1024,
        ))
    }
}

/// B865: see `win::end_own`.
#[cfg(windows)]
pub(crate) fn end_own(stuck: impl Fn(&str, u64) -> bool) -> usize {
    win::end_own(stuck)
}

/// How long a discovery scan stays good; a new session is at most this late to the HUD.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
const ROSTER_TTL_MS: u64 = 10_000;

#[cfg(any(target_os = "macos", windows))]
struct Roster {
    at_ms: u64,
    procs: Vec<ProcIdentity>,
}

#[cfg(any(target_os = "macos", windows))]
static ROSTER: std::sync::OnceLock<parking_lot::Mutex<Roster>> = std::sync::OnceLock::new();

/// CPU time (ms) and resident size (KiB) for one pid, straight from the kernel. None = gone.
#[cfg(target_os = "macos")]
fn task_metrics(pid: u32) -> Option<(u64, u64)> {
    let mut info: libc::proc_taskinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_taskinfo>() as libc::c_int;
    let read = unsafe {
        libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDTASKINFO,
            0,
            &mut info as *mut _ as *mut libc::c_void,
            size,
        )
    };
    if read != size {
        return None;
    }
    // B347: these are Mach absolute-time TICKS, not ns (MEASURED on an M2 Pro: timebase 125/3, so the
    // HUD read every process's CPU ~41.7x low); Intel's timebase is 1/1, which hid it.
    let ticks = info.pti_total_user.saturating_add(info.pti_total_system);
    let (numer, denom) = mach_timebase();
    Some((
        mach_ticks_to_ms(ticks, numer, denom),
        info.pti_resident_size / 1024,
    ))
}

/// B347: milliseconds from Mach absolute-time ticks under a `numer / denom` timebase (ns per tick).
/// u128 so ticks times `numer` cannot overflow; a zero denominator reads as 1/1.
/// Pure.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn mach_ticks_to_ms(ticks: u64, numer: u32, denom: u32) -> u64 {
    let (numer, denom) = if denom == 0 { (1, 1) } else { (numer, denom) };
    let ns = ticks as u128 * numer as u128 / denom as u128;
    (ns / 1_000_000).min(u64::MAX as u128) as u64
}

/// The machine's Mach timebase (`numer`, `denom`), read once. A failed call falls back to 1/1.
#[cfg(target_os = "macos")]
fn mach_timebase() -> (u32, u32) {
    #[repr(C)]
    struct MachTimebaseInfo {
        numer: u32,
        denom: u32,
    }
    extern "C" {
        // libSystem; libc's binding is deprecated in favour of the mach2 crate, so declared here.
        fn mach_timebase_info(info: *mut MachTimebaseInfo) -> libc::c_int;
    }
    static TIMEBASE: std::sync::OnceLock<(u32, u32)> = std::sync::OnceLock::new();
    *TIMEBASE.get_or_init(|| {
        let mut info = MachTimebaseInfo { numer: 0, denom: 0 };
        // SAFETY: the call fills the two-u32 struct it is given; no other memory is touched.
        let kr = unsafe { mach_timebase_info(&mut info) };
        if kr == 0 && info.numer > 0 && info.denom > 0 {
            (info.numer, info.denom)
        } else {
            (1, 1)
        }
    })
}

/// B691.2: one process's CPU time (ms), resident / working set (KiB) and, on Windows, its private
/// bytes (KiB). None = gone or not readable.
#[cfg(windows)]
pub(crate) fn proc_metrics(pid: u32) -> Option<(u64, u64, Option<u64>)> {
    win::task_metrics(pid).map(|(cpu, ws, private)| (cpu, ws, Some(private)))
}
#[cfg(target_os = "macos")]
pub(crate) fn proc_metrics(pid: u32) -> Option<(u64, u64, Option<u64>)> {
    task_metrics(pid).map(|(cpu, rss)| (cpu, rss, None))
}
#[cfg(not(any(target_os = "macos", windows)))]
pub(crate) fn proc_metrics(_pid: u32) -> Option<(u64, u64, Option<u64>)> {
    None
}

/// B691.2 / I0061: the one process-table scan - the roster (the HUD's and the profiler's) and the
/// raw rows it came from (pid, parent, exe, command line). Windows (B80): a ToolHelp snapshot (Mizar,
/// `claude.exe`, WebView2, the session hosts), no subprocess; the Mac: one `ps` table, every row.
#[cfg(windows)]
pub(crate) fn profiler_scan(launcher_pid: u32) -> Result<(Vec<ProcIdentity>, Vec<WinProc>), String> {
    let rows = win::scan();
    Ok((parse_windows_roster(&rows, launcher_pid), rows))
}
#[cfg(target_os = "macos")]
pub(crate) fn profiler_scan(launcher_pid: u32) -> Result<(Vec<ProcIdentity>, Vec<WinProc>), String> {
    let out = ps_table()?;
    let responsible = responsible_pid_fn().map(|f| {
        move |pid: u32| {
            // SAFETY: the libSystem call takes a pid and returns one (-1 on failure); no pointers.
            let r = unsafe { f(pid as libc::pid_t) };
            (r > 0).then_some(r as u32)
        }
    });
    let roster = parse_roster(
        &out,
        launcher_pid,
        responsible.as_ref().map(|f| f as &dyn Fn(u32) -> Option<u32>),
    );
    Ok((roster, parse_ps_rows(&out)))
}
#[cfg(not(any(target_os = "macos", windows)))]
pub(crate) fn profiler_scan(_launcher_pid: u32) -> Result<(Vec<ProcIdentity>, Vec<WinProc>), String> {
    Err("the process tree is read on macOS and Windows only".into())
}

/// `ps -axo pid=,ppid=,etime=,command=` rows as raw rows (the exe is argv0's file name). Pure.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn parse_ps_rows(out: &str) -> Vec<WinProc> {
    out.lines()
        .filter_map(|line| {
            let mut rest = line;
            let pid = next_field(&mut rest)?.parse::<u32>().ok()?;
            let ppid = next_field(&mut rest)?.parse::<u32>().ok()?;
            let elapsed_s = parse_etime_s(next_field(&mut rest)?);
            let cmd = rest.trim();
            let argv0 = cmd.split_whitespace().next()?;
            Some(WinProc {
                pid,
                ppid,
                exe: argv0.rsplit('/').next().unwrap_or(argv0).to_string(),
                cmd: Some(cmd.to_string()),
                elapsed_s,
            })
        })
        .collect()
}

/// The `ps` discovery scan — the only part that needs a subprocess.
#[cfg(target_os = "macos")]
fn ps_table() -> Result<String, String> {
    let output = std::process::Command::new("/bin/ps")
        .args(["-axo", "pid=,ppid=,etime=,command="])
        .output()
        .map_err(|e| format!("perf_sample: ps failed: {e}"))?;
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// B339: `responsibility_get_pid_responsible_for_pid` - private but exported by libSystem (the
/// call Activity Monitor's "responsible process" uses), looked up at run time so a macOS without
/// it falls back to the start-time guess instead of failing to load.
#[cfg(target_os = "macos")]
fn responsible_pid_fn() -> Option<unsafe extern "C" fn(libc::pid_t) -> libc::pid_t> {
    static FN: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    let addr = *FN.get_or_init(|| {
        // SAFETY: dlsym with RTLD_DEFAULT and a NUL-terminated name only reads.
        unsafe {
            libc::dlsym(
                libc::RTLD_DEFAULT,
                c"responsibility_get_pid_responsible_for_pid".as_ptr(),
            ) as usize
        }
    });
    // SAFETY: a non-null address of that symbol has this C signature.
    (addr != 0).then(|| unsafe {
        std::mem::transmute::<usize, unsafe extern "C" fn(libc::pid_t) -> libc::pid_t>(addr)
    })
}

#[tauri::command]
pub(crate) async fn perf_sample() -> Result<PerfSample, String> {
    let launcher_pid = std::process::id();
    #[cfg(any(target_os = "macos", windows))]
    {
        let started = std::time::Instant::now();
        let now = now_ms();
        let lock = ROSTER.get_or_init(|| {
            parking_lot::Mutex::new(Roster {
                at_ms: 0,
                procs: Vec::new(),
            })
        });
        let stale = {
            let r = lock.lock();
            now.saturating_sub(r.at_ms) > ROSTER_TTL_MS
        };
        if stale {
            // The scan blocks on a subprocess, so it never runs on the async executor.
            let procs = tokio::task::spawn_blocking(move || profiler_scan(launcher_pid).map(|(r, _)| r))
                .await
                .map_err(|e| format!("perf_sample: join failed: {e}"))??;
            let mut r = lock.lock();
            r.at_ms = now;
            r.procs = procs;
        }

        let roster = lock.lock().procs.clone();
        let mut processes = Vec::with_capacity(roster.len());
        let mut gone = false;
        for id in roster {
            match proc_metrics(id.pid) {
                Some((cpu_ms, rss_kb, _)) => processes.push(ProcSample {
                    pid: id.pid,
                    ppid: id.ppid,
                    role: id.role,
                    label: id.label,
                    rss_kb,
                    cpu_ms,
                    elapsed_s: id.elapsed_s,
                    session_id: id.session_id,
                }),
                // An exited process leaves a stale roster: force a rescan rather than show a dead row.
                None => gone = true,
            }
        }
        if gone {
            lock.lock().at_ms = 0;
        }

        Ok(PerfSample {
            supported: true,
            note: None,
            sampled_at_ms: now,
            sample_cost_ms: started.elapsed().as_secs_f64() * 1000.0,
            launcher_pid,
            processes,
        })
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        Ok(PerfSample {
            supported: false,
            note: Some(
                "Per-process CPU/RSS sampling is implemented for macOS and Windows only on this build."
                    .to_string(),
            ),
            sampled_at_ms: now_ms(),
            sample_cost_ms: 0.0,
            launcher_pid,
            processes: Vec::new(),
        })
    }
}

/// Write one HUD snapshot to `<state dir>/perf/<timestamp>.json` (`~/.claude-launcher` for the
/// shipped identity; `app_identity`), returning its path.
#[tauri::command]
pub(crate) async fn perf_save_snapshot(content: String) -> Result<String, String> {
    // File I/O off the main thread (the command_threading gate; the s691 freeze).
    tauri::async_runtime::spawn_blocking(move || {
        let dir = crate::app_identity::state_dir()
            .ok_or_else(|| "no home dir".to_string())?
            .join("perf");
        std::fs::create_dir_all(&dir).map_err(|e| format!("perf snapshot: mkdir failed: {e}"))?;
        let path = dir.join(format!(
            "{}.json",
            chrono::Local::now().format("%Y-%m-%dT%H-%M-%S")
        ));
        std::fs::write(&path, content).map_err(|e| format!("perf snapshot: write failed: {e}"))?;
        log::info!("perf_save_snapshot: wrote {}", path.display());
        Ok(path.display().to_string())
    })
    .await
    .map_err(|e| format!("perf snapshot: task join failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAUNCHER_PID: u32 = 75290;

    // B80: the Windows table - the launcher, its WebView2 tree, claude.exe sessions, and lookalikes
    // that must stay out (another app's WebView2, a claude.exe with no session).
    fn win(pid: u32, ppid: u32, exe: &str, cmd: Option<&str>) -> WinProc {
        WinProc {
            pid,
            ppid,
            exe: exe.into(),
            cmd: cmd.map(Into::into),
            elapsed_s: 60,
        }
    }

    fn win_table() -> Vec<WinProc> {
        vec![
            win(LAUNCHER_PID, 4000, "claude-launcher.exe", None),
            win(5001, LAUNCHER_PID, "msedgewebview2.exe", Some("\"C:\\wv\\msedgewebview2.exe\" --embedded-browser-webview=1")),
            win(5002, 5001, "msedgewebview2.exe", Some("\"C:\\wv\\msedgewebview2.exe\" --type=renderer --lang=en")),
            win(5003, 5001, "msedgewebview2.exe", Some("\"C:\\wv\\msedgewebview2.exe\" --type=gpu-process")),
            win(6001, 3000, "msedgewebview2.exe", Some("\"C:\\wv\\msedgewebview2.exe\" --type=renderer")),
            win(7001, 7000, "claude.exe", Some("\"C:\\tools\\claude.exe\" --session-id 17d2fd41-0f0e-4a52-9a52-1179b51d9d49 --model opus")),
            win(7002, 7000, "Claude.EXE", Some("claude.exe --resume 0a1b2c3d-4e5f-4a52-9a52-293a97e69752")),
            win(7003, 7000, "claude.exe", Some("claude.exe --version")),
        ]
    }

    #[test]
    fn b80_windows_roster_takes_the_launcher_tree_and_claude_sessions() {
        let roster = parse_windows_roster(&win_table(), LAUNCHER_PID);
        let got: Vec<(u32, &str, &str)> = roster
            .iter()
            .map(|p| (p.pid, p.role.as_str(), p.label.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![
                (LAUNCHER_PID, "launcher", "launcher"),
                (5001, "webview", "WebView2"),
                (5002, "webview", "WebView2 renderer"),
                (5003, "webview", "WebView2 gpu-process"),
                (7001, "claude", "claude 17d2fd41"),
                (7002, "claude", "claude 0a1b2c3d"),
            ],
            "another app's WebView2 (6001) and a claude.exe without a session (7003) stay out"
        );
        assert_eq!(
            roster[4].session_id.as_deref(),
            Some("17d2fd41-0f0e-4a52-9a52-1179b51d9d49")
        );
    }

    /// B80: the real calls on this machine - `cargo test --lib b80_live -- --ignored --nocapture`.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn b80_live_windows_scan() {
        let rows = win::scan();
        let claude = rows
            .iter()
            .filter(|r| r.exe.eq_ignore_ascii_case("claude.exe"))
            .count();
        let with_cmd = rows.iter().filter(|r| r.cmd.is_some()).count();
        let me = proc_metrics(std::process::id()).expect("own metrics");
        println!(
            "rows {} claude.exe {claude} with a command line {with_cmd}; own cpu {} ms, ws {} KiB",
            rows.len(),
            me.0,
            me.1
        );
        for p in parse_windows_roster(&rows, std::process::id()) {
            println!(
                "{} {} {:?} {:?}",
                p.role,
                p.label,
                proc_metrics(p.pid),
                p.elapsed_s
            );
        }
        assert!(me.1 > 0);
    }

    #[test]
    fn b80_a_parent_loop_does_not_hang_the_walk() {
        let table = vec![
            win(1, 2, "msedgewebview2.exe", None),
            win(2, 1, "msedgewebview2.exe", None),
        ];
        assert!(parse_windows_roster(&table, LAUNCHER_PID).is_empty());
    }

    /// Verbatim shape of `ps -axo pid=,ppid=,etime=,command=` (macOS 25.5, captured live).
    const PS: &str = concat!(
        "    1     0 22-00:32:14 /sbin/launchd\n",
        " 75290     1    04:11:02 /opt/x/Applications/Claude Launcher.app/Contents/MacOS/claude-launcher\n",
        " 75319     1    04:10:58 /System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent\n",
        " 61723     1 22-00:30:00 /System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.Networking.xpc/Contents/MacOS/com.apple.WebKit.Networking\n",
        " 75379 75290    04:10:50 /opt/x/.local/bin/claude --session-id 17d2fd41-2cc6-4566-813b-17747d9730aa --dangerously-skip-permissions --model haiku\n",
        " 61379     1 22-00:20:00 /opt/homebrew/bin/tmux -L claude-launcher-x -f /tmp/tmux.conf new-session -d -s lc -- /usr/bin/env -i TERM=xterm-256color /opt/x/.local/bin/claude --session-id 9c2078b8-b432-4982-859c-b9531023e5eb\n",
        " 25820 25818    00:00:03 ugrep -G --ignore-files --hidden\n",
    );

    #[test]
    fn parses_cpu_time_and_etime() {
        assert_eq!(parse_cpu_time_ms("0:02.01"), 2_010);
        assert_eq!(parse_cpu_time_ms("66:43.63"), 4_003_630);
        assert_eq!(parse_cpu_time_ms("2:03:04.00"), 7_384_000);
        assert_eq!(parse_etime_s("22-00:32:14"), 22 * 86_400 + 1_934);
        assert_eq!(parse_etime_s("04:11:02"), 15_062);
    }

    #[test]
    fn keeps_launcher_webkit_and_claude_only() {
        let rows = parse_roster(PS, LAUNCHER_PID, None);
        let labels: Vec<&str> = rows.iter().map(|r| r.label.as_str()).collect();
        assert_eq!(
            labels,
            vec!["launcher", "WebContent", "claude 17d2fd41"],
            "launchd, ugrep and the tmux wrapper are not the launcher's processes"
        );
    }

    #[test]
    fn drops_webkit_helpers_older_than_the_launcher() {
        // The 22-day-old Networking helper predates this launcher, so it is another WebKit app's.
        let rows = parse_roster(PS, LAUNCHER_PID, None);
        assert!(rows.iter().all(|r| r.label != "Networking"));
    }

    #[test]
    fn maps_a_claude_child_to_its_session_id() {
        let rows = parse_roster(PS, LAUNCHER_PID, None);
        let claude = rows.iter().find(|r| r.role == "claude").expect("claude row");
        assert_eq!(
            claude.session_id.as_deref(),
            Some("17d2fd41-2cc6-4566-813b-17747d9730aa")
        );
        assert_eq!(claude.pid, 75379);
        assert_eq!(claude.ppid, 75290);
    }

    /// The per-second half must read the kernel, not a subprocess: measured on THIS process, the
    /// call works and is cheap enough for the budget.
    #[cfg(target_os = "macos")]
    #[test]
    fn task_metrics_reads_this_process_without_a_subprocess() {
        let (cpu_ms, rss_kb) = task_metrics(std::process::id()).expect("own task info");
        assert!(rss_kb > 0, "a running process has a resident size");
        let started = std::time::Instant::now();
        for _ in 0..100 {
            let _ = task_metrics(std::process::id());
        }
        let per_call_us = started.elapsed().as_micros() / 100;
        assert!(
            per_call_us < 500,
            "100 samples averaged {per_call_us} us/call - the budget assumes microseconds (cpu_ms {cpu_ms})"
        );
    }

    #[test]
    fn b347_mach_ticks_scale_by_the_timebase() {
        // Intel: 1 tick = 1 ns.
        assert_eq!(mach_ticks_to_ms(2_500_000_000, 1, 1), 2_500);
        // Apple Silicon (M2 Pro, measured): 125/3 ns per tick - 24 MHz ticks. One second of CPU is
        // 24 000 000 ticks; read as ns it was 24 ms (the ~41.7x under-read).
        assert_eq!(mach_ticks_to_ms(24_000_000, 125, 3), 1_000);
        assert_eq!(mach_ticks_to_ms(24_000_000, 1, 1), 24);
        // A thousand days of CPU (24 MHz ticks) scales exactly; ticks near u64::MAX times 125 would
        // overflow u64 arithmetic, the u128 product does not.
        let thousand_days = 1_000 * 86_400u64 * 24_000_000;
        assert_eq!(mach_ticks_to_ms(thousand_days, 125, 3), 1_000 * 86_400 * 1_000);
        assert_eq!(
            mach_ticks_to_ms(u64::MAX, 125, 3),
            (u64::MAX as u128 * 125 / 3 / 1_000_000) as u64
        );
        // A zero denominator never divides by zero.
        assert_eq!(mach_ticks_to_ms(5_000_000, 125, 0), 5);
    }

    /// B347: the CPU the HUD reads for this process agrees with the kernel's rusage (real time units)
    /// on this machine - FAILS BEFORE on Apple Silicon (ticks read as ns: ~41.7x low).
    #[cfg(target_os = "macos")]
    #[test]
    fn b347_own_cpu_agrees_with_rusage() {
        fn rusage_ms() -> u64 {
            let mut ru: libc::rusage = unsafe { std::mem::zeroed() };
            // SAFETY: getrusage fills the struct it is given.
            unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut ru) };
            let ms = |t: libc::timeval| t.tv_sec as u64 * 1_000 + t.tv_usec as u64 / 1_000;
            ms(ru.ru_utime) + ms(ru.ru_stime)
        }
        // Burn ~300 ms of CPU so the totals are well above rounding.
        let started = std::time::Instant::now();
        let mut x = 0u64;
        while started.elapsed() < std::time::Duration::from_millis(300) {
            x = std::hint::black_box(x.wrapping_mul(6364136223846793005).wrapping_add(1));
        }
        let before = rusage_ms();
        let (cpu_ms, _) = task_metrics(std::process::id()).expect("own task info");
        let after = rusage_ms();
        assert!(
            cpu_ms * 10 >= before * 8 && cpu_ms * 10 <= after * 12 + 200,
            "HUD cpu {cpu_ms} ms vs rusage {before}..{after} ms (timebase {:?})",
            mach_timebase()
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_dead_pid_reports_nothing_rather_than_zeros() {
        // pid 0 is refused by proc_pidinfo - the same path a closed session takes. Zeros would read
        // as "idle".
        assert_eq!(task_metrics(0), None);
    }

    #[test]
    fn a_tmux_wrapper_carrying_a_claude_argv_is_not_a_claude_process() {
        // The tmux host's command line contains the full `claude --session-id …` invocation, so a
        // substring match double-counts every hosted session.
        assert!(!is_claude_cli(
            "/opt/homebrew/bin/tmux -L x new-session -- /usr/bin/env /bin/claude --session-id 17d2fd41-2cc6-4566-813b-17747d9730aa"
        ));
        assert!(is_claude_cli(
            "/bin/claude --session-id 17d2fd41-2cc6-4566-813b-17747d9730aa"
        ));
    }

    #[test]
    fn resume_without_a_uuid_is_not_a_session_id() {
        assert_eq!(session_id_from_cmd("/bin/claude --resume --model haiku"), None);
        assert_eq!(
            session_id_from_cmd("/bin/claude --resume 9c2078b8-b432-4982-859c-b9531023e5eb"),
            Some("9c2078b8-b432-4982-859c-b9531023e5eb".to_string())
        );
    }

    /// B339: two launchers on one machine (ours 75290, another 81000, started after ours) and
    /// another WebKit app (90000). Ours: a direct-host claude (under a login shell), a tmux-hosted
    /// claude shown by our attach client, and its WebKit helpers by responsible pid.
    const TWO_LAUNCHERS: &str = concat!(
        "    1     0 22-00:32:14 /sbin/launchd\n",
        " 75290     1    04:11:02 /opt/a/Mizar.app/Contents/MacOS/claude-launcher\n",
        " 81000     1    01:00:00 /opt/b/Mizar.app/Contents/MacOS/claude-launcher\n",
        " 90000     1    00:30:00 /opt/c/Other.app/Contents/MacOS/other\n",
        " 75319     1    04:10:58 /System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent\n",
        " 81019     1    00:59:58 /System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent\n",
        " 90019     1    00:29:58 /System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU\n",
        // Ours, direct host: launcher -> shell -> claude.
        " 75370 75290    04:10:51 /bin/zsh -l\n",
        " 75379 75370    04:10:50 /opt/a/bin/claude --session-id 17d2fd41-2cc6-4566-813b-17747d9730aa --model haiku\n",
        // The other launcher's direct-host claude.
        " 81079 81000    00:59:50 /opt/b/bin/claude --session-id 2b2b2b2b-0000-4000-8000-000000000002\n",
        // The shared tmux server (a child of launchd) hosting one session of each launcher, in the
        // B334 pane shape: `env -i /bin/sh -c SCRIPT sh ENVFILE claude ...`. The shell `exec`s env,
        // env `exec`s claude, so the pane pid ends up as the claude itself; a pane caught mid-start
        // still shows the shell.
        " 61379     1    03:00:00 /opt/homebrew/bin/tmux -u -L claude-launcher -f /opt/a/tmux.conf new-session -d -s lc-9c2078b8-b432-4982-859c-b9531023e5eb -x 200 -y 50 -c /opt/a/project -- /usr/bin/env -i /bin/sh -c unset PWD OLDPWD SHLVL; . \"$1\"; /bin/rm -f \"$1\"; shift; exec /usr/bin/env -u SHLVL \"$@\" sh /opt/a/tmux-env/lc-9c2078b8-0.env /opt/a/bin/claude --session-id 9c2078b8-b432-4982-859c-b9531023e5eb\n",
        " 61381 61379    03:00:00 /opt/a/bin/claude --session-id 9c2078b8-b432-4982-859c-b9531023e5eb\n",
        " 61390 61379    00:00:01 /bin/sh -c unset PWD OLDPWD SHLVL; . \"$1\"; /bin/rm -f \"$1\"; shift; exec /usr/bin/env -u SHLVL \"$@\" sh /opt/b/tmux-env/lc-4d4d-0.env /opt/b/bin/claude --session-id 4d4d4d4d-0000-4000-8000-000000000004\n",
        " 61391 61379    00:50:00 /opt/b/bin/claude --resume 3c3c3c3c-0000-4000-8000-000000000003\n",
        // The attach clients: ours under us, the other under the other launcher.
        " 75400 75290    03:00:00 /opt/homebrew/bin/tmux -u -L claude-launcher -f /opt/a/tmux.conf attach-session -t lc-9c2078b8-b432-4982-859c-b9531023e5eb\n",
        " 81400 81000    00:50:00 /opt/homebrew/bin/tmux -u -L claude-launcher -f /opt/b/tmux.conf attach-session -t lc-3c3c3c3c-0000-4000-8000-000000000003\n",
    );

    fn two_launchers_responsible(pid: u32) -> Option<u32> {
        match pid {
            75319 => Some(75290),
            81019 => Some(81000),
            90019 => Some(90000),
            _ => None,
        }
    }

    #[test]
    fn b339_the_roster_is_this_launchers_tree_not_every_claude_on_the_machine() {
        let responsible: &dyn Fn(u32) -> Option<u32> = &two_launchers_responsible;
        let rows = parse_roster(TWO_LAUNCHERS, LAUNCHER_PID, Some(responsible));
        let got: Vec<(u32, &str)> = rows.iter().map(|r| (r.pid, r.label.as_str())).collect();
        assert_eq!(
            got,
            vec![
                (LAUNCHER_PID, "launcher"),
                (75319, "WebContent"),
                (75379, "claude 17d2fd41"),
                (61381, "claude 9c2078b8"),
            ],
            "the other launcher's claudes (direct 81079, tmux 61391), its WebContent (81019) and \
             another app's GPU helper (90019), all younger than ours, stay out"
        );
    }

    #[test]
    fn b339_a_launcher_started_from_a_terminal_keeps_its_webkit_helpers() {
        // macOS names the terminal (pid 500) as responsible for the launcher and for its helpers.
        let terminal: &dyn Fn(u32) -> Option<u32> = &|pid| match pid {
            LAUNCHER_PID | 75319 => Some(500),
            other => two_launchers_responsible(other),
        };
        let rows = parse_roster(TWO_LAUNCHERS, LAUNCHER_PID, Some(terminal));
        let webkit: Vec<u32> = rows
            .iter()
            .filter(|r| r.role == "webkit")
            .map(|r| r.pid)
            .collect();
        assert_eq!(
            webkit,
            vec![75319],
            "ours by the terminal's pid; the other apps' stay out"
        );
    }

    #[test]
    fn b339_the_other_launcher_sees_only_its_own() {
        let responsible: &dyn Fn(u32) -> Option<u32> = &two_launchers_responsible;
        let rows = parse_roster(TWO_LAUNCHERS, 81000, Some(responsible));
        let pids: Vec<u32> = rows.iter().map(|r| r.pid).collect();
        assert_eq!(pids, vec![81000, 81019, 81079, 61391]);
    }

    #[test]
    fn b339_without_the_responsible_call_webkit_falls_back_to_the_start_time_guess() {
        let rows = parse_roster(TWO_LAUNCHERS, LAUNCHER_PID, None);
        let webkit: Vec<u32> = rows
            .iter()
            .filter(|r| r.role == "webkit")
            .map(|r| r.pid)
            .collect();
        // Every helper younger than the launcher - the guess the HUD calls best-effort.
        assert_eq!(webkit, vec![75319, 81019, 90019]);
        // Claude sessions are still filtered by ancestry / attach client.
        assert_eq!(rows.iter().filter(|r| r.role == "claude").count(), 2);
    }

    #[test]
    fn b339_an_attach_client_names_its_session() {
        assert_eq!(
            tmux_attach_target("/opt/homebrew/bin/tmux -u -L x -f /opt/c attach-session -t lc-abc"),
            Some("lc-abc")
        );
        assert_eq!(
            tmux_attach_target("/opt/homebrew/bin/tmux -u -L x new-session -d -s lc-abc"),
            None
        );
        assert_eq!(tmux_attach_target("/bin/claude attach-session -t lc-abc"), None);
    }

    /// B339: the private call on this machine names this process for itself.
    #[cfg(target_os = "macos")]
    #[test]
    fn b339_the_responsible_call_is_there_and_names_a_live_pid() {
        let f = responsible_pid_fn().expect("libSystem exports the responsible-pid call");
        let me = std::process::id() as libc::pid_t;
        // SAFETY: pid in, pid out.
        assert!(unsafe { f(me) } > 0);
    }
}
