//! B642 (owner 2026-11-24: "continuous logging, profiling - but so it does not slow the app itself -
//! so you have data to analyse what slows, crashes, causes problems; only in the dev version"; his
//! pick: dev + his own copy). A flight recorder: one capped rolling file of what the app did.
//!
//! - Built in only where it is wanted: a debug build (`pnpm tauri dev`) and a release built with the
//!   `flight-recorder` Cargo feature (`pnpm build:exe`, his copy). A public installer is a release
//!   built without it: [`ENABLED`] is a compile-time `false` there and every entry point below
//!   returns at once - unless (B697) its user turned "Record performance on this computer" on in
//!   Settings, read at start ([`enabled`]); with that off no file is ever written.
//! - The file: `<app log dir>/flight-recorder.jsonl`, one JSON object a line (`t` ISO time, `k` the
//!   kind, then its fields). Past [`MAX_BYTES`] it becomes `flight-recorder.1.jsonl` (the one before
//!   is dropped): at most twice that on disk.
//! - What goes in: from the web view (`flight_notes`, a batch every 10 s: long tasks / long frames,
//!   slow IPC calls and per-command counts, pane open and ready times, its heap, its start), from here
//!   every [`SAMPLE_EVERY`] the process's memory and handles and the spawns made through the spawn
//!   helper since the last sample (B609), main-thread delays (B506's watcher), web view failures
//!   (webview_recovery, B624).
//! - Cost: a note is a channel send; one writer thread appends and flushes every 2 s; the sample is
//!   two system calls every 30 s.
//! - Report a problem carries the last [`REPORT_MINUTES`] minutes ([`tail_minutes`]).

use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Compiled in: a debug build, or a release with the `flight-recorder` feature (his `build:exe`).
pub const ENABLED: bool = cfg!(any(debug_assertions, feature = "flight-recorder"));

/// B697 (his question 28.11: may the public version record its own performance too, "safely, without
/// breaking the user's rules"; his yes 1.12 to the recommendation): a public build records only when its
/// user turned "Record performance on this computer" on in Settings - a marker file in the state folder,
/// read at start. The file stays on the user's disk; only a Report a problem the user writes carries
/// its last minutes. Off by default.
pub const OPT_IN_FILE: &str = "record-performance";
static OPTED_IN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn opt_in_file() -> Option<PathBuf> {
    crate::app_identity::state_dir().map(|d| d.join(OPT_IN_FILE))
}

/// Recording in this run: compiled in, or (B697) the user opted in before this start.
pub fn enabled() -> bool {
    ENABLED || OPTED_IN.load(Ordering::Relaxed)
}

/// B697: what Settings shows - built in (dev, his copy: always on, no switch) and the user's choice.
#[derive(serde::Serialize)]
pub struct RecordingState {
    built_in: bool,
    on: bool,
}

#[tauri::command(async)]
pub fn recording_get() -> RecordingState {
    RecordingState {
        built_in: ENABLED,
        on: ENABLED || opt_in_file().is_some_and(|f| f.is_file()),
    }
}

/// B697: turn recording on or off for the next start (the marker file written or removed).
#[tauri::command(async)]
pub fn recording_set(on: bool) -> Result<(), String> {
    set_opt_in(&opt_in_file().ok_or("no state folder for this launcher")?, on)
}

/// B697: the opt-in marker at `f`, written (on) or removed (off). Pure but for the file.
pub fn set_opt_in(f: &Path, on: bool) -> Result<(), String> {
    if on {
        if let Some(dir) = f.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
        }
        std::fs::write(f, "on").map_err(|e| format!("could not write {}: {e}", f.display()))
    } else {
        match std::fs::remove_file(f) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("could not remove {}: {e}", f.display())),
        }
    }
}
pub const FILE: &str = "flight-recorder.jsonl";
const OLD_FILE: &str = "flight-recorder.1.jsonl";
pub const MAX_BYTES: u64 = 4 * 1024 * 1024;
const SAMPLE_EVERY: Duration = Duration::from_secs(30);
const FLUSH_EVERY: Duration = Duration::from_secs(2);
/// What Report a problem attaches.
pub const REPORT_MINUTES: i64 = 5;
/// A web view batch larger than this is cut (a runaway page must not fill the disk).
const MAX_BATCH: usize = 500;

static TX: OnceLock<Mutex<Sender<String>>> = OnceLock::new();
static SPAWNS: AtomicU64 = AtomicU64::new(0);

/// One process started through the spawn helper (`silent_command`).
pub fn count_spawn() {
    if enabled() {
        SPAWNS.fetch_add(1, Ordering::Relaxed);
    }
}

/// The line for one note: `{"t":..,"k":kind, ..fields}` (fields that are not an object go under `v`).
pub fn line(kind: &str, fields: Value) -> String {
    let mut obj = serde_json::Map::new();
    obj.insert(
        "t".into(),
        json!(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
    );
    obj.insert("k".into(), json!(kind));
    match fields {
        Value::Object(m) => {
            for (k, v) in m {
                if k != "t" && k != "k" {
                    obj.insert(k, v);
                }
            }
        }
        Value::Null => {}
        other => {
            obj.insert("v".into(), other);
        }
    }
    Value::Object(obj).to_string()
}

/// Record one note (nothing when not compiled in, or before `start`).
pub fn note(kind: &str, fields: Value) {
    if !enabled() {
        return;
    }
    if let Some(tx) = TX.get() {
        if let Ok(tx) = tx.lock() {
            let _ = tx.send(line(kind, fields));
        }
    }
}

/// Append `lines` to `dir/FILE`, rolling it to `OLD_FILE` once it is past `max`.
pub fn append(dir: &Path, lines: &[String], max: u64) -> std::io::Result<()> {
    append_rolling(dir, FILE, OLD_FILE, lines, max)
}

/// The rolling JSONL writer, any file (B624's view history uses it in every build, not gated by
/// [`ENABLED`]): `lines` appended to `dir/file`, which becomes `dir/old` once past `max`.
pub fn append_rolling(dir: &Path, file: &str, old: &str, lines: &[String], max: u64) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join(file);
    if std::fs::metadata(&path).map(|m| m.len() >= max).unwrap_or(false) {
        let _ = std::fs::remove_file(dir.join(old));
        std::fs::rename(&path, dir.join(old))?;
    }
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)?;
    let mut buf = String::new();
    for l in lines {
        buf.push_str(l);
        buf.push('\n');
    }
    f.write_all(buf.as_bytes())
}

/// The lines of the last `minutes` (read from the last 512 KB; lines without a time skipped).
pub fn tail_minutes(dir: &Path, minutes: i64) -> Vec<String> {
    let from = chrono::Utc::now() - chrono::Duration::minutes(minutes);
    recent_lines(dir, 512 * 1024)
        .into_iter()
        .filter(|l| {
            serde_json::from_str::<Value>(l)
                .ok()
                .and_then(|v| line_time(&v))
                .is_some_and(|t| t >= from)
        })
        .collect()
}

/// A parsed line's own time (`t`), None for a line without one (I0056: the one reader of it).
pub fn line_time(v: &Value) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    chrono::DateTime::parse_from_rfc3339(v["t"].as_str()?).ok()
}

/// The newest lines, at most `max` bytes of them, oldest first: the current file's tail, and the
/// rolled file's tail before it when the current one is shorter (B691.2: just after a roll the last
/// minutes are split between the two). A line cut by the byte limit is dropped.
pub fn recent_lines(dir: &Path, max: u64) -> Vec<String> {
    if !enabled() {
        return Vec::new();
    }
    let current = tail_text(&dir.join(FILE), max);
    let left = max.saturating_sub(current.len() as u64);
    let older = if left > 0 {
        tail_text(&dir.join(OLD_FILE), left)
    } else {
        String::new()
    };
    older.lines().chain(current.lines()).map(str::to_string).collect()
}

/// The last `max` bytes of a file from a whole line on ("" when it cannot be read).
fn tail_text(path: &Path, max: u64) -> String {
    let Ok(mut f) = std::fs::File::open(path) else {
        return String::new();
    };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(max);
    let mut buf = Vec::new();
    if f.seek(SeekFrom::Start(start)).is_err() || f.read_to_end(&mut buf).is_err() {
        return String::new();
    }
    let text = String::from_utf8_lossy(&buf);
    match (start > 0, text.find('\n')) {
        (true, Some(nl)) => text[nl + 1..].to_string(),
        (true, None) => String::new(),
        (false, _) => text.into_owned(),
    }
}

/// The process's own memory and handles (Windows; elsewhere the web view's heap says enough).
#[cfg(windows)]
fn process_sample() -> Value {
    use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessHandleCount};
    // SAFETY: this process's own pseudo-handle; out-structs of the sizes passed.
    unsafe {
        let h = GetCurrentProcess();
        let mut c: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
        c.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let mem = (K32GetProcessMemoryInfo(h, &mut c, c.cb) != 0).then_some(c.WorkingSetSize as u64 / 1024);
        let mut handles = 0u32;
        let handles = (GetProcessHandleCount(h, &mut handles) != 0).then_some(handles);
        json!({ "working_set_kb": mem, "pagefile_kb": (c.PagefileUsage as u64 / 1024), "handles": handles })
    }
}

#[cfg(not(windows))]
fn process_sample() -> Value {
    json!({})
}

/// B750 (B684 part 2, the user 28.11: Mizar's footprint on the machine): `root` and every process
/// under it in a (pid, ppid) list - the app, its session hosts, Claude Code and what they start. A
/// pid that is its own parent (pid 0 on Windows) is not walked twice. Pure.
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
pub(crate) fn tree_of(procs: &[(u32, u32)], root: u32) -> Vec<u32> {
    let mut out = vec![root];
    let mut i = 0;
    while i < out.len() {
        let parent = out[i];
        for &(pid, ppid) in procs {
            if ppid == parent && pid != parent && !out.contains(&pid) {
                out.push(pid);
            }
        }
        i += 1;
    }
    out
}

/// B750: CPU % of the whole machine between two readings of a tree's summed CPU time (100 ns
/// units, as Windows gives it), `wall_ms` apart, on `cpus` logical processors. A tree whose CPU
/// total went down (a child ended with its time) reads 0, never negative. Pure.
pub(crate) fn cpu_percent(before_100ns: u64, now_100ns: u64, wall_ms: u64, cpus: u32) -> f64 {
    if wall_ms == 0 || cpus == 0 {
        return 0.0;
    }
    let used_ms = now_100ns.saturating_sub(before_100ns) as f64 / 10_000.0;
    (used_ms / (wall_ms as f64 * cpus as f64) * 1000.0).round() / 10.0
}

/// B750: the summed user + kernel CPU time (100 ns) of this process's tree and its size. Windows.
#[cfg(windows)]
fn tree_cpu_100ns() -> Option<(u64, usize)> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME};
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    let procs = crate::death_capture::processes()?;
    let pairs: Vec<(u32, u32)> = procs.iter().map(|p| (p.pid, p.ppid)).collect();
    let tree = tree_of(&pairs, std::process::id());
    let ft = |f: FILETIME| ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64;
    let mut total = 0u64;
    for pid in &tree {
        // SAFETY: a query-only handle, closed on every path; out-structs of the right type.
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, *pid);
            if h.is_null() {
                continue;
            }
            let (mut c, mut e, mut k, mut u): (FILETIME, FILETIME, FILETIME, FILETIME) = std::mem::zeroed();
            if GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) != 0 {
                total += ft(k) + ft(u);
            }
            CloseHandle(h);
        }
    }
    Some((total, tree.len()))
}

#[cfg(not(windows))]
fn tree_cpu_100ns() -> Option<(u64, usize)> {
    None
}

/// Start the writer (and the 30 s sample) for this app's log folder. Nothing when not compiled in.
pub fn start(dir: Option<PathBuf>) {
    if !ENABLED {
        // B697: a public build records only on its user's opt-in, read once here
        OPTED_IN.store(opt_in_file().is_some_and(|f| f.is_file()), Ordering::Relaxed);
    }
    if !enabled() {
        return;
    }
    let Some(dir) = dir else { return };
    let (tx, rx) = channel::<String>();
    if TX.set(Mutex::new(tx)).is_err() {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("flight-recorder".into())
        .spawn(move || {
            let mut pending: Vec<String> = Vec::new();
            let mut last_flush = Instant::now();
            let mut last_sample = Instant::now();
            let mut spawns_seen = SPAWNS.load(Ordering::Relaxed);
            // B750: the tree's CPU since the last sample (the first sample has none yet)
            let cpus = std::thread::available_parallelism()
                .map(|n| n.get() as u32)
                .unwrap_or(1);
            let mut cpu_seen = tree_cpu_100ns().map(|(t, _)| (t, Instant::now()));
            loop {
                match rx.recv_timeout(FLUSH_EVERY) {
                    Ok(l) => pending.push(l),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
                if last_sample.elapsed() >= SAMPLE_EVERY {
                    last_sample = Instant::now();
                    let spawns = SPAWNS.load(Ordering::Relaxed);
                    let mut fields = process_sample();
                    fields["spawns"] = json!(spawns - spawns_seen);
                    fields["every_s"] = json!(SAMPLE_EVERY.as_secs());
                    if let Some((now_100ns, procs)) = tree_cpu_100ns() {
                        if let Some((before, at)) = cpu_seen {
                            let wall = at.elapsed().as_millis() as u64;
                            fields["tree_cpu_pct"] = json!(cpu_percent(before, now_100ns, wall, cpus));
                        }
                        fields["tree_procs"] = json!(procs);
                        cpu_seen = Some((now_100ns, Instant::now()));
                    }
                    spawns_seen = spawns;
                    pending.push(line("proc", fields));
                }
                if !pending.is_empty() && last_flush.elapsed() >= FLUSH_EVERY {
                    last_flush = Instant::now();
                    if let Err(e) = append(&dir, &pending, MAX_BYTES) {
                        log::warn!("flight_recorder: could not write: {e}");
                    }
                    pending.clear();
                }
            }
        });
    if let Err(e) = spawned {
        log::warn!("flight_recorder: did not start: {e}");
    }
    note("app-start", json!({ "version": env!("CARGO_PKG_VERSION") }));
}

/// The web view's batch (each an object with its own `k`). Nothing when not compiled in.
#[tauri::command]
pub async fn flight_notes(notes: Vec<Value>) -> Result<(), String> {
    if !enabled() {
        return Ok(());
    }
    for n in notes.into_iter().take(MAX_BATCH) {
        let kind = n["k"].as_str().unwrap_or("web").to_string();
        note(&kind, n);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn b750_the_tree_is_the_app_and_everything_under_it() {
        // app 10 -> host 11 -> claude 12 -> git 13; host 14 -> claude 15; a stranger 20 under 1
        let procs = [
            (10, 1),
            (11, 10),
            (12, 11),
            (13, 12),
            (14, 10),
            (15, 14),
            (20, 1),
            (0, 0),
        ];
        let mut t = super::tree_of(&procs, 10);
        t.sort_unstable();
        assert_eq!(t, vec![10, 11, 12, 13, 14, 15]);
        assert_eq!(super::tree_of(&procs, 99), vec![99]);
    }

    #[test]
    fn b750_cpu_percent_of_the_machine() {
        // 3 s of CPU in 30 s on 10 processors = 1 %
        assert_eq!(super::cpu_percent(0, 30_000_000, 30_000, 10), 1.0);
        // a child that ended took its time with it: never negative
        assert_eq!(super::cpu_percent(50, 10, 30_000, 10), 0.0);
        assert_eq!(super::cpu_percent(0, 10, 0, 10), 0.0);
    }

    use super::*;

    fn dir(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("b642-{name}-{}", uuid::Uuid::new_v4()))
    }

    /// E21: the recorder exists exactly where it is wanted: a debug build or the feature (his
    /// build:exe); a release without the feature (a public installer) has none.
    #[test]
    fn e21_the_recorder_is_compiled_in_only_for_dev_and_his_copy() {
        assert_eq!(
            ENABLED,
            cfg!(debug_assertions) || cfg!(feature = "flight-recorder")
        );
    }

    /// E21: the file rolls past its cap (at most two files), and the report takes the last minutes.
    #[test]
    fn e21_the_file_rolls_at_its_cap_and_the_report_reads_the_last_minutes() {
        let d = dir("roll");
        let old = r#"{"t":"2020-01-01T00:00:00.000Z","k":"proc"}"#.to_string();
        append(&d, &[old.clone(), old], 10).unwrap();
        let fresh = line("longtask", json!({ "ms": 180 }));
        append(&d, std::slice::from_ref(&fresh), 10).unwrap();
        assert!(d.join(OLD_FILE).exists());
        assert_eq!(
            std::fs::read_to_string(d.join(FILE)).unwrap(),
            format!("{fresh}\n")
        );
        if ENABLED {
            assert_eq!(tail_minutes(&d, 5), vec![fresh]);
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// B697: a public build records only on its user's opt-in - the marker file written and removed,
    /// and the compiled-in constant unchanged (a dev build and his copy record anyway).
    #[test]
    fn b697_the_opt_in_marker_is_written_and_removed() {
        let d = dir("optin");
        let f = d.join(OPT_IN_FILE);
        set_opt_in(&f, true).unwrap();
        assert!(f.is_file());
        set_opt_in(&f, true).unwrap();
        set_opt_in(&f, false).unwrap();
        assert!(!f.exists());
        set_opt_in(&f, false).unwrap(); // off twice is fine
        assert!(enabled() || !ENABLED, "compiled in means enabled");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_line_keeps_its_own_time_and_kind() {
        let l: Value =
            serde_json::from_str(&line("ipc", json!({ "k": "x", "t": "x", "cmd": "a", "ms": 3 }))).unwrap();
        assert_eq!(
            (l["k"].as_str(), l["cmd"].as_str(), l["ms"].as_i64()),
            (Some("ipc"), Some("a"), Some(3))
        );
        assert_ne!(l["t"], "x");
    }
}
