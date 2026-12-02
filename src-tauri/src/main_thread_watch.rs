//! B506 (owner 2026-11-09: Mizar 0.1.88 froze and had to be killed; Windows logged AppHangB1 for
//! the launcher's own process, and the app log said nothing for the ten minutes before). A watcher
//! thread asks the main thread for a sign of life every 2 s (`run_on_main_thread`). When none comes
//! for 10 s the log says so at once, with how long; on Windows the process also writes a minidump
//! with every thread's stack next to the log (the newest three are kept), so the next freeze names
//! the code it stood in. When the main thread answers again, the log says after how long.
//!
//! Cost: one tiny closure on the main thread every 2 s. A machine that slept (the watcher's own
//! tick came late too) is not a freeze: the clock restarts.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

const PING_EVERY: Duration = Duration::from_secs(2);
/// No sign of life for this long = the main thread is blocked.
pub const BLOCKED_AFTER_MS: u64 = 10_000;
/// The watcher's own tick later than this = the process was suspended (sleep), not blocked.
const SUSPENDED_AFTER_MS: u64 = 7_000;
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
const KEEP_DUMPS: usize = 3;
/// B642: a ping the main thread answered this late goes into the flight recorder.
const SLOW_MAIN_MS: u64 = 200;

static LAST_PONG_MS: AtomicU64 = AtomicU64::new(0);

/// What one tick of the watcher concludes.
#[derive(Debug, PartialEq, Eq)]
pub enum Verdict {
    Fine,
    /// The process was suspended (the machine slept): forget the gap.
    Suspended,
    /// Newly blocked: no answer for this many ms.
    Blocked(u64),
    StillBlocked,
    /// Answering again after a block of about this many ms.
    Recovered(u64),
}

/// Pure: `now`, the last answer, the watcher's previous tick and the moment a block began.
pub fn judge(now: u64, last_pong: u64, last_tick: u64, blocked_since: Option<u64>) -> Verdict {
    if now.saturating_sub(last_tick) >= SUSPENDED_AFTER_MS {
        return Verdict::Suspended;
    }
    let lag = now.saturating_sub(last_pong);
    match (lag >= BLOCKED_AFTER_MS, blocked_since) {
        (true, None) => Verdict::Blocked(lag),
        (true, Some(_)) => Verdict::StillBlocked,
        (false, Some(since)) => Verdict::Recovered(last_pong.saturating_sub(since)),
        (false, None) => Verdict::Fine,
    }
}

/// What one tick does with the ping: the stall to note, the ping still waiting, whether to send one.
#[derive(Debug, PartialEq, Eq)]
pub struct PingStep {
    pub slow_ms: Option<u64>,
    pub in_flight: Option<u64>,
    pub send: bool,
}

/// B686: ONE ping in flight, timed from when it was sent. The first version sent a new ping every
/// tick and timed the answer from the newest one, so a 7 s stall read as at most ~2 s (measured on
/// his machine: IPC calls waited 7 s while "main-slow" said 1.5 s). Pure: the send time of the ping
/// in flight and the time of the last answer.
pub fn ping_step(in_flight: Option<u64>, answered: u64) -> PingStep {
    match in_flight {
        Some(sent) if answered < sent => PingStep {
            slow_ms: None,
            in_flight,
            send: false,
        },
        Some(sent) => {
            let waited = answered - sent;
            PingStep {
                slow_ms: (waited >= SLOW_MAIN_MS).then_some(waited),
                in_flight: None,
                send: true,
            }
        }
        None => PingStep {
            slow_ms: None,
            in_flight: None,
            send: true,
        },
    }
}

pub fn start(app: tauri::AppHandle, dump_dir: Option<PathBuf>) {
    let now = crate::now_epoch_ms();
    LAST_PONG_MS.store(now, Ordering::Relaxed);
    let spawned = std::thread::Builder::new()
        .name("main-thread-watch".into())
        .spawn(move || {
            let mut last_tick = crate::now_epoch_ms();
            let mut blocked_since: Option<u64> = None;
            let mut in_flight: Option<u64> = None;
            loop {
                std::thread::sleep(PING_EVERY);
                // B642: how long the ping waited for the main thread (a stall under 10 s too)
                let step = ping_step(in_flight, LAST_PONG_MS.load(Ordering::Relaxed));
                if let Some(ms) = step.slow_ms {
                    crate::flight_recorder::note("main-slow", serde_json::json!({ "ms": ms }));
                }
                in_flight = step.in_flight;
                if step.send {
                    in_flight = Some(crate::now_epoch_ms());
                    let _ = app.run_on_main_thread(|| {
                        LAST_PONG_MS.store(crate::now_epoch_ms(), Ordering::Relaxed);
                    });
                }
                let now = crate::now_epoch_ms();
                let pong = LAST_PONG_MS.load(Ordering::Relaxed);
                match judge(now, pong, last_tick, blocked_since) {
                    Verdict::Fine | Verdict::StillBlocked => {}
                    Verdict::Suspended => {
                        LAST_PONG_MS.store(now, Ordering::Relaxed);
                        blocked_since = None;
                        // a sleep is no stall: the ping in flight is not timed
                        in_flight = None;
                    }
                    Verdict::Blocked(lag) => {
                        blocked_since = Some(pong);
                        crate::flight_recorder::note("main-blocked", serde_json::json!({ "ms": lag }));
                        log::error!(
                            "B506: the main thread has not answered for {lag} ms - the window is frozen"
                        );
                        if let Some(dir) = &dump_dir {
                            match write_dump(dir) {
                                Ok(path) => log::error!("B506: the threads' stacks are in {path:?}"),
                                Err(e) => log::warn!("B506: no dump written: {e}"),
                            }
                        }
                    }
                    Verdict::Recovered(ms) => {
                        blocked_since = None;
                        crate::flight_recorder::note("main-recovered", serde_json::json!({ "ms": ms }));
                        log::warn!("B506: the main thread answers again after a block of about {ms} ms");
                        // B624: the history keeps it, and the window says once how long it froze
                        let stall = serde_json::json!({ "ms": ms, "doing": "the app's main thread (its stacks are in the log folder)" });
                        crate::view_history::note(&app, "stall", stall.clone());
                        use tauri::Emitter;
                        let _ = app.emit("view-stalled", stall);
                    }
                }
                last_tick = now;
            }
        });
    if let Err(e) = spawned {
        log::warn!("B506: the main-thread watcher did not start: {e}");
    }
}

/// The newest `keep` dumps stay; older `main-thread-hang-*.dmp` files go.
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
fn prune_dumps(dir: &Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut dumps: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("main-thread-hang-") && n.ends_with(".dmp"))
        })
        .collect();
    dumps.sort();
    let extra = dumps.len().saturating_sub(keep);
    for old in dumps.into_iter().take(extra) {
        let _ = std::fs::remove_file(old);
    }
}

#[cfg(windows)]
fn write_dump(dir: &Path) -> Result<PathBuf, String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Diagnostics::Debug::{MiniDumpWithThreadInfo, MiniDumpWriteDump};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetCurrentProcessId};
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let path = dir.join(format!("main-thread-hang-{stamp}.dmp"));
    let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    // SAFETY: the process and file handles are valid for the call; the optional pointers are null.
    let ok = unsafe {
        MiniDumpWriteDump(
            GetCurrentProcess(),
            GetCurrentProcessId(),
            file.as_raw_handle() as _,
            MiniDumpWithThreadInfo,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    drop(file);
    if ok == 0 {
        let _ = std::fs::remove_file(&path);
        return Err(format!(
            "MiniDumpWriteDump failed: {}",
            std::io::Error::last_os_error()
        ));
    }
    prune_dumps(dir, KEEP_DUMPS);
    Ok(path)
}

#[cfg(not(windows))]
fn write_dump(_dir: &Path) -> Result<PathBuf, String> {
    Err("a dump is written on Windows only".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b686_a_stall_longer_than_a_tick_is_timed_from_the_first_ping() {
        // sent at 10 s; the main thread is stuck: no answer at 12, 14, 16 s - no new ping, no note
        assert_eq!(
            ping_step(None, 9_000),
            PingStep {
                slow_ms: None,
                in_flight: None,
                send: true
            }
        );
        for _ in 0..3 {
            assert_eq!(
                ping_step(Some(10_000), 9_000),
                PingStep {
                    slow_ms: None,
                    in_flight: Some(10_000),
                    send: false
                }
            );
        }
        // it answers at 17 s: the note says 7 s, not the 1 s since the newest tick
        assert_eq!(
            ping_step(Some(10_000), 17_000),
            PingStep {
                slow_ms: Some(7_000),
                in_flight: None,
                send: true
            }
        );
    }

    #[test]
    fn b686_a_prompt_answer_is_not_noted() {
        assert_eq!(
            ping_step(Some(10_000), 10_050),
            PingStep {
                slow_ms: None,
                in_flight: None,
                send: true
            }
        );
    }

    #[test]
    fn b506_a_main_thread_that_answers_is_fine() {
        assert_eq!(judge(100_000, 99_000, 98_000, None), Verdict::Fine);
    }

    #[test]
    fn b506_no_answer_for_10_s_is_a_block_once_then_still_blocked() {
        assert_eq!(judge(100_000, 89_000, 98_000, None), Verdict::Blocked(11_000));
        assert_eq!(
            judge(102_000, 89_000, 100_000, Some(89_000)),
            Verdict::StillBlocked
        );
    }

    #[test]
    fn b506_an_answer_after_a_block_says_how_long_it_lasted() {
        assert_eq!(
            judge(130_000, 129_500, 128_000, Some(89_000)),
            Verdict::Recovered(40_500)
        );
    }

    #[test]
    fn b506_a_late_tick_of_the_watcher_itself_is_sleep_not_a_freeze() {
        // the machine slept 5 minutes: the watcher's own tick is as late as the answer
        assert_eq!(judge(400_000, 99_000, 98_000, None), Verdict::Suspended);
    }

    /// The freeze's evidence is real: this process writes a minidump (MDMP header, thread list).
    #[cfg(windows)]
    #[test]
    fn b506_a_dump_is_written_on_windows() {
        let dir = std::env::temp_dir().join(format!("b506-dump-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = write_dump(&dir).unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert!(
            bytes.starts_with(b"MDMP") && bytes.len() > 1024,
            "{} bytes",
            bytes.len()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn b506_only_the_newest_dumps_are_kept() {
        let dir = std::env::temp_dir().join(format!("b506-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for s in [
            "20261109-180000",
            "20261109-180100",
            "20261109-180200",
            "20261109-180300",
        ] {
            std::fs::write(dir.join(format!("main-thread-hang-{s}.dmp")), b"x").unwrap();
        }
        std::fs::write(dir.join("Mizar.log"), b"log").unwrap();
        prune_dumps(&dir, 3);
        let mut left: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(
            left,
            vec![
                "Mizar.log",
                "main-thread-hang-20261109-180100.dmp",
                "main-thread-hang-20261109-180200.dmp",
                "main-thread-hang-20261109-180300.dmp"
            ]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
