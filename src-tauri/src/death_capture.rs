//! T1833 (owner s849) — evidence at the moment a session dies without an exit code.
//!
//! Two Claude Code sessions ended in the same second (`ended: exit_code=None`) while the launcher
//! itself stayed up, and nothing on disk could say why: the log had the uuid and the last screen
//! line, not the process, not the machine. Hypotheses (unverified): memory pressure took the two
//! largest `claude.exe`, a ConPTY host fault took two pseudoconsoles down together, or a spawned
//! process killed its group. Each one leaves a different trace in the process table and the memory
//! counters AT THAT MOMENT, which is exactly what this captures. No behaviour change: it only reads
//! and logs.
//!
//! The capture is: the claude pid and whether it is still in the process table, the console hosts
//! (`conhost.exe` / `OpenConsole.exe`) the launcher owns, free physical memory, and the whole
//! process list (written to a file beside the log, one line per process; the log line carries the
//! path and a name-count summary).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Proc {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Memory {
    pub avail_bytes: u64,
    pub total_bytes: u64,
}

/// The console hosts the launcher itself parented: one per ConPTY it opened. A host that is gone
/// while its claude is gone points at the console layer; hosts alive with claude gone point at
/// claude (or whatever killed it).
pub(crate) fn console_hosts_of(launcher_pid: u32, procs: &[Proc]) -> Vec<Proc> {
    procs
        .iter()
        .filter(|p| {
            p.ppid == launcher_pid
                && (p.name.eq_ignore_ascii_case("conhost.exe")
                    || p.name.eq_ignore_ascii_case("OpenConsole.exe"))
        })
        .cloned()
        .collect()
}

/// `node.exe(12) claude.exe(3) …`, most frequent first — what a reader scans for "was the box busy".
pub(crate) fn name_counts(procs: &[Proc], top: usize) -> String {
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for p in procs {
        *counts.entry(p.name.to_ascii_lowercase()).or_insert(0) += 1;
    }
    let mut v: Vec<(String, usize)> = counts.into_iter().collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    v.into_iter()
        .take(top)
        .map(|(n, c)| format!("{n}({c})"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn gib(b: u64) -> String {
    format!("{:.1}", b as f64 / (1024.0 * 1024.0 * 1024.0))
}

/// The one log line. Unknown stays unknown: no pid, no memory reading and no process list each say
/// so instead of rendering as 0 (a "0 GB free" that was never measured would point at hypothesis (a)
/// on no evidence).
pub(crate) fn format_capture(
    uuid: &str,
    claude_pid: Option<u32>,
    launcher_pid: u32,
    mem: Option<Memory>,
    procs: Option<&[Proc]>,
    list_file: Option<&Path>,
) -> String {
    let pid = claude_pid.map_or("unknown".to_string(), |p| p.to_string());
    let memory = mem.map_or("unknown".to_string(), |m| {
        format!("{} of {} GiB free", gib(m.avail_bytes), gib(m.total_bytes))
    });
    let Some(procs) = procs else {
        return format!(
            "T1833 capture: session {uuid} ended without exit code; claude pid={pid}; \
             memory {memory}; process list unavailable"
        );
    };
    let alive = claude_pid.map_or("unknown".to_string(), |p| {
        procs.iter().any(|x| x.pid == p).to_string()
    });
    let hosts = console_hosts_of(launcher_pid, procs)
        .iter()
        .map(|h| format!("{}:{}", h.name, h.pid))
        .collect::<Vec<_>>()
        .join(",");
    let children = claude_pid.map_or(0, |p| procs.iter().filter(|x| x.ppid == p).count());
    format!(
        "T1833 capture: session {uuid} ended without exit code; claude pid={pid} still_listed={alive} \
         children_listed={children}; launcher pid={launcher_pid} console_hosts=[{hosts}]; \
         memory {memory}; {} processes: {}; full list: {}",
        procs.len(),
        name_counts(procs, 12),
        list_file.map_or("not written".to_string(), |p| p.display().to_string())
    )
}

#[cfg(windows)]
pub(crate) fn processes() -> Option<Vec<Proc>> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    // SAFETY: a process snapshot handle, walked with a correctly sized entry and closed on every path.
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap.is_null() {
            return None;
        }
        let mut out = Vec::new();
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snap, &mut e) != 0;
        while ok {
            let len = e
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(e.szExeFile.len());
            out.push(Proc {
                pid: e.th32ProcessID,
                ppid: e.th32ParentProcessID,
                name: String::from_utf16_lossy(&e.szExeFile[..len]),
            });
            ok = Process32NextW(snap, &mut e) != 0;
        }
        CloseHandle(snap);
        Some(out)
    }
}

#[cfg(not(windows))]
pub(crate) fn processes() -> Option<Vec<Proc>> {
    let out = std::process::Command::new("ps")
        .args(["-axo", "pid=,ppid=,comm="])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(parse_ps(&String::from_utf8_lossy(&out.stdout)))
}

/// `ps -axo pid=,ppid=,comm=` output; lines that do not parse are skipped, never guessed.
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn parse_ps(text: &str) -> Vec<Proc> {
    text.lines()
        .filter_map(|l| {
            let mut it = l.split_whitespace();
            let pid = it.next()?.parse().ok()?;
            let ppid = it.next()?.parse().ok()?;
            let name: Vec<&str> = it.collect();
            if name.is_empty() {
                return None;
            }
            let full = name.join(" ");
            let base = full.rsplit('/').next().unwrap_or(&full).to_string();
            Some(Proc {
                pid,
                ppid,
                name: base,
            })
        })
        .collect()
}

#[cfg(windows)]
pub(crate) fn memory() -> Option<Memory> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    // SAFETY: a zeroed, correctly sized out-struct, as the API requires.
    unsafe {
        let mut m: MEMORYSTATUSEX = std::mem::zeroed();
        m.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut m) == 0 {
            return None;
        }
        Some(Memory {
            avail_bytes: m.ullAvailPhys,
            total_bytes: m.ullTotalPhys,
        })
    }
}

/// Not measured off Windows yet (the deaths were on Windows); `None` renders as "unknown".
#[cfg(not(windows))]
pub(crate) fn memory() -> Option<Memory> {
    None
}

/// Take the capture and log it. Called only on an exit with no exit code; never fails the caller.
pub(crate) fn capture(uuid: &str, claude_pid: Option<u32>, log_dir: Option<PathBuf>) {
    let launcher_pid = std::process::id();
    let mem = memory();
    let procs = processes();
    let list_file = match (&procs, log_dir) {
        (Some(list), Some(dir)) => {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let path = dir.join(format!("session-death-{stamp}-{uuid}.txt"));
            let body: String = list
                .iter()
                .map(|p| format!("{}\t{}\t{}\n", p.pid, p.ppid, p.name))
                .collect();
            std::fs::write(&path, format!("pid\tppid\tname\n{body}"))
                .ok()
                .map(|_| path)
        }
        _ => None,
    };
    log::warn!(
        "{}",
        format_capture(
            uuid,
            claude_pid,
            launcher_pid,
            mem,
            procs.as_deref(),
            list_file.as_deref()
        )
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, ppid: u32, name: &str) -> Proc {
        Proc {
            pid,
            ppid,
            name: name.into(),
        }
    }

    #[test]
    fn t1833_the_line_names_the_claude_pid_its_console_hosts_and_memory() {
        let procs = vec![
            p(100, 1, "claude-launcher.exe"),
            p(201, 100, "conhost.exe"),
            p(202, 100, "OpenConsole.exe"),
            p(203, 999, "conhost.exe"), // not the launcher's
            p(300, 100, "claude.exe"),
            p(301, 300, "bash.exe"),
        ];
        let mem = Memory {
            avail_bytes: 3 * 1024 * 1024 * 1024,
            total_bytes: 32 * 1024 * 1024 * 1024,
        };
        let line = format_capture(
            "e19f1496",
            Some(300),
            100,
            Some(mem),
            Some(&procs),
            Some(Path::new("/logs/x.txt")),
        );
        assert!(
            line.contains("claude pid=300 still_listed=true children_listed=1"),
            "{line}"
        );
        assert!(
            line.contains("console_hosts=[conhost.exe:201,OpenConsole.exe:202]"),
            "{line}"
        );
        assert!(
            !line.contains(":203"),
            "another process's console host is not ours: {line}"
        );
        assert!(line.contains("memory 3.0 of 32.0 GiB free"), "{line}");
        assert!(line.contains("6 processes"), "{line}");
        assert!(line.contains("/logs/x.txt"), "{line}");
    }

    #[test]
    fn t1833_a_gone_claude_reads_as_not_listed() {
        let procs = vec![p(100, 1, "claude-launcher.exe")];
        let line = format_capture("u", Some(300), 100, None, Some(&procs), None);
        assert!(line.contains("still_listed=false"), "{line}");
    }

    #[test]
    fn t1833_unknown_is_never_rendered_as_zero() {
        // Instrument honesty: a memory reading that was not taken must not read as "0 GiB free",
        // which would point at the memory-pressure hypothesis on no evidence.
        let line = format_capture("u", None, 100, None, None, None);
        assert!(line.contains("claude pid=unknown"), "{line}");
        assert!(line.contains("memory unknown"), "{line}");
        assert!(line.contains("process list unavailable"), "{line}");
        assert!(!line.contains("0.0"), "{line}");
    }

    #[test]
    fn t1833_name_counts_most_frequent_first() {
        let procs = vec![p(1, 0, "node.exe"), p(2, 0, "Node.exe"), p(3, 0, "claude.exe")];
        assert_eq!(name_counts(&procs, 5), "node.exe(2) claude.exe(1)");
    }

    #[test]
    fn t1833_ps_output_parses_and_skips_garbage() {
        let procs = parse_ps("  1     0 /sbin/launchd\n 42     1 /Applications/Claude Code/claude\nnope\n");
        assert_eq!(procs.len(), 2);
        assert_eq!(procs[1], p(42, 1, "claude"));
    }

    #[test]
    fn t1833_the_live_readers_answer_on_this_machine() {
        // Not a fixture: the real process table must contain this test process.
        let list = processes().expect("the process list is readable");
        assert!(list.iter().any(|x| x.pid == std::process::id()));
        #[cfg(windows)]
        {
            let m = memory().expect("GlobalMemoryStatusEx answers");
            assert!(m.total_bytes > 0 && m.avail_bytes <= m.total_bytes);
        }
    }
}
