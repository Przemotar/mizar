//! B275: a dead webview must not leave a black window.
//!
//! When the machine ran out of commit memory, every WebView2 process of the app died; the window
//! stayed black for hours while the Rust process and the session hosts lived on, and nothing
//! noticed. This listens for the engine's process-failure event and recovers:
//!
//! - the page's renderer died: reload it (a reloaded page re-adopts the live sessions through the
//!   orphan rescue in `use-session-bridges.ts`);
//! - it dies again within [`RELOAD_WINDOW_MS`] of the last reload, or the reload call fails, or the
//!   browser process itself died (its controller is gone, a reload cannot work): stop, log it, put
//!   a plain inline page in the window when the webview can still draw one, and ask (main window
//!   only) whether to restart the app.
//!
//! B740 (report 2026-11-27-1335, the same class as above: the WebView2 dumps of 27.11 show an
//! out-of-memory exception 0xE0000008 failing an 80 KB allocation, then the browser process's own
//! CHECK): after a dead browser process the main window restarts the app by itself, at most once
//! per [`AUTO_RESTART_EVERY_MS`] (sessions in the session host live on and come back); a second one
//! inside that time asks, as before. Every failure logs the machine's free memory and commit.
//!
//! Platforms: Windows hooks WebView2's `ProcessFailed`. macOS: TODO - WKWebView reports a dead web
//! content process through its navigation delegate's `webViewWebContentProcessDidTerminate:`, but
//! wry owns that delegate and Tauri 2.10 / tauri-runtime-wry 2.10 do not pass wry's
//! `with_on_web_content_process_terminate_handler` through. Hooking it would mean replacing wry's
//! delegate (losing Tauri's navigation and page-load handling) or swizzling wry's class, so it is
//! left until the runtime exposes the handler; the decision logic below is shared and ready.
#![cfg_attr(not(windows), allow(dead_code))]

/// A second renderer death this soon after a reload means reloading does not help.
pub(crate) const RELOAD_WINDOW_MS: u64 = 60_000;

/// B740: a dead browser process restarts the app by itself at most this often; within it, ask.
pub(crate) const AUTO_RESTART_EVERY_MS: u64 = 10 * 60_000;

/// B740: restart without asking when the last restart by itself (ms epoch, from its file) is older
/// than [`AUTO_RESTART_EVERY_MS`] or there was none.
pub(crate) fn auto_restart_ok(last_auto_ms: Option<u64>, now_ms: u64) -> bool {
    last_auto_ms.map_or(true, |t| now_ms.saturating_sub(t) >= AUTO_RESTART_EVERY_MS)
}

const AUTO_RESTART_FILE: &str = "webview-auto-restart.txt";

fn last_auto_restart(dir: &std::path::Path) -> Option<u64> {
    std::fs::read_to_string(dir.join(AUTO_RESTART_FILE))
        .ok()?
        .trim()
        .parse()
        .ok()
}

/// B740: the machine's memory when a WebView2 process failed - the commit (RAM + page file) is what
/// ran out on 24.11 and 27.11. `None` off Windows or when the call fails.
#[cfg(windows)]
pub(crate) fn memory_note() -> Option<String> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    // SAFETY: a zeroed, correctly sized out-struct, as the API requires.
    unsafe {
        let mut m: MEMORYSTATUSEX = std::mem::zeroed();
        m.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut m) == 0 {
            return None;
        }
        Some(memory_text(
            m.ullAvailPhys,
            m.ullTotalPhys,
            m.ullAvailPageFile,
            m.ullTotalPageFile,
        ))
    }
}

#[cfg(not(windows))]
pub(crate) fn memory_note() -> Option<String> {
    None
}

/// `RAM free 1.2 of 31.8 GB, commit free 0.3 of 40.0 GB`.
pub(crate) fn memory_text(ram_free: u64, ram_total: u64, commit_free: u64, commit_total: u64) -> String {
    let gb = |b: u64| b as f64 / (1024.0 * 1024.0 * 1024.0);
    format!(
        "RAM free {:.1} of {:.1} GB, commit free {:.1} of {:.1} GB",
        gb(ram_free),
        gb(ram_total),
        gb(commit_free),
        gb(commit_total)
    )
}

/// Which part of the engine failed, reduced to what the recovery cares about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Failure {
    /// The page's own render process exited (the window shows nothing or a sad face).
    Renderer,
    /// The browser process exited: the webview's controller is dead, only a new one would draw.
    Browser,
    /// The renderer stopped answering. Not acted on: on a loaded machine it can come back, and a
    /// reload would throw away what the user had typed.
    Unresponsive,
    /// A helper died (GPU, utility, a subframe's renderer, ...): the engine restarts those itself.
    Helper,
}

/// What to do about one failure.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Recovery {
    /// Nothing: log it and go on.
    Ignore,
    /// Reload the page.
    Reload,
    /// Stop reloading: show the fallback and offer a restart.
    GiveUp,
}

/// One window's failure history.
#[derive(Debug, Default)]
pub(crate) struct CrashLog {
    last_reload_ms: Option<u64>,
    gave_up: bool,
}

impl CrashLog {
    /// The reload call itself failed: nothing more will be tried for this window.
    pub(crate) fn reload_failed(&mut self) {
        self.gave_up = true;
    }
}

/// Decide one failure. `now_ms` is any monotonic-enough millisecond clock (wall time is fine: a
/// clock step only shortens or lengthens one window).
pub(crate) fn decide(log: &mut CrashLog, failure: Failure, now_ms: u64) -> Recovery {
    if log.gave_up {
        // Already showing the fallback / asked once: never a second dialog or a reload loop.
        return Recovery::Ignore;
    }
    match failure {
        Failure::Unresponsive | Failure::Helper => Recovery::Ignore,
        Failure::Browser => {
            log.gave_up = true;
            Recovery::GiveUp
        }
        Failure::Renderer => {
            let recent = log
                .last_reload_ms
                .is_some_and(|t| now_ms.saturating_sub(t) < RELOAD_WINDOW_MS);
            if recent {
                log.gave_up = true;
                Recovery::GiveUp
            } else {
                log.last_reload_ms = Some(now_ms);
                Recovery::Reload
            }
        }
    }
}

/// WebView2's `COREWEBVIEW2_PROCESS_FAILED_KIND` (its numeric values, so the mapping is testable
/// off Windows).
pub(crate) fn failure_of_webview2_kind(kind: i32) -> Failure {
    match kind {
        0 => Failure::Browser,      // BROWSER_PROCESS_EXITED
        1 => Failure::Renderer,     // RENDER_PROCESS_EXITED (the main frame's)
        2 => Failure::Unresponsive, // RENDER_PROCESS_UNRESPONSIVE
        // 3 FRAME_RENDER_PROCESS_EXITED (a subframe: the page itself lives), 4 UTILITY, 5 SANDBOX
        // HELPER, 6 GPU, 7/8 PPAPI, 9 UNKNOWN: restarted by the engine or not ours to act on.
        _ => Failure::Helper,
    }
}

/// The page left in the window when reloading gave up: never black, no script, no remote content.
pub(crate) const FALLBACK_HTML: &str = r#"<!doctype html><html><head><meta charset="utf-8"><title>Mizar</title><style>
:root{color-scheme:dark light}
body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#16161a;color:#e8e8ea;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
@media (prefers-color-scheme: light){body{background:#f6f6f7;color:#1c1c20}}
main{max-width:30em;padding:24px;text-align:center}
h1{font-size:18px;font-weight:600;margin:0 0 8px}
p{margin:0;opacity:.75}
</style></head><body><main><h1>The view crashed</h1><p>The window's web view stopped and could not be reloaded. Restart Mizar to get it back.</p></main></body></html>"#;

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// B740: main window only, after a dead browser process: restart by itself when the last such
/// restart is old enough, else ask.
fn restart_or_ask(app: &tauri::AppHandle) {
    use tauri::Manager;
    let dir = app.path().app_data_dir().ok();
    let now = now_ms();
    if auto_restart_ok(dir.as_deref().and_then(last_auto_restart), now) {
        if let Some(d) = dir.as_deref() {
            let _ = std::fs::create_dir_all(d);
            if let Err(e) = std::fs::write(d.join(AUTO_RESTART_FILE), now.to_string()) {
                log::warn!("webview_recovery: could not stamp the restart: {e}");
            }
        }
        log::warn!("webview_recovery: the browser process died; restarting the app by itself");
        crate::control_token::restart_app(app);
    }
    offer_restart(app);
}

/// Main window only: the native question, since the page cannot ask anything any more.
fn offer_restart(app: &tauri::AppHandle) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    let handle = app.clone();
    app.dialog()
        .message(
            "The window's web view crashed and could not be recovered. Restart Mizar now?\n\n\
             Sessions running in the session host keep running and come back after the restart. \
             The restarted window offers to report this crash (nothing is sent unless you send it).",
        )
        .title("Mizar")
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Restart".into(),
            "Not now".into(),
        ))
        .show(move |restart| {
            if restart {
                log::warn!("webview_recovery: restarting the app after a dead webview");
                // B418: on the main thread `restart()` skips RunEvent::Exit, so clean up first.
                crate::control_token::restart_app(&handle);
            }
        });
}

/// Watch one window's webview and recover from its process failures.
#[cfg(windows)]
pub(crate) fn install(window: &tauri::WebviewWindow) {
    use std::sync::{Arc, Mutex};
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND;
    use webview2_com::ProcessFailedEventHandler;
    use windows::core::HSTRING;

    let label = window.label().to_string();
    let app = window.app_handle().clone();
    let crash_log = Arc::new(Mutex::new(CrashLog::default()));
    let result = window.with_webview(move |wv| unsafe {
        let Ok(core) = wv.controller().CoreWebView2() else {
            log::warn!("webview_recovery[{label}]: no CoreWebView2 - a crash is not watched");
            return;
        };
        let watched = label.clone();
        let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            let label = &watched;
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            let _ = args.ProcessFailedKind(&mut kind);
            let failure = failure_of_webview2_kind(kind.0);
            let mut crashes = crash_log.lock().unwrap_or_else(|p| p.into_inner());
            let mut action = decide(&mut crashes, failure, now_ms());
            let memory = memory_note();
            log::error!(
                "webview_recovery[{label}]: WebView2 process failed (kind {}, {failure:?}) -> {action:?}; {}",
                kind.0,
                memory.as_deref().unwrap_or("memory unknown")
            );
            if action == Recovery::Reload {
                match sender.as_ref().map(|s| s.Reload()) {
                    Some(Ok(())) => {}
                    other => {
                        log::error!("webview_recovery[{label}]: reload failed: {other:?}");
                        crashes.reload_failed();
                        action = Recovery::GiveUp;
                    }
                }
            }
            // B609: the page that comes back offers a prefilled report of this
            if matches!(action, Recovery::Reload | Recovery::GiveUp) {
                let what = if failure == Failure::Browser {
                    "browser"
                } else {
                    "renderer"
                };
                let done = if action == Recovery::Reload {
                    "reload"
                } else if failure == Failure::Browser && label == "main" {
                    "restart"
                } else {
                    "restart offered"
                };
                crate::crash_note::note(&app, what, done);
                crate::flight_recorder::note(
                    "webview-failed",
                    serde_json::json!({ "failure": what, "action": done, "memory": memory }),
                );
            }
            if action == Recovery::GiveUp {
                // The renderer case still has a live controller: leave a page, not black. After a
                // browser-process exit this fails, and the dialog is all that is left.
                if failure != Failure::Browser {
                    if let Some(s) = sender.as_ref() {
                        if let Err(e) = s.NavigateToString(&HSTRING::from(FALLBACK_HTML)) {
                            log::warn!("webview_recovery[{label}]: fallback page failed: {e}");
                        }
                    }
                }
                // The browser process is shared by every window: one restart (or question), from the
                // main one. B740: a dead browser process restarts by itself; a dead renderer asks.
                if label == "main" {
                    if failure == Failure::Browser {
                        restart_or_ask(&app);
                    } else {
                        offer_restart(&app);
                    }
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        if let Err(e) = core.add_ProcessFailed(&handler, &mut token) {
            log::warn!("webview_recovery[{label}]: add_ProcessFailed failed: {e}");
        }
    });
    if let Err(e) = result {
        log::warn!("webview_recovery: with_webview failed: {e}");
    }
}

/// macOS / Linux: not watched yet (see the module note).
#[cfg(not(windows))]
pub(crate) fn install(_window: &tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_first_renderer_death_reloads() {
        let mut log = CrashLog::default();
        assert_eq!(decide(&mut log, Failure::Renderer, 1_000), Recovery::Reload);
    }

    #[test]
    fn a_second_death_within_a_minute_gives_up_once() {
        let mut log = CrashLog::default();
        assert_eq!(decide(&mut log, Failure::Renderer, 1_000), Recovery::Reload);
        assert_eq!(decide(&mut log, Failure::Renderer, 59_999), Recovery::GiveUp);
        // Given up: no reload loop and no second dialog, whatever comes next.
        assert_eq!(decide(&mut log, Failure::Renderer, 500_000), Recovery::Ignore);
        assert_eq!(decide(&mut log, Failure::Browser, 600_000), Recovery::Ignore);
    }

    #[test]
    fn deaths_far_apart_each_reload() {
        let mut log = CrashLog::default();
        assert_eq!(decide(&mut log, Failure::Renderer, 0), Recovery::Reload);
        assert_eq!(
            decide(&mut log, Failure::Renderer, RELOAD_WINDOW_MS),
            Recovery::Reload
        );
        assert_eq!(
            decide(&mut log, Failure::Renderer, 3 * RELOAD_WINDOW_MS),
            Recovery::Reload
        );
    }

    #[test]
    fn a_dead_browser_process_gives_up_at_once() {
        // Its controller is gone: a reload cannot draw anything.
        let mut log = CrashLog::default();
        assert_eq!(decide(&mut log, Failure::Browser, 0), Recovery::GiveUp);
    }

    #[test]
    fn a_failed_reload_stops_everything() {
        let mut log = CrashLog::default();
        assert_eq!(decide(&mut log, Failure::Renderer, 0), Recovery::Reload);
        log.reload_failed();
        assert_eq!(
            decide(&mut log, Failure::Renderer, 10 * RELOAD_WINDOW_MS),
            Recovery::Ignore
        );
    }

    #[test]
    fn helpers_and_a_hang_are_left_alone() {
        let mut log = CrashLog::default();
        assert_eq!(decide(&mut log, Failure::Helper, 0), Recovery::Ignore);
        assert_eq!(decide(&mut log, Failure::Unresponsive, 1), Recovery::Ignore);
        // ... and do not count as a reload: the next renderer death still reloads.
        assert_eq!(decide(&mut log, Failure::Renderer, 2), Recovery::Reload);
    }

    #[test]
    fn b740_a_dead_browser_restarts_by_itself_once_per_ten_minutes() {
        assert!(auto_restart_ok(None, 5));
        assert!(!auto_restart_ok(Some(1_000), 1_000 + AUTO_RESTART_EVERY_MS - 1));
        assert!(auto_restart_ok(Some(1_000), 1_000 + AUTO_RESTART_EVERY_MS));
        // a clock stepped back is not a reason to loop
        assert!(!auto_restart_ok(Some(10_000), 5_000));
    }

    #[test]
    fn b740_the_memory_note_names_ram_and_commit() {
        let g = 1024u64 * 1024 * 1024;
        assert_eq!(
            memory_text(g + g / 5, 32 * g, g * 3 / 10, 40 * g),
            "RAM free 1.2 of 32.0 GB, commit free 0.3 of 40.0 GB"
        );
    }

    #[test]
    fn webview2_kinds_map_to_failures() {
        assert_eq!(failure_of_webview2_kind(0), Failure::Browser);
        assert_eq!(failure_of_webview2_kind(1), Failure::Renderer);
        assert_eq!(failure_of_webview2_kind(2), Failure::Unresponsive);
        for helper in [3, 4, 5, 6, 7, 8, 9, 42] {
            assert_eq!(failure_of_webview2_kind(helper), Failure::Helper);
        }
    }

    #[test]
    fn the_fallback_page_is_static() {
        assert!(!FALLBACK_HTML.contains("<script"));
        assert!(!FALLBACK_HTML.contains("http"));
        assert!(FALLBACK_HTML.contains("The view crashed"));
    }
}
