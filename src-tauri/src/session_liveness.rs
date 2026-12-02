//! L12 point 3: is THIS session already running somewhere else? A resume once started a SECOND
//! process on a live session (running in a private tmux server, `-L claude-successor`): two writers,
//! one jsonl. The occupancy guard runs only for LINKED WORKTREES (s702), and that cwd was the main
//! checkout. This asks about the SESSION, not the checkout: does a process hold this uuid, and can we
//! ATTACH instead of taking over? The verdict drives a confirm popup; nothing here refuses by itself.
//!
//! ONE `ps` scan is the probe; MEASURED, both shapes appear in it:
//!
//! * `574  tmux -u -L claude-successor -f … new-session -d -s succ-<uuid> … claude --session-id <uuid>`
//! * `15687 …/.local/bin/claude --resume <uuid> --dangerously-skip-permissions …`
//!
//! The tmux SERVER's argv names the socket, the session and the uuid, so no need to walk the socket
//! dir (MEASURED: 146 entries, 3 live). Every parser is pure; the IO is `ps` (and `tmux list-panes`
//! for a server that predates the session). T1823: Windows has no `ps` (there:
//! `Win32_Process.CommandLine`); CC's own session registry is the second source everywhere; with
//! neither readable the verdict is `unknown` (`combine`), and the resume asks.

/// What the resume click needs to know. `live: false` = nothing holds this uuid.
/// What the resume click needs to know. `live: false` means "nothing holds this uuid" — the resume
/// proceeds exactly as before.
#[derive(Debug, Clone, PartialEq, Eq, Default, serde::Serialize)]
pub struct SessionLiveness {
    pub live: bool,
    /// `background` (B49: CC runs it in its own background; the resume uses `claude attach`) ·
    /// `tmux` (attachable) · `host` (a live Windows session host, T1819: the resume attaches) ·
    /// `process` (a live claude pid we cannot attach to) · `none` (looked, nothing) · `unknown`
    /// (could not look, T1823: the UI asks).
    pub kind: String,
    /// One sentence for the popup — always names WHAT was found, never just "busy".
    pub detail: String,
    pub pid: Option<i32>,
    /// The tmux socket (`-L`) and session name, when the holder is a tmux session.
    pub tmux_socket: Option<String>,
    pub tmux_session: Option<String>,
}

impl SessionLiveness {
    pub fn free() -> Self {
        Self {
            live: false,
            kind: "none".into(),
            detail: "No process on this machine holds this session id.".into(),
            ..Default::default()
        }
    }

    /// T1823: nothing could be checked. Never `free` — the resume asks instead.
    pub fn unknown(why: &str) -> Self {
        Self {
            live: false,
            kind: "unknown".into(),
            detail: format!(
                "Could not check whether this session is running elsewhere ({why}). If it is, resuming it writes to the same transcript."
            ),
            ..Default::default()
        }
    }
}

/// One `ps -eo pid=,args=` row, split into the pid and the rest.
pub(crate) fn split_ps_row(row: &str) -> Option<(i32, &str)> {
    let row = row.trim_start();
    let end = row.find(char::is_whitespace)?;
    let pid: i32 = row[..end].parse().ok()?;
    Some((pid, row[end..].trim_start()))
}

/// The value of a `-X <value>` flag in an argv string, or None.
pub(crate) fn argv_flag_value<'a>(args: &'a str, flag: &str) -> Option<&'a str> {
    let needle = format!("{flag} ");
    let mut rest = args;
    while let Some(i) = rest.find(&needle) {
        let after = &rest[i + needle.len()..];
        // The flag must start a token (avoid matching "--socket -L " inside a longer word).
        let starts_token = i == 0 || rest.as_bytes()[i - 1].is_ascii_whitespace();
        if starts_token {
            let value = after.split_whitespace().next().unwrap_or("");
            if !value.is_empty() {
                return Some(value);
            }
        }
        rest = after;
    }
    None
}

/// Does this argv run the `claude` CLI? (`…/.local/bin/claude`, `claude`, `node … claude`, and on
/// Windows `C:\…\claude.exe`, quoted or not; T1823.)
pub(crate) fn is_claude_argv(args: &str) -> bool {
    args.split_whitespace().any(|tok| {
        let tok = tok.trim_matches('"');
        let base = tok.rsplit(['/', '\\']).next().unwrap_or(tok);
        base.eq_ignore_ascii_case("claude") || base.eq_ignore_ascii_case("claude.exe")
    })
}

/// Does this argv run tmux?
pub(crate) fn is_tmux_argv(args: &str) -> bool {
    args.split_whitespace().next().is_some_and(|tok| {
        let base = tok.rsplit('/').next().unwrap_or(tok);
        base == "tmux"
    })
}

/// The pure core: what the process table says about this uuid. A tmux holder OUTRANKS a bare claude
/// pid (attachable; the claude process is the pane's child).
pub fn classify_ps(ps_output: &str, uuid: &str, self_pid: i32) -> SessionLiveness {
    if uuid.trim().is_empty() {
        return SessionLiveness::free();
    }
    let mut claude_hit: Option<(i32, String)> = None;
    for row in ps_output.lines() {
        let Some((pid, args)) = split_ps_row(row) else {
            continue;
        };
        if pid == self_pid || !args.contains(uuid) {
            continue;
        }
        if is_tmux_argv(args) {
            let socket = argv_flag_value(args, "-L").unwrap_or("default").to_string();
            let session = argv_flag_value(args, "-s").map(|s| s.to_string());
            return SessionLiveness {
                live: true,
                kind: "tmux".into(),
                detail: format!(
                    "A tmux session ({}) on socket `{socket}` is running this session id (pid {pid}).",
                    session.clone().unwrap_or_else(|| "unnamed".into())
                ),
                pid: Some(pid),
                tmux_socket: Some(socket),
                tmux_session: session,
            };
        }
        if is_claude_argv(args) && claude_hit.is_none() {
            claude_hit = Some((pid, args.to_string()));
        }
    }
    match claude_hit {
        Some((pid, _)) => SessionLiveness {
            live: true,
            kind: "process".into(),
            detail: format!("A live `claude` process (pid {pid}) carries this session id."),
            pid: Some(pid),
            ..Default::default()
        },
        None => SessionLiveness::free(),
    }
}

/// `tmux -L <socket> list-panes -a -F "#{session_name}\t#{pane_pid}\t#{pane_start_command}"`, parsed:
/// for a session whose server started earlier (its argv says nothing about it), the pane does.
pub(crate) fn find_pane(list_output: &str, uuid: &str, pid: Option<i32>) -> Option<(String, i32)> {
    for row in list_output.lines() {
        let mut parts = row.split('\t');
        let session = parts.next()?.trim().to_string();
        let pane_pid: i32 = parts.next().unwrap_or("").trim().parse().unwrap_or(0);
        let cmd = parts.next().unwrap_or("");
        if cmd.contains(uuid) || (pid.is_some() && Some(pane_pid) == pid) {
            return Some((session, pane_pid));
        }
    }
    None
}

/// The sockets worth asking, newest first: dead socket files accumulate, and a probe on a CLICK cannot
/// spend a subprocess on each; the most recent plus the launcher's own named sockets.
pub(crate) fn select_sockets(mut entries: Vec<(String, u64)>, cap: usize, always: &[&str]) -> Vec<String> {
    entries.sort_by_key(|e| std::cmp::Reverse(e.1));
    let mut out: Vec<String> = Vec::new();
    for name in always {
        if entries.iter().any(|(n, _)| n == name) {
            out.push((*name).to_string());
        }
    }
    for (name, _) in entries {
        if out.len() >= cap {
            break;
        }
        if !out.contains(&name) {
            out.push(name);
        }
    }
    out
}

/// T1823: CC's own process registry (`~/.claude/sessions/<pid>.json`, as the occupancy guard): a live
/// pid under this session id is a holder. Every platform, no subprocess; `alive` injected.
pub(crate) fn classify_registry(
    registry: &[crate::occupancy::CcProcess],
    uuid: &str,
    self_pid: i32,
    alive: &dyn Fn(i32) -> bool,
) -> Option<SessionLiveness> {
    let hit = registry
        .iter()
        .find(|p| p.session_id == uuid && p.pid != self_pid && alive(p.pid))?;
    Some(SessionLiveness {
        live: true,
        kind: "process".into(),
        detail: format!(
            "Claude Code's own session registry lists a live process (pid {}) for this session id.",
            hit.pid
        ),
        pid: Some(hit.pid),
        ..Default::default()
    })
}

/// T1823: the pure verdict from the two sources (`None` = not readable). "free" needs at least one
/// source READ that found nothing; nothing readable is UNKNOWN (on Windows a missing `ps` read as
/// "free" and a second `claude` started on a live session).
pub(crate) fn combine(
    listing: Option<&str>,
    registry: Option<&[crate::occupancy::CcProcess]>,
    uuid: &str,
    self_pid: i32,
    alive: &dyn Fn(i32) -> bool,
) -> SessionLiveness {
    if uuid.trim().is_empty() {
        return SessionLiveness::free();
    }
    // B49: first - the listing would call it a bare `claude` pid, and `--resume` of it exits 1.
    if let Some(reg) = registry {
        if let Some(job) = crate::occupancy::background_job_for(reg, uuid, self_pid, alive) {
            return SessionLiveness {
                live: true,
                kind: "background".into(),
                detail: format!(
                    "Claude Code runs this session in its background (job {job}); resuming opens it here with `claude attach`, and its running work goes on."
                ),
                pid: reg.iter().find(|p| p.session_id == uuid).map(|p| p.pid),
                ..Default::default()
            };
        }
    }
    if let Some(ps) = listing {
        let v = classify_ps(ps, uuid, self_pid);
        if v.live {
            return v;
        }
    }
    if let Some(reg) = registry {
        if let Some(v) = classify_registry(reg, uuid, self_pid, alive) {
            return v;
        }
    }
    if listing.is_none() && registry.is_none() {
        return SessionLiveness::unknown(
            "neither a process listing nor Claude Code's session registry could be read",
        );
    }
    SessionLiveness::free()
}

/// Only `[0-9a-fA-F-]` reaches the Windows process query (it is interpolated into a WQL filter).
#[cfg(any(windows, test))] // the WQL query exists only on Windows
pub(crate) fn is_plain_uuid(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// The process listing in `ps -eo pid=,args=` shape (`<pid> <command line>` per row).
#[cfg(not(windows))]
fn run_process_listing(_uuid: &str) -> Option<String> {
    run_ps()
}

/// T1823: on Windows, `Win32_Process.CommandLine` filtered to rows with this uuid, in the `<pid>
/// <command line>` shape `classify_ps` reads (the query's own powershell row is no `claude` argv).
#[cfg(windows)]
fn run_process_listing(uuid: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    if !is_plain_uuid(uuid) {
        return None;
    }
    let script = format!(
        "Get-CimInstance Win32_Process -Filter \"CommandLine LIKE '%{uuid}%'\" | \
         ForEach-Object {{ \"$($_.ProcessId) $($_.CommandLine)\" }}"
    );
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

/// B459: one process as the OS knows it: its command line and when it started (epoch seconds). `None` =
/// gone or not readable.
#[cfg(windows)]
pub(crate) fn process_identity(pid: i32) -> Option<(String, u64)> {
    use std::os::windows::process::CommandExt;
    let script = format!(
        "$p = Get-CimInstance Win32_Process -Filter \"ProcessId={pid}\"; if ($p) {{ \
         \"$(([DateTimeOffset]$p.CreationDate).ToUnixTimeSeconds()) $($p.CommandLine)\" }}"
    );
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let (start, line) = text.split_once(' ')?;
    Some((line.to_string(), start.parse().ok()?))
}

/// B774: `ps`'s elapsed time `[[dd-]hh:]mm:ss` in seconds. macOS's `ps` has no `etimes` (seconds)
/// keyword - it exits 1, so every identity was None there; `etime` is on macOS and Linux. Pure.
#[cfg(any(not(windows), test))] // its caller, process_identity, is not built on Windows
pub(crate) fn etime_secs(s: &str) -> Option<u64> {
    let (days, rest) = match s.trim().split_once('-') {
        Some((d, r)) => (d.parse::<u64>().ok()?, r),
        None => (0, s.trim()),
    };
    let parts: Vec<u64> = rest.split(':').map(|p| p.parse().ok()).collect::<Option<_>>()?;
    let (h, m, sec) = match parts.as_slice() {
        [m, s] => (0, *m, *s),
        [h, m, s] => (*h, *m, *s),
        _ => return None,
    };
    Some(days * 86_400 + h * 3600 + m * 60 + sec)
}

#[cfg(not(windows))]
pub(crate) fn process_identity(pid: i32) -> Option<(String, u64)> {
    let out = std::process::Command::new("ps")
        .args(["-o", "etime=,args=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let (age, line) = text.split_once(char::is_whitespace)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs();
    Some((line.trim().to_string(), now.checked_sub(etime_secs(age)?)?))
}

/// B459: is the OS's process `pid` still the claude that wrote this registry file? A killed claude
/// leaves its file and pids are reused, so a live pid proves nothing. Pure.
pub(crate) fn same_claude(entry_started_at: u64, identity: Option<(String, u64)>) -> bool {
    /// The file is written a moment after the process starts; a slow machine takes seconds.
    const START_DRIFT_SECS: u64 = 60;
    let Some((line, started)) = identity else {
        return false;
    };
    (is_claude_argv(&line) || line.to_lowercase().contains("claude-code"))
        && entry_started_at != 0
        && started.abs_diff(entry_started_at) <= START_DRIFT_SECS
}

/// B459: end a claude that is not ours. Only that process: like `claude stop`, a background shell it
/// started goes on (Windows has no gentler signal for a console process, so `/F`).
#[cfg(windows)]
pub(crate) fn stop_process(pid: i32) {
    let _ = crate::silent_command("taskkill")
        .args(["/F", "/PID", &pid.to_string()])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

#[cfg(not(windows))]
pub(crate) fn stop_process(pid: i32) {
    unsafe {
        libc::kill(pid, libc::SIGTERM);
    }
}

#[cfg_attr(windows, allow(dead_code))]
fn run_ps() -> Option<String> {
    let out = std::process::Command::new("ps")
        .args(["-eo", "pid=,args="])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

fn tmux_socket_dir() -> Option<std::path::PathBuf> {
    #[cfg(unix)]
    {
        let uid = unsafe { libc::getuid() };
        let dir = std::path::PathBuf::from(format!("/tmp/tmux-{uid}"));
        if dir.is_dir() {
            return Some(dir);
        }
    }
    None
}

fn socket_entries() -> Vec<(String, u64)> {
    let Some(dir) = tmux_socket_dir() else {
        return Vec::new();
    };
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for e in rd.flatten() {
        let Some(name) = e.file_name().to_str().map(|s| s.to_string()) else {
            continue;
        };
        let mtime = e
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        out.push((name, mtime));
    }
    out
}

/// How many sockets one probe may ask. Bounded on purpose (see `select_sockets`).
pub(crate) const SOCKET_PROBE_CAP: usize = 12;

/// Ask the recent tmux sockets whether one of them hosts this session. Only called when `ps` found
/// a live claude pid that is not already identified as tmux-hosted.
fn tmux_fallback(uuid: &str, pid: Option<i32>) -> Option<(String, String, i32)> {
    let own = crate::tmux_host::socket();
    let sockets = select_sockets(
        socket_entries(),
        SOCKET_PROBE_CAP,
        &[own.as_str(), "claude-successor"],
    );
    for socket in sockets {
        let out = std::process::Command::new("tmux")
            .args([
                "-L",
                &socket,
                "list-panes",
                "-a",
                "-F",
                "#{session_name}\t#{pane_pid}\t#{pane_start_command}",
            ])
            .output()
            .ok()?;
        if !out.status.success() {
            continue;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        if let Some((session, pane_pid)) = find_pane(&text, uuid, pid) {
            return Some((socket, session, pane_pid));
        }
    }
    None
}

/// T1819 H4: the Windows session host's verdict, from its pipe (the listing names the uuid). It
/// outranks a bare claude pid (that pid is the host's child; the resume attaches), and holds even when
/// no process listing could be read.
pub(crate) fn with_session_host(verdict: SessionLiveness, hosted: bool) -> SessionLiveness {
    if !hosted {
        return verdict;
    }
    let pid = verdict.pid;
    SessionLiveness {
        live: true,
        kind: "host".into(),
        detail: match pid {
            Some(p) => format!(
                "A session host on this machine is running this session id (claude pid {p}); resuming attaches to it, no second process."
            ),
            None => "A session host on this machine is running this session id; resuming attaches to it, no second process.".into(),
        },
        pid,
        ..Default::default()
    }
}

/// The probe the resume click runs. Never refuses anything — it reports, and the UI asks.
#[tauri::command]
pub async fn probe_session_liveness(uuid: String) -> Result<SessionLiveness, String> {
    tauri::async_runtime::spawn_blocking(move || probe_blocking(&uuid))
        .await
        .map_err(|e| format!("probe_session_liveness task: {e}"))
}

pub(crate) fn probe_blocking(uuid: &str) -> SessionLiveness {
    let listing = run_process_listing(uuid);
    let registry = crate::occupancy::read_cc_registry();
    let mut verdict = combine(
        listing.as_deref(),
        registry.as_deref(),
        uuid,
        std::process::id() as i32,
        &crate::occupancy::pid_alive,
    );
    if verdict.live && verdict.kind == "process" {
        if let Some((socket, session, pane_pid)) = tmux_fallback(uuid, verdict.pid) {
            verdict.kind = "tmux".into();
            verdict.detail = format!(
                "A tmux session ({session}) on socket `{socket}` is running this session id (pane pid {pane_pid})."
            );
            verdict.tmux_socket = Some(socket);
            verdict.tmux_session = Some(session);
        }
    }
    with_session_host(verdict, crate::host_client::is_hosted(uuid))
}

/// B273: a tmux socket or session name goes unquoted into an executable `.command` script and into
/// its file name, so only plain names pass: `[A-Za-z0-9_.-]`, not starting with `-`.
pub(crate) fn check_tmux_name(value: &str, label: &str) -> Result<(), String> {
    let plain = !value.is_empty()
        && value.len() <= 128
        && !value.starts_with('-')
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'));
    if plain {
        Ok(())
    } else {
        Err(format!("not a plain tmux {label} name: {value:?}"))
    }
}

/// The attach command, as one line the operator could also type himself.
pub(crate) fn attach_command(socket: &str, session: &str) -> String {
    format!("tmux -L {socket} attach-session -t {session}")
}

/// The `.command` file an attach opens: a FILE opened with `open` / `x-terminal-emulator` needs no
/// macOS Automation permission (`osascript` does, and a permission dialog is never part of a feature).
pub(crate) fn attach_script(socket: &str, session: &str) -> String {
    format!(
        "#!/bin/sh\n# Written by Mizar — attach to a session running elsewhere.\nexec {}\n",
        attach_command(socket, session)
    )
}

/// Open a terminal attached to that tmux session. Returns the command line that was used, so the
/// UI can show it (and a host with no GUI terminal still learns what to type).
#[tauri::command]
pub async fn attach_tmux_session(socket: String, session: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || attach_blocking(&socket, &session))
        .await
        .map_err(|e| format!("attach_tmux_session task: {e}"))?
}

fn attach_blocking(socket: &str, session: &str) -> Result<String, String> {
    check_tmux_name(socket, "socket")?;
    check_tmux_name(session, "session")?;
    let line = attach_command(socket, session);
    let dir = crate::app_identity::state_dir().ok_or_else(|| "no home directory".to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    let path = dir.join(format!("attach-{session}.command"));
    std::fs::write(&path, attach_script(socket, session))
        .map_err(|e| format!("write {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755));
    }
    #[cfg(target_os = "macos")]
    let spawned = std::process::Command::new("open")
        .args(["-a", "Terminal"])
        .arg(&path)
        .spawn()
        .is_ok();
    #[cfg(all(unix, not(target_os = "macos")))]
    let spawned = ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"]
        .iter()
        .any(|term| {
            std::process::Command::new(term)
                .arg("-e")
                .arg(&path)
                .spawn()
                .is_ok()
        });
    #[cfg(windows)]
    let spawned = false;
    if spawned {
        Ok(line)
    } else {
        // Not an error the operator can act on by retrying — it is the no-GUI-terminal host, and
        // the useful answer is the command itself.
        Err(format!(
            "No terminal could be opened here. Attach by hand with: {line}"
        ))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn b774_ps_elapsed_time_in_every_shape() {
        use super::etime_secs;
        assert_eq!(etime_secs("00:07"), Some(7));
        assert_eq!(etime_secs("  12:34"), Some(754));
        assert_eq!(etime_secs("01:02:03"), Some(3723));
        assert_eq!(etime_secs("2-01:02:03"), Some(2 * 86_400 + 3723));
        assert_eq!(etime_secs("abc"), None);
        assert_eq!(etime_secs("1:2:3:4"), None);
    }

    #[cfg(unix)]
    #[test]
    fn b774_this_process_has_an_identity() {
        let (line, started) =
            super::process_identity(std::process::id() as i32).expect("ps answers for this process");
        assert!(!line.is_empty());
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        assert!(
            started <= now && now - started < 3600,
            "started {started}, now {now}"
        );
    }

    use super::*;

    // VERBATIM shapes (the argv IS the contract this module parses).
    const TMUX_ROW: &str = "  574 tmux -u -L claude-successor -f /Users/_me/.claude-successor/tmux.conf new-session -d -s succ-69e31a75-c390-45db-a0d9-13d810878ef0 -x 200 -y 50 -c /repo -- /usr/bin/env -i HOME=/Users/_me TERM=xterm-256color /Users/_me/.local/bin/claude --session-id 69e31a75-c390-45db-a0d9-13d810878ef0 --dangerously-skip-permissions --model haiku";
    const CLAUDE_ROW: &str = "15687 /Users/_me/.local/bin/claude --resume a171d5ad-3fc2-43b0-af80-9a387e739019 --dangerously-skip-permissions";

    #[test]
    fn a_tmux_hosted_session_is_attachable_and_names_its_socket() {
        let v = classify_ps(TMUX_ROW, "69e31a75-c390-45db-a0d9-13d810878ef0", 1);
        assert!(v.live);
        assert_eq!(v.kind, "tmux");
        assert_eq!(v.tmux_socket.as_deref(), Some("claude-successor"));
        assert_eq!(
            v.tmux_session.as_deref(),
            Some("succ-69e31a75-c390-45db-a0d9-13d810878ef0")
        );
        assert_eq!(v.pid, Some(574));
    }

    #[test]
    fn a_bare_claude_process_is_live_but_not_attachable() {
        let v = classify_ps(CLAUDE_ROW, "a171d5ad-3fc2-43b0-af80-9a387e739019", 1);
        assert!(v.live);
        assert_eq!(v.kind, "process");
        assert_eq!(v.pid, Some(15687));
        assert!(v.tmux_socket.is_none());
    }

    #[test]
    fn the_tmux_holder_outranks_a_bare_pid_for_the_same_uuid() {
        let uuid = "69e31a75-c390-45db-a0d9-13d810878ef0";
        let ps = format!("99 /Users/_me/.local/bin/claude --session-id {uuid}\n{TMUX_ROW}");
        let v = classify_ps(&ps, uuid, 1);
        assert_eq!(v.kind, "tmux");
    }

    #[test]
    fn an_unrelated_uuid_is_free_and_says_so() {
        let v = classify_ps(TMUX_ROW, "00000000-0000-0000-0000-000000000000", 1);
        assert!(!v.live);
        assert_eq!(v.kind, "none");
        assert!(v.detail.contains("No process"));
    }

    #[test]
    fn our_own_pid_never_counts_as_the_holder() {
        let v = classify_ps(CLAUDE_ROW, "a171d5ad-3fc2-43b0-af80-9a387e739019", 15687);
        assert!(!v.live);
    }

    #[test]
    fn a_grep_of_the_uuid_in_a_non_claude_command_is_not_a_session() {
        let row = "42 /bin/cat /tmp/a171d5ad-3fc2-43b0-af80-9a387e739019.log";
        let v = classify_ps(row, "a171d5ad-3fc2-43b0-af80-9a387e739019", 1);
        assert!(!v.live);
    }

    #[test]
    fn panes_are_matched_by_uuid_or_by_pid() {
        let out = "lc-abc\t123\t/usr/bin/env -i claude --session-id 69e31a75\nother\t7\tzsh";
        assert_eq!(find_pane(out, "69e31a75", None), Some(("lc-abc".into(), 123)));
        assert_eq!(find_pane(out, "nope", Some(7)), Some(("other".into(), 7)));
        assert_eq!(find_pane(out, "nope", None), None);
    }

    #[test]
    fn socket_selection_is_bounded_and_prefers_the_named_ones() {
        let entries = vec![
            ("claude-launcher-geo-1".to_string(), 90),
            ("claude-successor".to_string(), 10),
            ("claude-launcher".to_string(), 20),
            ("claude-launcher-geo-2".to_string(), 80),
            ("claude-launcher-geo-3".to_string(), 70),
        ];
        let picked = select_sockets(entries, 4, &["claude-launcher", "claude-successor"]);
        assert_eq!(picked[0], "claude-launcher");
        assert_eq!(picked[1], "claude-successor");
        assert_eq!(picked.len(), 4);
        assert_eq!(picked[2], "claude-launcher-geo-1"); // newest of the rest
    }

    // ---- T1823: Windows has no `ps`, and "could not look" read as "free". VERBATIM
    // `Win32_Process.CommandLine` shapes.
    const WIN_ROW: &str = r#"12180 D:\Tools\.local\bin\claude.exe --session-id bed923cd-d789-4b5e-b2d6-0d4157f5ca9e --dangerously-skip-permissions --effort high"#;
    const WIN_QUOTED_ROW: &str =
        r#"32976 "D:\Tools\.local\bin\claude.exe" --resume e19f1496-07b1-457b-91bc-bd67c8974850"#;

    fn cc(pid: i32, session_id: &str) -> crate::occupancy::CcProcess {
        crate::occupancy::CcProcess {
            pid,
            session_id: session_id.into(),
            cwd: String::new(),
            status: "busy".into(),
            status_updated_at: 0,
            started_at: 0,
            name: String::new(),
            kind: "interactive".into(),
            entrypoint: "cli".into(),
            job_id: None,
        }
    }

    #[test]
    fn b49_a_background_session_is_kind_background_even_when_the_listing_sees_its_pid() {
        let uuid = "e19f1496-07b1-457b-91bc-bd67c8974850";
        let mut bg = cc(32976, uuid);
        bg.kind = "bg".into();
        bg.job_id = Some("e19f1496".into());
        let v = combine(Some(WIN_QUOTED_ROW), Some(&[bg.clone()]), uuid, 1, &|_| true);
        assert!(v.live);
        assert_eq!(v.kind, "background");
        assert!(v.detail.contains("e19f1496"), "{}", v.detail);
        // the same process as an ordinary interactive session stays `process`
        let v = combine(Some(WIN_QUOTED_ROW), Some(&[cc(32976, uuid)]), uuid, 1, &|_| true);
        assert_eq!(v.kind, "process");
    }

    #[test]
    fn t1823_a_windows_command_line_is_a_claude_process() {
        let v = classify_ps(WIN_ROW, "bed923cd-d789-4b5e-b2d6-0d4157f5ca9e", 1);
        assert!(v.live, "a backslash path to claude.exe is claude: {v:?}");
        assert_eq!(v.pid, Some(12180));
        let q = classify_ps(WIN_QUOTED_ROW, "e19f1496-07b1-457b-91bc-bd67c8974850", 1);
        assert!(q.live, "a quoted path to claude.exe is claude: {q:?}");
    }

    #[test]
    fn t1823_no_listing_and_no_registry_is_unknown_never_free() {
        let v = combine(None, None, "bed923cd-d789-4b5e-b2d6-0d4157f5ca9e", 1, &|_| true);
        assert!(!v.live);
        assert_eq!(v.kind, "unknown");
        assert!(v.detail.contains("same transcript"), "{}", v.detail);
    }

    #[test]
    fn t1823_claude_codes_own_registry_finds_a_live_session_without_any_listing() {
        let uuid = "bed923cd-d789-4b5e-b2d6-0d4157f5ca9e";
        let reg = vec![cc(3172, "other"), cc(12180, uuid)];
        let v = combine(None, Some(&reg), uuid, 1, &|pid| pid == 12180);
        assert!(v.live);
        assert_eq!(v.kind, "process");
        assert_eq!(v.pid, Some(12180));
    }

    #[test]
    fn t1819_a_live_session_host_is_kind_host_and_outranks_the_bare_pid() {
        let uuid = "bed923cd-d789-4b5e-b2d6-0d4157f5ca9e";
        let reg = [cc(12180, uuid)];
        let process = combine(None, Some(&reg[..]), uuid, 1, &|pid| pid == 12180);
        assert_eq!(process.kind, "process");
        let v = with_session_host(process.clone(), true);
        assert!(v.live);
        assert_eq!(v.kind, "host");
        assert_eq!(v.pid, Some(12180), "the host's child is the pid that was found");
        assert!(v.detail.contains("attaches"), "{}", v.detail);
        // Nothing could be listed, but the pipe is there: still host, never unknown.
        let unknown = combine(None, None, uuid, 1, &|_| false);
        assert_eq!(with_session_host(unknown, true).kind, "host");
        // No host: the verdict is untouched.
        assert_eq!(with_session_host(process.clone(), false), process);
    }

    #[test]
    fn t1823_a_registry_entry_of_a_dead_pid_or_of_ourselves_is_not_a_holder() {
        let uuid = "bed923cd-d789-4b5e-b2d6-0d4157f5ca9e";
        let dead = combine(None, Some(&[cc(12180, uuid)][..]), uuid, 1, &|_| false);
        assert_eq!(dead.kind, "none");
        let own = combine(None, Some(&[cc(7, uuid)][..]), uuid, 7, &|_| true);
        assert_eq!(own.kind, "none");
    }

    #[test]
    fn t1823_a_readable_listing_that_finds_the_uuid_wins_and_an_empty_one_is_free() {
        let uuid = "bed923cd-d789-4b5e-b2d6-0d4157f5ca9e";
        assert!(combine(Some(WIN_ROW), None, uuid, 1, &|_| true).live);
        assert_eq!(combine(Some(""), None, uuid, 1, &|_| true).kind, "none");
    }

    #[test]
    fn t1823_only_a_plain_uuid_reaches_the_process_query() {
        assert!(is_plain_uuid("bed923cd-d789-4b5e-b2d6-0d4157f5ca9e"));
        assert!(!is_plain_uuid("x' OR Name LIKE '%"));
        assert!(!is_plain_uuid(""));
    }

    #[test]
    fn the_attach_command_is_a_line_he_could_type() {
        assert_eq!(
            attach_command("claude-successor", "succ-1"),
            "tmux -L claude-successor attach-session -t succ-1"
        );
        assert!(attach_script("s", "n").starts_with("#!/bin/sh"));
        // No `osascript` on the attach path.
        assert!(!attach_script("s", "n").contains("osascript"));
    }

    #[test]
    fn b273_only_plain_tmux_names_reach_the_attach_script() {
        for ok in ["claude-launcher", "claude-successor", "succ-1", "lc_abc.1"] {
            assert!(check_tmux_name(ok, "x").is_ok(), "{ok:?}");
        }
        for bad in [
            "",
            "a b",
            "x;rm -rf /",
            "$(id)",
            "a`id`",
            "../x",
            "a/b",
            "-L",
            "a'b",
            "a\"b",
            "a\nb",
        ] {
            assert!(check_tmux_name(bad, "x").is_err(), "{bad:?}");
        }
        assert!(attach_blocking("ok", "x;id").is_err());
        assert!(attach_blocking("$(id)", "ok").is_err());
    }
}
