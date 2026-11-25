//! Which PTY host a session runs on (direct, tmux, the session host), whether it is available, and its status for the UI.
//! B83: split out of `sessions.rs`; every item is re-exported from `crate::sessions`.

use super::*;

/// T1753: the PTY host that runs the `claude` process. `Direct` (the default off Windows) = claude is a child
/// of the launcher's own PTY, so closing the launcher ends the session. `Tmux` = claude runs in a
/// detached tmux session and the launcher's PTY only ATTACHES to it, so closing the launcher
/// detaches and the session survives (`tmux_host`). With no tmux binary on PATH, `Tmux` degrades
/// to `Direct` with a log line — see `effective_pty_host`. `Host` (T1819, Windows) = claude runs
/// in its own detached `claude-session-host.exe` and the launcher talks to it over a named pipe
/// (`host_client`); closing the launcher detaches, closing a tab ends the session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PtyHost {
    Direct,
    Tmux,
    Host,
}

/// T1819 (owner s850): the host a config that does not set `pty_host` gets. Windows → `Host`, so a
/// new install's sessions survive an Update or a closed window; elsewhere → `Direct` (tmux stays
/// opt-in). A default `Host` that cannot run here degrades to `Direct` in `effective_pty_host`.
pub(crate) fn default_pty_host(windows: bool) -> PtyHost {
    if windows {
        PtyHost::Host
    } else {
        PtyHost::Direct
    }
}

/// Parse the `pty_host` config value (`agents-config.yaml`, top level) on this platform. Absent,
/// empty or unknown → the platform default (`default_pty_host`): a misspelled setting must never
/// make a spawn fail. `direct` stays selectable explicitly.
pub(crate) fn parse_pty_host(raw: Option<&str>) -> PtyHost {
    parse_pty_host_on(raw, cfg!(windows))
}

/// `parse_pty_host` with the platform as an argument, so both platforms' defaults are tested on one.
pub(crate) fn parse_pty_host_on(raw: Option<&str>, windows: bool) -> PtyHost {
    match raw.map(str::trim).unwrap_or("") {
        "tmux" => PtyHost::Tmux,
        "host" => PtyHost::Host,
        "direct" => PtyHost::Direct,
        _ => default_pty_host(windows),
    }
}

/// The config spelling of a host (the problem report's "PTY host" line).
pub(crate) fn pty_host_name(host: PtyHost) -> &'static str {
    match host {
        PtyHost::Direct => "direct",
        PtyHost::Tmux => "tmux",
        PtyHost::Host => "host",
    }
}

pub(crate) const TMUX_HOST_UNAVAILABLE: &str =
    "pty_host=tmux requested but tmux host not available; using direct";

pub(crate) const SESSION_HOST_UNAVAILABLE: &str =
    "pty_host=host requested but the session host is not available (Windows only, claude-session-host.exe next to the launcher, a job that lets a child break away); using direct";

/// The host a spawn will actually use, plus the line to log when the configured one was not
/// honoured. `tmux_available` / `host_available` are decided at SPAWN time (a binary can be
/// installed or removed while the launcher runs), and a missing one degrades to `Direct` —
/// loudly, never fatally.
pub(crate) fn effective_pty_host(
    configured: PtyHost,
    tmux_available: bool,
    host_available: bool,
) -> (PtyHost, Option<&'static str>) {
    match configured {
        PtyHost::Direct => (PtyHost::Direct, None),
        PtyHost::Tmux if tmux_available => (PtyHost::Tmux, None),
        PtyHost::Tmux => (PtyHost::Direct, Some(TMUX_HOST_UNAVAILABLE)),
        PtyHost::Host if host_available => (PtyHost::Host, None),
        PtyHost::Host => (PtyHost::Direct, Some(SESSION_HOST_UNAVAILABLE)),
    }
}

/// T1819 H4: the host a spawn runs on, once it is known whether the session it resumes is still
/// running in a session host. Such a session is attached to, never spawned beside.
pub(crate) fn host_for_spawn(effective: PtyHost, resumed_is_hosted: bool) -> PtyHost {
    if resumed_is_hosted {
        PtyHost::Host
    } else {
        effective
    }
}

/// T1819 H3: can a session host be started from here? Windows, the host binary next to the
/// launcher's exe, and a job (if any) that lets a child leave it.
pub(crate) fn session_host_available() -> bool {
    cfg!(windows)
        && crate::host_client::host_exe_beside_current().is_some()
        && crate::host_client::own_job_allows_breakaway()
}

/// The launcher's per-user home for session hosts: token, exe copies, plans, host logs.
pub(crate) fn session_host_home(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|d| d.join("session-host"))
}

/// T1818: whether a session spawned now would survive the launcher closing — the frontend's
/// once-per-launch banner (D-396) reads this. Same resolution as the spawn path, so the banner
/// cannot disagree with what a spawn actually does.
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct PtyHostStatus {
    /// `true` = a detached host (tmux or the session host) is in effect; closing or updating the launcher only
    /// detaches. `false` = claude is the launcher's child and ends with it.
    pub detached: bool,
    /// The configured host was tmux but it is not available here (the `TMUX_HOST_UNAVAILABLE` case).
    pub degraded: bool,
    /// T1818 banner action (owner s849): the Windows session host CAN run here (Windows, the host
    /// exe beside the launcher, a job that lets a child break away) — the banner offers to turn it
    /// on only then.
    pub host_available: bool,
}

/// `host_fell_back` = a spawn of this run did not get a surviving session host (the breakaway
/// fallback, or a host inside a job): the banner then stays on, as it would on the direct host.
pub(crate) fn pty_host_status_of(
    configured: PtyHost,
    tmux_available: bool,
    host_available: bool,
    host_fell_back: bool,
) -> PtyHostStatus {
    let (effective, note) = effective_pty_host(configured, tmux_available, host_available);
    let host_lost = effective == PtyHost::Host && host_fell_back;
    PtyHostStatus {
        detached: effective != PtyHost::Direct && !host_lost,
        degraded: note.is_some() || host_lost,
        host_available,
    }
}

/// T1818 banner action (owner s849): `agents-config.yaml` with the launcher-wide `pty_host` set to
/// `host`, every other line kept as it was (comments, order, the agents list). A top-level
/// `pty_host:` line is replaced; without one, the key is added as the first line. Pure, so the edit
/// is a test rather than a hope.
pub(crate) fn with_pty_host_host(body: &str) -> String {
    let eol = if body.contains("\r\n") { "\r\n" } else { "\n" };
    let mut found = false;
    let lines: Vec<String> = body
        .lines()
        .map(|l| {
            if l.starts_with("pty_host:") {
                found = true;
                "pty_host: host".to_string()
            } else {
                l.to_string()
            }
        })
        .collect();
    let mut out = lines.join(eol);
    if body.ends_with('\n') {
        out.push_str(eol);
    }
    if found {
        out
    } else {
        format!("pty_host: host{eol}{out}")
    }
}

/// T1818 banner action: turn the session host on in the launcher's own `agents-config.yaml` (the
/// file `load_pty_host` reads; created in the app config dir when there is none). Refused where the
/// host cannot run, so the setting is never written into a config it would only degrade from.
/// Takes effect for sessions spawned after a restart. Returns the path written.
#[tauri::command]
pub async fn enable_session_host(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !session_host_available() {
            return Err("the session host cannot run on this machine".to_string());
        }
        let path = match crate::agents::app_config_candidates(&app)
            .into_iter()
            .find(|p| p.exists())
        {
            Some(p) => p,
            None => {
                let dir = app
                    .path()
                    .app_config_dir()
                    .map_err(|e| format!("app_config_dir: {e}"))?;
                std::fs::create_dir_all(&dir).map_err(|e| format!("create {dir:?}: {e}"))?;
                dir.join("agents-config.yaml")
            }
        };
        let body = std::fs::read_to_string(&path).unwrap_or_default();
        let written = crate::atomic_write::write_atomic(&path, with_pty_host_host(&body));
        crate::agents::invalidate_config_cache();
        written.map_err(|e| format!("write {path:?}: {e}"))?;
        log::info!(
            "enable_session_host: pty_host: host written to {}",
            path.display()
        );
        Ok(path.display().to_string())
    })
    .await
    .map_err(|e| format!("enable_session_host: {e}"))?
}

/// T1818 banner action: the Restart after enabling the host. The frontend asks first (the T1818
/// wait / interrupt question); this only restarts.
#[tauri::command]
pub async fn restart_launcher(app: tauri::AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        // Let the IPC reply reach the UI before the process goes away.
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        crate::control_token::restart_app(&handle);
    });
}

/// Async (a PATH walk and a config read): a sync command runs on the main thread
/// (`tests/command_threading.rs`).
#[tauri::command]
pub async fn pty_host_status(app: tauri::AppHandle) -> Result<PtyHostStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pty_host_status_of(
            parse_pty_host(crate::agents::load_pty_host(&app).as_deref()),
            crate::tmux_host::TmuxHost::detect().is_some(),
            session_host_available(),
            crate::host_client::fell_back(),
        )
    })
    .await
    .map_err(|e| format!("pty_host_status: {e}"))
}
