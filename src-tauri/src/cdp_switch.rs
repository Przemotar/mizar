//! B380 (owner 2026-10-26: "yes" to an opt-in debug switch, so his own running copy can be
//! profiled while it lags): `MIZAR_CDP_PORT=<port>` (B590: or the older `COORBIT_CDP_PORT`) opens WebView2's Chrome DevTools Protocol
//! port for this run, so a profiler on this machine can attach to the live window read-only.
//!
//! Off unless the variable holds a port (1024-65535); a shipped copy behaves as before (B274 (a):
//! no console in a release build by default). Chromium binds the port to 127.0.0.1 only. Windows
//! only: macOS's WKWebView has no CDP endpoint, so there the switch logs that it does nothing.

pub const ENV: &str = "MIZAR_CDP_PORT";
/// B590: the variable's name before the rename, still read when the new one is unset.
pub const ENV_OLD: &str = "COORBIT_CDP_PORT";
#[cfg(windows)]
const WEBVIEW2_ARGS: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";

/// The port the switch asks for, or None (unset, empty, not a number, or a privileged port).
pub fn port(value: Option<&str>) -> Option<u16> {
    let p: u16 = value?.trim().parse().ok()?;
    (p >= 1024).then_some(p)
}

/// WebView2's browser arguments for the main window, the same string as `additionalBrowserArgs` in
/// tauri.conf.json (a test holds the two together). wry's defaults (no mini menu, no SmartScreen)
/// plus B686: no native window occlusion tracking - in his lag's stalls (28.11, two separate dumps)
/// the WebView2 browser's UI thread sat in GetAncestor / GetMonitorInfo walking the desktop's
/// windows while every IPC call of the app waited behind it, the app's own threads idle. WebView2
/// never hid a minimized window's page anyway (app-hidden.ts), so nothing the app uses is lost.
pub const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion";

/// WebView2's extra browser arguments with the debugging port added, keeping what was already set.
/// Nothing set: the window's own arguments ([`BROWSER_ARGS`]) ride along, since the variable can
/// take the place of the configured ones.
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
pub fn browser_args(existing: Option<&str>, port: u16) -> String {
    let flag = format!("--remote-debugging-port={port}");
    match existing.map(str::trim).filter(|s| !s.is_empty()) {
        Some(e) if e.contains("--remote-debugging-port=") => e.to_string(),
        Some(e) => format!("{e} {flag}"),
        None => format!("{BROWSER_ARGS} {flag}"),
    }
}

/// B403 (owner 2026-11-01): the same switch from Settings ("Allow live profiling"), so he needs no
/// environment variable: a file in the launcher's state folder holds the port; it takes effect at
/// the next start, and the variable still wins when both are set. B477 (the maintainer's word 2026-11-07): for that
/// one start only. The port takes no token, so any program on this computer can drive the window
/// through it: the start consumes the file, and the app says so while the port is open.
pub const PROFILING_FILE: &str = "live-profiling-port";
/// The port the Settings switch uses.
pub const PROFILING_PORT: u16 = 9229;

pub(crate) fn profiling_file() -> Option<std::path::PathBuf> {
    crate::app_identity::state_dir().map(|d| d.join(PROFILING_FILE))
}

/// The port the switch file asks for, or None.
pub fn port_from_file(path: &std::path::Path) -> Option<u16> {
    port(std::fs::read_to_string(path).ok().as_deref())
}

/// B477: the port the switch file asks for, and the file gone, so the next start opens nothing.
pub fn consume_port_file(path: &std::path::Path) -> Option<u16> {
    let p = port_from_file(path);
    if p.is_some() {
        if let Err(e) = std::fs::remove_file(path) {
            log::warn!("could not remove {}: {e}", path.display());
        }
    }
    p
}

/// B477: the DevTools port is open in this run (the variable or the switch asked for it).
static OPEN_THIS_RUN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// For the app's own mark: is the port open now?
#[tauri::command]
pub(crate) async fn live_profiling_active() -> bool {
    OPEN_THIS_RUN.load(std::sync::atomic::Ordering::Relaxed)
}

/// Settings: is live profiling on for the next start?
#[tauri::command]
pub(crate) async fn live_profiling_get() -> bool {
    profiling_file().is_some_and(|f| port_from_file(&f).is_some())
}

/// Settings: turn live profiling on or off for the next start.
#[tauri::command]
pub(crate) async fn live_profiling_set(on: bool) -> Result<(), String> {
    let f = profiling_file().ok_or("no state folder for this launcher")?;
    if on {
        if let Some(dir) = f.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
        }
        std::fs::write(&f, PROFILING_PORT.to_string())
            .map_err(|e| format!("could not write {}: {e}", f.display()))
    } else {
        match std::fs::remove_file(&f) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("could not remove {}: {e}", f.display())),
        }
    }
}

/// From `run()`, before Tauri creates the window (WebView2 reads the variable when it starts).
pub fn apply_from_env() {
    let Some(p) = port(
        std::env::var(ENV)
            .or_else(|_| std::env::var(ENV_OLD))
            .ok()
            .as_deref(),
    )
    .or_else(|| profiling_file().and_then(|f| consume_port_file(&f))) else {
        return;
    };
    #[cfg(windows)]
    {
        let args = browser_args(std::env::var(WEBVIEW2_ARGS).ok().as_deref(), p);
        std::env::set_var(WEBVIEW2_ARGS, &args);
        OPEN_THIS_RUN.store(true, std::sync::atomic::Ordering::Relaxed);
        log::warn!("B380: {ENV} set - the window's DevTools protocol listens on 127.0.0.1:{p} for this run");
    }
    #[cfg(not(windows))]
    log::warn!("B380: {ENV}={p} ignored - only WebView2 (Windows) has a DevTools protocol port");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_switch_file_opens_one_start_only() {
        let dir = std::env::temp_dir().join(format!("lc-b477-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join(PROFILING_FILE);
        std::fs::write(&f, "9229").unwrap();
        assert_eq!(consume_port_file(&f), Some(9229));
        assert!(!f.exists());
        assert_eq!(consume_port_file(&f), None);
        std::fs::write(&f, "not a port").unwrap();
        assert_eq!(consume_port_file(&f), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn off_unless_a_usable_port() {
        assert_eq!(port(None), None);
        assert_eq!(port(Some("")), None);
        assert_eq!(port(Some("yes")), None);
        assert_eq!(port(Some("80")), None);
        assert_eq!(port(Some("70000")), None);
        assert_eq!(port(Some(" 9229 ")), Some(9229));
    }

    #[test]
    fn b403_the_settings_file_holds_the_port() {
        let f = std::env::temp_dir().join(format!("lc-profiling-{}", uuid::Uuid::new_v4()));
        assert_eq!(port_from_file(&f), None);
        std::fs::write(&f, "9229\n").unwrap();
        assert_eq!(port_from_file(&f), Some(9229));
        std::fs::write(&f, "on").unwrap();
        assert_eq!(port_from_file(&f), None);
        let _ = std::fs::remove_file(&f);
    }

    /// B686: the configured window arguments and the profiling switch's carry the same flags.
    #[test]
    fn the_window_config_carries_the_browser_args() {
        let conf: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json"),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            conf["app"]["windows"][0]["additionalBrowserArgs"].as_str(),
            Some(BROWSER_ARGS)
        );
    }

    #[test]
    fn the_flag_joins_existing_args_once() {
        assert_eq!(
            browser_args(None, 9229),
            format!("{BROWSER_ARGS} --remote-debugging-port=9229")
        );
        assert_eq!(
            browser_args(Some("  "), 9229),
            format!("{BROWSER_ARGS} --remote-debugging-port=9229")
        );
        assert_eq!(
            browser_args(Some("--disable-gpu"), 9229),
            "--disable-gpu --remote-debugging-port=9229"
        );
        assert_eq!(
            browser_args(Some("--remote-debugging-port=9333"), 9229),
            "--remote-debugging-port=9333"
        );
    }
}
