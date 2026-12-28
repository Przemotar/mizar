use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

// T320: auth_check (`claude auth status`)
mod app_identity; // B340: the home-folder state and tmux socket, keyed by the app identifier.
mod app_log; // T1805 (s848): the previous run's log survives a restart; frontend crashes land in it.
mod app_menu; // B333: the macOS app menu without ⌘W / ⌘M, so the page gets those keys.
mod atomic_write; // T1856 row 3 (s850): temp + fsync + rename for every file the user owns.
mod auth;
mod aux_window; // B691/B686: the auxiliary windows, built with the main window's browser arguments.
mod background_window; // T1900 (s853): the audit instance's window never steals focus.
#[cfg(test)]
mod build_identifier; // B340: build.rs's identifier resolution, compiled here for its tests.
mod cc_capabilities_manifest; // GENERATED: the include_str! path of the versioned CC manifest.
mod cc_default_guard; // B255: puts CC's user-wide model / effort default back after a launcher /model or /effort.
mod cc_default_prompt; // B22: Claude Code's default system prompt, kept per version
mod cc_probe; // B611: the headless `initialize` probe (the real `/` list per folder), no model request
mod cc_recent_folders; // B627: the folders Claude Code worked in recently, offered on the first run.
mod cc_slash_lists; // GENERATED: Claude Code's own `/` list per version (scripts/cc-slash-commands.mjs).
mod cc_update; // B627: the installed vs the newest Claude Code, and `claude update` on a click.
mod cdp_switch; // B380: MIZAR_CDP_PORT opens the window's DevTools protocol port for one run (Windows).
pub mod console_size; // B571 part 2 / B586: a child's console-resize request, put back on the viewer's grid (host and direct reader).
pub mod host_client; // T1819 H3 (s849): the launcher's client of the Windows session host.
pub mod host_protocol;
mod newer_copy; // B933: a newer copy of the app on the disk.
mod observability;
#[cfg(test)]
mod scenario_replay_tests; // B626: scenario recordings through the PTY tail and the Rust screen model. // T1819 H1 (s849): the Windows session host wire protocol (pure; the host bin uses it).

// B94: the terminal's half of OSC 7501 (pure; the PTY reader and, B620, the session host answer the query with it).
pub mod program_status;
// B619 + B620: one status source for the sidebar's sessions (claude agents --json, the registry as the fallback).
mod cc_status;
// T611: off-`-p` PTY transport — transcript emit-filter + incremental tailer + ANSI strip
pub mod pty_transcript;
// s276: model / CLI-arg resolution (pure).
mod model;
// T1810: the installed Claude Code's model catalog, read at runtime.
mod model_catalog;
// s276: path / binary resolution (pure).
mod path;
mod perf; // s839 obs 14: the debug perf HUD's per-process CPU/RSS sampler + snapshot writer.
mod profiler; // B691.2: the profiler window's snapshot (the process tree + the recorder's last minutes).
use path::{convert_msys_path, resolve_claude_path};
// s276: agent config loading.
mod agents;
mod bash_reads; // s841 point 7: the files a Bash command reads (obs 19)
mod projects; // T223: Add-Project UX backend (detect/add/remove/update — full-path in generate_handler!)
              // git status / diff, registered full-path in generate_handler!: a `use` imports the fn, not its `__cmd__` macro.
mod git_cmds;
// s836 point H: `git diff -- <file>` for a file a Bash command wrote.
mod git_diff;
mod git_filters;
// B144: Add project from GitHub - gh state, repository list, local clones by origin, clone with progress.
mod github_clone;
mod repo_view;
mod request_log; // B209: what Claude Code sent per request (its api-request records) for the Context panel.
                 // cross-pane session search (full-path in generate_handler!).
mod ccstate;
mod changes_unseen; // B608: what the Changes list does not see (files git shows changed since).
mod child_errors; // B609: no Windows error dialog from a process Mizar starts.
mod claude_install;
#[cfg(any(windows, test))]
mod claude_shim;
pub mod context_ledger; // T1838 SPEC v2 (s853): the Context panel's per-request ledger.
mod control; // s790: argv control channel replacing the localhost HTTP server
mod control_token; // s839: per-launch token + no-browser-origin gate on /orchestrator/* and /ui/*
mod crash_note; // B609: after a dead view, a prefilled Report a problem.
mod death_capture; // T1833 (s849): evidence when a session ends without an exit code
mod diagnostics;
mod drop_paths; // R19: paths of files dropped from Explorer, through WebView2 (Windows)
mod file_prune; // B696: pasted images and mod logs a week old are dropped.
mod files;
mod first_run;
mod flight_recorder; // B642: a capped rolling file of what the app did (dev + his build:exe copy).
mod folder_trust; // B900: did the user trust this folder in Claude Code?
mod hooks;
mod identifier_migration; // B279: the old identifier's folders are copied to the new one at start-up.
mod idle_exit; // B378: the screen check before `/exit` is typed into an idle background session.
mod login_env;
mod machine_usage; // B452: every Claude Code session's API-call usage on the machine, for the spend rate.
mod main_thread_watch; // B506
mod mcp; // B632: Claude Code's MCP servers through its own `claude mcp list / get / add / remove`.
mod mizar_mod; // B618: Mizar's own Claude Code mod (--plugin-dir): the permission prompt, the turn's end.
mod navigation; // B273 (audit 5): every window stays on the app's origin; web links open in the browser.
mod net_allow; // B612: the hosts Mizar may contact, checked by both callers and the tests
mod occupancy; // T1411 (s702): live-session guard — never spawn into a checkout someone is using.
mod open_default; // T1848: the file preview's "Open in default app".
mod path_command; // O0067: Settings > Interface "Add the mizar command to PATH" (off by default).
mod previous_instance; // B590 review: a launch of the renamed app goes to a running older identity first.
mod projects_root; // T1843: the per-identity projects root (replaced ~/.lab/repo-root).
mod pty;
mod quota;
mod rebuild; // T1742 (s830): the mac/linux half of that — streamed build + a pure install plan.
pub mod release_update; // T1843 installer card 2: the signed-release update channel (tauri-plugin-updater).
mod report; // T1847: the Report action - screenshot + words + session context into a folder.
mod report_shots; // B607: a report's several screenshots, held by the dialog's id.
mod resume;
pub mod screen_model; // B411 stage 2a: the Rust screen model fed by the PTY reader, shadow mode (LC_SCREEN_MODEL).
mod search;
mod self_update; // T1770 F14: the detached relaunch after the in-app rebuild.
mod session_artifacts; // B158: a session's artifacts and plan, read from its transcript; the local-page preview.
mod session_changes; // B430: what this session changed (the Changes view), from Claude Code's /rewind backups.
mod session_liveness; // L12 (s844): is this session already running elsewhere (tmux / a live pid)?
mod sessions;
mod shared_follow; // B610: a session another window holds stays live in the pane.
mod slash;
mod spawn_policy; // B419 (4): no skipped permissions from outside without the setting; token deny rules.
mod status_api; // B138: read-only session status for other local apps + mizar://focus/<slot>.
mod statusline_feed; // B297: the readings the shim stores, parsed, listed and pushed to the UI.
mod statusline_global; // B767 / D0081: usage from every session - Mizar in front of the user's statusLine (opt-in).
mod statusline_shim; // T1775 (s847): the 5h/7d figures come from Claude Code's own statusline.
pub mod subagent;
pub mod subagent_context; // T1888 (s852): Debug usage + Context panel for a subagent.
mod system_prompts; // owner 2026-10-01: the system prompt chip's files - prompts/system-prompts/** + saved ones.
mod system_terminal; // B909: the user's own terminal, opened with one command (the installer, a session)
mod tmux_host; // T1753 (s839): the detached tmux PTY host — sessions survive the launcher closing. // s813-batch: live token usage for dispatched subagents (Active-subagents strip)
mod traffic_lights; // B154 / B155: the macOS traffic lights, re-applied after the events that reset them.
mod transcript_follow; // B483: a pane follows the conversation its Claude Code process holds (/clear = new id).
mod transcript_records; // B208: the request records Claude Code 2.1.300 writes into transcripts.
mod ui_driver; // T1751 (s832): the in-app UI driver channel — audits drive the DOM, not the mouse.
mod unoccluded; // B329: the macOS audit twin keeps rendering while covered (driver armed only).
mod update_outcome; // B614: a failed update apply is reported at the next start
mod view_history; // B624: the view's start / ready / crash / freeze history, every build.
mod wakeup; // T1889 (s852): a session's scheduled wakeup, from its transcript.
mod webview_recovery; // B275: a dead webview reloads, or says so - never a black window.
mod window_fill; // B350: macOS 'Open the window filling the screen' - the visible frame at launch, not full screen.
mod window_icon; // B204: crisp window icons on Windows, loaded per DPI from the exe's ICO. // what the user's login shell knows and an app opened from Finder does not.
pub use login_env::{print as print_env, PRINT_FLAG as PRINT_ENV_FLAG};
mod window_state; // B762: the window opens as it was left and shows on its first frame.
mod worktree; // s804: READ-ONLY view of Claude Code's own config (permissions/hooks/MCP/skills).

mod types; // B412 (3): the shared types, re-exported
pub use types::*;

mod external_workspace; // B751: an external lane's folder (e.g. `bare`), created on first launch
pub(crate) use external_workspace::ensure_external_workspace;

// ---------------------------------------------------------------------------
// Git status via `git status --porcelain=v1`, scoped to the agent's working dir.
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct GitStatusEntry {
    /// Relative path, forward-slash normalized, relative to the agent root.
    pub path: String,
    /// Single-letter status code: M A D R C U ? (XY collapsed; branch/rename
    /// nuance left to the frontend to interpret).
    pub status: String,
    /// True when the file is untracked.
    pub untracked: bool,
    /// True when the entry reflects a staged change.
    pub staged: bool,
}

#[derive(Debug, Serialize)]
pub struct GitStatusReport {
    pub branch: Option<String>,
    pub clean: bool,
    pub entries: Vec<GitStatusEntry>,
}

/// A std::process::Command with no console window on Windows (CREATE_NO_WINDOW): the periodic git
/// polls flashed one (T300).
pub(crate) fn silent_command(program: &str) -> std::process::Command {
    // s829: `mut` only for the Windows branch.
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut cmd = std::process::Command::new(program);
    flight_recorder::count_spawn(); // B642 / B609: spawns per sample
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    // opened from Finder: what the user's shell sets, as when Mizar is opened from a terminal
    login_env::give(&mut cmd);
    cmd
}

/// B273: the `-c` overrides every launcher git call carries. git runs by itself in folders the user
/// added (status polls, `ls-files`, the repo view); a downloaded repository's own `.git/config` must
/// not be able to start a program through `core.fsmonitor`.
pub(crate) const GIT_SAFE_ARGS: [&str; 2] = ["-c", "core.fsmonitor=false"];

/// `git` with [`GIT_SAFE_ARGS`] first, windowless on Windows ([`silent_command`]).
pub(crate) fn git_command() -> std::process::Command {
    let mut cmd = silent_command(github_clone::git_program()); // B778: never the Xcode shim alone
    cmd.args(GIT_SAFE_ARGS);
    cmd
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// s836 point A: epoch milliseconds, the same clock as the PTY's last-output stamp.
pub(crate) fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// The one way the main window comes forward; false with no main window. Main thread only (the
/// single-instance callback in `run` says why).
pub(crate) fn raise_main_window(app: &tauri::AppHandle) -> bool {
    use tauri::Manager;
    let win = app.get_webview_window("main");
    if let Some(w) = &win {
        raise_window(w);
    }
    win.is_some()
}

/// B691: the one place a window is raised by hand (I0023): unminimized, shown, focused.
pub(crate) fn raise_window(w: &tauri::WebviewWindow) {
    let _ = (w.unminimize(), w.show(), w.set_focus());
}

pub(crate) fn chrono_now_rfc3339() -> String {
    // RFC-3339: the frontend parses `spawned_at` with Date.parse; the old `epoch:<secs>` gave NaN.
    chrono::Utc::now().to_rfc3339()
}

// ---------------------------------------------------------------------------
// The local HTTP server (`hooks.rs`): tiny_http on 127.0.0.1:HOOK_PORT (loopback only), carrying
// /orchestrator/*, /api/* and /ui/*. B264: the Claude Code permission hook it once served is gone.
// ---------------------------------------------------------------------------

/// Loopback port of the local server; not the Vite dev port (1435), so both can run.
pub const HOOK_PORT: u16 = 1436;

/// s836 point 16: how many ports past [`HOOK_PORT`] a second instance (a worktree build, an audit
/// instance) may try; with one fixed port it lost its hook server, `/orchestrator/*` and `/ui/*`.
pub const HOOK_PORT_SCAN: u16 = 10;

/// The hook server's port: `LC_HOOK_PORT` if set, else the constant. An invalid value falls back.
pub fn hook_port_from_env(raw: Option<&str>) -> u16 {
    match raw.map(str::trim) {
        Some(v) if !v.is_empty() => match v.parse::<u16>() {
            Ok(p) if p > 0 => p,
            _ => {
                log::warn!("LC_HOOK_PORT={v:?} is not a usable port - falling back to {HOOK_PORT}");
                HOOK_PORT
            }
        },
        _ => HOOK_PORT,
    }
}

// ---------------------------------------------------------------------------
// T302a: directory-based git ops (a working_dir, not an agent_id), for any pane's own cwd.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitStatusDir {
    pub branch: String,
    pub modified: usize,
    pub added: usize,
    pub is_worktree: bool,
}

// B643 part 2: lib.rs's tests live in lib_tests.rs. `run()` (the Tauri entry point) stays at the
// bottom of the file.
#[allow(clippy::items_after_test_module)]
#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;

// T254: allocate a hidden console for the process, so spawned children (claude.exe and its
// git / node / ripgrep helpers) inherit it instead of each flashing a visible console window.
// AllocConsole shows a window for ~50 ms before SW_HIDE: once at startup, instead of on every spawn.
#[cfg(windows)]
fn hide_inherited_console() {
    use std::ffi::c_void;
    extern "system" {
        fn AllocConsole() -> i32;
        fn GetConsoleWindow() -> *mut c_void;
        fn ShowWindow(hwnd: *mut c_void, cmd: i32) -> i32;
    }
    const SW_HIDE: i32 = 0;
    unsafe {
        if AllocConsole() != 0 {
            let hwnd = GetConsoleWindow();
            if !hwnd.is_null() {
                ShowWindow(hwnd, SW_HIDE);
            }
        }
    }
}

/// T1775: the flag `main` looks for before it boots Tauri (`<exe> --statusline-shim <uuid>`).
pub const SHIM_FLAG: &str = statusline_shim::SHIM_FLAG;

/// B590 (security second pass): does this process argv carry an app link (`mizar:` / `coorbit:`)?
/// `main` handles the statusline-shim flag before Tauri starts, so it asks this first: a link
/// launch never runs the shim (B419: a link may only focus a pane).
pub use control::argv_carries_app_link;

/// T1775: run as Claude Code's statusLine command and exit: tee its `rate_limits`, then run the
/// user's own statusLine with the same stdin.
pub fn run_statusline_shim(session_uuid: &str) {
    statusline_shim::run_shim(session_uuid);
}

/// B767: `<exe> --statusline-global [--echo]`, the step in front of the user's statusLine; true = it ran.
pub use statusline_global::{before_uninstall, run_from_args as run_statusline_global, UNINSTALL_FLAG};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(windows)]
    hide_inherited_console();
    // B609: before anything spawns, so every child inherits it
    child_errors::quiet_child_errors();
    // T616: thread panics go to the log; a silent responder-thread death stalls the PTY.
    {
        let prev = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            log::error!("THREAD PANIC: {info}");
            prev(info);
        }));
    }
    let mut context = tauri::generate_context!();
    // B340: before anything reads home-folder state or the tmux socket.
    app_identity::adopt_runtime_identifier(&context.config().identifier);
    let background_mode = background_window::apply_from_env(&mut context);
    login_env::start();
    cdp_switch::apply_from_env();
    // B279: before any plugin (the logger opens a file in the log dir) and before Tauri creates the
    // main window (the WebView creates its data folder): the old identifier's folders, copied once.
    // B590 review: a running older identity (Coorbit) takes this launch before anything is copied.
    if let Some(prev) = identifier_migration::old_identifiers_for(&context.config().identifier).first() {
        if previous_instance::hand_over(prev) {
            std::process::exit(0);
        }
    }
    identifier_migration::run_at_startup(&context.config().identifier);
    let builder = tauri::Builder::default();
    // B333: Tauri's default macOS menu bound ⌘W / ⌘M (Close Window quit the app with its sessions).
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(app_menu::build)
        .on_menu_event(|app, event| app_menu::on_event(app, event.id().as_ref()));
    builder
        // T1805: registered first - it moves the previous run's log aside before the logger opens it.
        .plugin(app_log::rotate_plugin())
        .plugin(
            tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                // The default (KeepOne, 40 KB) deleted the file at the cap, mid-run and at startup.
                .max_file_size(app_log::MAX_LOG_BYTES)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(app_log::KEEP_RUNS))
                // T1822 B2 row 8: local time with the offset in the line, not bare UTC.
                .format(|out, message, record| {
                    out.finish(format_args!(
                        "{}[{}][{}] {}",
                        app_log::log_line_prefix(&chrono::Local::now()),
                        record.target(),
                        record.level(),
                        message
                    ))
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(release_update::plugin())
        // s790: the control channel - a second launch hands its argv over an OS-scoped pipe, no
        // listening port. The callback runs off the main thread and must not touch a window inline
        // (MEASURED: it hard-aborted the surviving instance on Windows); `control::dispatch` moves it.
        .plugin(tauri_plugin_single_instance::init(
            |app: &tauri::AppHandle, argv, _cwd| {
                match control::parse_argv(&argv) {
                    Some(cmd) => {
                        log::info!("second launch carried a control command: {cmd:?}");
                        control::dispatch(app, cmd);
                    }
                    None => {
                        // A plain second launch = "show me the launcher", on the main thread (above).
                        let handle = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            raise_main_window(&handle);
                        });
                    }
                }
            },
        ))
        // B138: `mizar://focus/<slot>` (and the older coorbit://). Windows / Linux pass the URL in argv (single-instance
        // callback or setup); macOS sends an event (setup).
        .plugin(tauri_plugin_deep_link::init())
        .manage(SessionRegistry::default())
        .manage(observability::ObservabilityState::default())
        .manage(release_update::PendingUpdate::default())
        .manage(release_update::ReadyUpdate::default())
        .manage(Arc::new(ui_driver::UiDriverRegistry::default()))
        // B273 (audit 5): the navigation allow-list, on the main window and every detached one.
        .plugin(navigation::plugin())
        // B158: the artifact preview's own scheme - serves only the pages admitted per session.
        .register_uri_scheme_protocol(session_artifacts::PREVIEW_SCHEME, |_ctx, request| {
            session_artifacts::serve(&request)
        })
        // B329: the audit twin keeps painting while the owner's windows cover it (driver armed only;
        // the main window and every detached one).
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                unoccluded::install(webview);
                // B326: the lights back on the header line after the first show (a background
                // launch gets no Focused event).
                traffic_lights::on_page_load(webview);
            }
        })
        // B154: macOS resets the traffic lights after a resize, full screen and focus changes.
        // B204: Windows' window icons at the sizes the window's DPI asks for.
        .on_window_event(|w, e| {
            traffic_lights::on_window_event(w, e);
            window_icon::on_window_event(w, e);
            if matches!(e, tauri::WindowEvent::Destroyed) {
                status_api::forget_window(w.label());
            }
            window_state::on_window_event(w, e);
        })
        .setup(move |app| {
            identifier_migration::log_report();
            if let Some(warning) = app_identity::mismatch_warning(&app.config().identifier) {
                log::warn!("{warning}");
            }
            // B334: a tmux env file a launcher killed mid-spawn left behind holds the session's
            // environment; it goes at the next start, not only at the next tmux spawn.
            tmux_host::sweep_stale_env_files();
            // B297: a new statusline reading reaches the window the moment the shim writes it.
            statusline_feed::start_watcher(app.handle().clone());
            // B618: the lines Mizar's own mod writes (a permission prompt, a turn's end)
            mizar_mod::start_watcher(app.handle().clone());
            // O0067: a mizar command written by a Mizar that moved names this one
            std::thread::spawn(path_command::refresh);
            std::thread::spawn(statusline_global::refresh); // B767: a moved Mizar's step names this one
                                                            // B452: the spend rate counts every session on the machine (its transcripts' usage).
            machine_usage::start(app.handle().clone());
            // B506: a frozen main thread is logged at once, with the threads' stacks on Windows.
            main_thread_watch::start(app.handle().clone(), tauri::Manager::path(app).app_log_dir().ok());
            flight_recorder::start(tauri::Manager::path(app).app_log_dir().ok());
            profiler::start_page_sampler(app.handle().clone()); // B691.9: the page's memory low points
            newer_copy::remember();
            view_history::note(
                app.handle(),
                "start",
                serde_json::json!({ "version": app.package_info().version.to_string() }),
            );
            if background_mode {
                background_window::reveal(app);
            } else {
                // B762: created hidden on the dark background; the saved frame first, then shown on the
                // page's first frame (window_ready), or after a fallback
                use tauri::Manager;
                if let Some(main) = app.get_webview_window("main") {
                    window_state::apply_at_launch(app.handle(), &main);
                }
                window_state::show_by_fallback(app.handle().clone());
            }
            // B138: an installer registers the URL scheme; a no-bundle build registers it here for
            // the current user. Never from the audit instance (it would point at a throwaway exe).
            #[cfg(any(windows, target_os = "linux"))]
            if !background_mode {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(e) = app.deep_link().register_all() {
                    log::warn!("could not register the {}:// scheme: {e}", status_api::URL_SCHEME);
                }
            }
            #[cfg(target_os = "macos")]
            sessions::listen_for_banner_clicks(app.handle());
            #[cfg(target_os = "macos")]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let handle = app.handle().clone();
                app.deep_link().on_open_url(move |event| {
                    for url in event.urls() {
                        if let Some(t) = status_api::focus_target_from_url(url.as_str()) {
                            control::dispatch(&handle, control::ControlCommand::Focus(t));
                        }
                    }
                });
            }
            // R19: file drops from Explorer carry their paths through WebView2 (Windows only).
            {
                use tauri::Manager;
                if let Some(main) = app.get_webview_window("main") {
                    drop_paths::install(&main);
                    // B275: a renderer / browser-process death reloads or says so, never black.
                    webview_recovery::install(&main);
                    // B350: the fill frame (when the setting is on) before the lights are placed.
                    #[cfg(target_os = "macos")]
                    window_fill::apply_at_launch(app.handle(), &main.as_ref().window(), background_mode);
                    // B165: the lights on the header line from the first frame.
                    #[cfg(target_os = "macos")]
                    traffic_lights::apply(&main.as_ref().window());
                }
            }
            // The hook server needs a real AppHandle (emit, app_data_dir); its thread lives as long
            // as the process.
            let handle = app.handle().clone();
            // T1843: this identity's projects root, before anything reads the registry.
            crate::projects_root::load(&handle);
            // B274 (b): Remote Control became opt-in; an install that had a config keeps it on.
            crate::agents::migrate_remote_control_once(&handle);
            // T1411: this launcher's previous PTY children died with it: seed them as known-dead so
            // their fresh transcripts do not trip the occupancy guard after a restart.
            {
                use tauri::Manager;
                let reaped = crate::occupancy::reap_previous_run(&handle);
                let registry = handle.state::<SessionRegistry>();
                registry.closed.lock().extend(reaped);
            }
            hooks::start_hook_server(handle);

            // s790: COLD START of the control channel. With no launcher running this process is
            // the instance and must honour its own argv (`--spawn '{…}'`), or it silently does nothing.
            {
                let argv: Vec<String> = std::env::args().collect();
                if let Some(cmd) = control::parse_argv(&argv) {
                    log::info!("cold start carried a control command: {cmd:?}");
                    control::dispatch(&app.handle().clone(), cmd);
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            host_client::launch_warning,
            flight_recorder::recording_get,
            flight_recorder::recording_set,
            app_log::log_frontend_error,
            app_log::log_frontend_info,
            status_api::set_status_snapshot,
            status_api::set_session_asking,
            traffic_lights::set_window_title,
            window_state::window_ready,
            window_fill::window_fill_get,
            window_fill::window_fill_set,
            spawn_policy::external_bypass_get,
            spawn_policy::external_bypass_set,
            agents::list_agents,
            agents::remote_control_default,
            agents::remote_control_default_set,
            sessions::mark_session_remote_control,
            projects::detect_project_markers,
            projects::add_project,
            projects::create_empty_project,
            projects::empty_project_root,
            projects::remove_project,
            projects::update_project,
            github_clone::gh_state,
            github_clone::gh_repos,
            github_clone::gh_queries_stop,
            github_clone::local_clones,
            github_clone::clone_plan,
            github_clone::clone_repo,
            github_clone::clone_cancel,
            github_clone::gh_login,
            github_clone::gh_login_cancel,
            report::report_dir,
            report::report_use_image,
            projects_root::projects_root_get,
            projects_root::projects_root_set,
            report::report_facts,
            report::report_capture,
            report::report_record_clip,
            report::write_report,
            sessions::spawn_session,
            sessions::write_session,
            sessions::write::stop_held_sends,
            pty::pty_send_keys,
            pty::pty_resize,
            screen_model::screen_model_mode,
            screen_model::screen_model_full_frame,
            screen_model::screen_model_subscribe,
            screen_model::screen_model_unsubscribe,
            screen_model::screen_model_status,
            pty::save_pty_capture,
            perf::perf_sample,
            perf::perf_save_snapshot,
            profiler::profiler_snapshot,
            profiler::profiler_page_memory,
            sessions::close_session,
            sessions::list_background_sessions,
            sessions::end_background_session,
            sessions::exit_background_session,
            sessions::list_active_sessions,
            sessions::list_machine_sessions,
            sessions::end_outside_session,
            sessions::list_continued_elsewhere,
            sessions::pty_host_status,
            sessions::enable_session_host,
            sessions::restart_launcher,
            sessions::detach_tab_to_window,
            aux_window::open_aux_window,
            sessions::read_session_backlog,
            diagnostics::claude_version,
            diagnostics::session_cc_version,
            diagnostics::claude_install_status,
            claude_install::install_claude_code,
            system_terminal::open_session_in_terminal,
            cc_recent_folders::cc_recent_folders,
            cc_update::cc_update_check,
            cc_update::cc_update_run,
            ccstate::cc_config,
            ccstate::cc_permissions,
            ccstate::cc_thinking_display,
            ccstate::cc_hooks,
            mcp::cc_mcp_servers,
            mcp::cc_mcp_get,
            mcp::cc_mcp_add,
            mcp::cc_mcp_remove,
            worktree::setup::run_worktree_setup, // B634: a worktree's setup command and its cleanup
            worktree::setup::cleanup_worktree,
            ccstate::cc_skills,
            ccstate::cc_agent_definitions,
            diagnostics::claude_help,
            model::known_models,
            model::cc_default_effort,
            model::cc_default_model,
            model::cc_default_permission_mode,
            cc_default_guard::guard_cc_global_default,
            model::cli_scanned_models,
            model_catalog::live_model_catalog,
            files::read_file_tree,
            files::list_files,
            git_cmds::git_status,
            git_cmds::build_freshness,
            ui_driver::ui_driver_enabled,
            ui_driver::ui_driver_window_label,
            ui_driver::ui_driver_result,
            release_update::update_check,
            release_update::update_download,
            release_update::update_apply,
            release_update::update_channels,
            rebuild::rebuild_launcher,
            rebuild::rebuild_status,
            rebuild::install_rebuilt,
            newer_copy::newer_copy_waits,
            rebuild::pending_update,
            rebuild::confirm_launch_ok,
            rebuild::rollback_update,
            rebuild::open_build_log,
            files::read_file,
            files::read_file_preview,
            open_default::open_in_default_app,
            open_default::reveal_in_file_manager,
            cdp_switch::live_profiling_active,
            cdp_switch::live_profiling_get,
            cdp_switch::live_profiling_set,
            path_command::path_command_get,
            path_command::path_command_set,
            statusline_global::statusline_global_get,
            statusline_global::statusline_global_set,
            open_default::open_url,
            files::path_exists,
            files::preview_path_exists,
            files::open_folder_in_os,
            system_prompts::list_system_prompts,
            system_prompts::read_system_prompt,
            system_prompts::save_system_prompt,
            files::read_file_base64,
            files::read_file_tail,
            files::write_file,
            files::save_clipboard_image,
            file_prune::prune_left_files,
            files::drop_stage::stage_dropped_file,
            files::clipboard_file_paths,
            agents::open_agent_config,
            git_cmds::git_status_dir,
            repo_view::repo_overview,
            repo_view::repo_commit_files,
            repo_view::repo_file_diff,
            repo_view::repo_branches,
            repo_view::repo_log,
            auth::auth_check,
            auth::claude_account,
            auth::account_sign_in,
            auth::account_sign_in_cancel,
            slash::list_slash_commands,
            resume::list_resumable_sessions,
            resume::resume_session_stats,
            resume::session_last_lines,
            resume::read_resume_transcript,
            resume::note_rewind,
            resume::read_watch_transcript,
            resume::read_resume_state,
            session_artifacts::session_artifacts,
            session_artifacts::earlier_artifacts,
            session_changes::session_changes,
            session_changes::session_change_file,
            crash_note::take_crash_note,
            view_history::view_history_note,
            report_shots::report_drop_shot,
            shared_follow::follow_shared,
            flight_recorder::flight_notes,
            shared_follow::unfollow_shared,
            session_artifacts::allow_artifact_preview,
            session_artifacts::release_artifact_previews,
            session_liveness::probe_session_liveness,
            session_liveness::attach_tmux_session,
            subagent::subagent_usage,
            subagent::list_subagents,
            subagent::subagent_transcript,
            subagent_context::subagent_observability,
            wakeup::session_wakeup,
            search::search_sessions,
            sessions::notify_pane_ready,
            sessions::clear_pane_toasts,
            sessions::banner_permission,
            sessions::open_banner_settings,
            sessions::interrupt_session,
            worktree::create_worktree_for_agent,
            quota::read_usage_quota,
            statusline_feed::cc_statusline_readings,
            machine_usage::machine_usage_recent,
            observability::get_observability_log,
            observability::backfill_observability_from_transcript,
            observability::get_context_load_text,
            cc_default_prompt::capture_default_prompt,
            cc_default_prompt::list_default_prompts,
            cc_default_prompt::read_default_prompt,
            context_ledger::get_context_ledger,
            request_log::get_request_log,
            request_log::get_request_system_prompt,
            diagnostics::get_runtime_diagnostics,
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|_app, event| {
            // B418 (6): a clean exit takes this launch's control token and port files with it, so a
            // later process squatting on the port is not handed a client's token-bearing writes.
            if let tauri::RunEvent::Exit = event {
                control_token::remove_written_files();
            }
        });
}
