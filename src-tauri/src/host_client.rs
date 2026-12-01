//! T1819 H3: the launcher's side of the Windows session host (`claude-session-host.exe`). Under
//! `pty_host: host` a session's `claude` runs in its own detached host process; this starts the host
//! (or finds the one running for the uuid) and hands `spawn_session_pty` a `portable_pty::MasterPty`
//! + `Child` pair over its named pipe, so the `sessions.rs` pipeline runs unchanged on top.
//!
//! THE SPAWN (MEASURED by the step-1 probe):
//!   · a TRAMPOLINE (`claude-session-host --trampoline <plan>`) starts the real host and exits, so a
//!     process-tree kill of the launcher does not reach it;
//!   · it is created with `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB`,
//!     leaving the launcher's job (whose `KILL_ON_JOB_CLOSE` would end every session);
//!   · a job forbidding breakaway fails it with os error 5: the direct host then (logged), and the
//!     T1818 banner stays on for the run;
//!   · `IsProcessInJob` on the host's pid is logged;
//!   · the host runs from a copy in the local data dir, named by protocol major and binary hash (a
//!     running exe cannot be overwritten, and Update rebuilds the one next to the launcher), with the
//!     launcher's ConPTY pair beside it, the only place outside System32 the host looks for it.
//!
//! DETACH VS KILL: `Child::kill` on this pair only DETACHES (window closed, Update, crash); closing a
//! TAB ends the session via [`kill_if_hosted`] (`KILL`). TERMINAL QUERIES: the host answers ConPTY's
//! start-up queries itself, so the launcher's own responder stays quiet here (else every answer twice).

use crate::control_token::owner_acl;
use crate::host_protocol::PROTO_MAJOR;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

/// B417 review: the "signal" a hosted session reports when its host is gone (the pipe closed without
/// an `EXITED`). It used to be exit code 1, which reads like Claude Code's own exit 1 - and a session
/// another program took over ends with exactly that. `pty_io::end_status` turns it into `host_gone`.
pub const HOST_GONE_SIGNAL: &str = "session host gone";

/// The host binary's file name, next to the launcher's own exe.
pub const HOST_EXE: &str = "claude-session-host.exe";

pub const DETACHED_PROCESS: u32 = 0x0000_0008;
pub const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
pub const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
/// The creation flags of the trampoline spawn (design § (1) scenario C: `0x01000208`).
pub const TRAMPOLINE_FLAGS: u32 = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB;

/// `JOBOBJECT_BASIC_LIMIT_INFORMATION.LimitFlags` bits that let a member's child leave the job.
pub const JOB_OBJECT_LIMIT_BREAKAWAY_OK: u32 = 0x0000_0800;
pub const JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK: u32 = 0x0000_1000;

const ERROR_ACCESS_DENIED: i32 = 5;

/// Why a session did not get a host.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostError {
    /// No host holds this session and none was started: running it on the direct host is safe.
    Fallback(String),
    /// A host may hold this session (it refused this launcher, or never answered). A direct `claude`
    /// would be a second writer on one transcript, so the spawn fails instead of falling back.
    Refused(String),
}

impl std::fmt::Display for HostError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HostError::Fallback(m) => write!(f, "session host not used: {m}"),
            HostError::Refused(m) => write!(f, "session host refused: {m}"),
        }
    }
}

/// What a failed trampoline spawn means. Error 5 is the MEASURED job-forbids-breakaway case; a failed
/// spawn leaves no host behind, so each is a fallback.
pub fn classify_spawn_error(e: &io::Error) -> HostError {
    if e.raw_os_error() == Some(ERROR_ACCESS_DENIED) {
        HostError::Fallback(format!(
            "the launcher's job does not allow a child to break away ({e}); sessions do not survive \
             the launcher closing"
        ))
    } else {
        HostError::Fallback(format!("the host could not be started ({e})"))
    }
}

/// Can a child of this process leave its job? Outside any job there is nothing to leave.
pub fn job_allows_breakaway(in_job: bool, limit_flags: u32) -> bool {
    !in_job || limit_flags & (JOB_OBJECT_LIMIT_BREAKAWAY_OK | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK) != 0
}

static FELL_BACK: AtomicBool = AtomicBool::new(false);

/// A session of this run got no surviving host (breakaway fallback, or a host inside a job). The
/// T1818 banner reads this, so it never promises survival it did not see.
pub fn fell_back() -> bool {
    FELL_BACK.load(Ordering::Relaxed)
}

pub fn note_fallback() {
    FELL_BACK.store(true, Ordering::Relaxed);
}

/// Where the launcher keeps what the host needs: the `HELLO` token, the versioned exe copies, the
/// plan files (deleted by the host once read) and the host logs.
#[derive(Debug, Clone)]
pub struct HostConfig {
    pub home: PathBuf,
    /// The host binary the copy is made from (next to the launcher's exe).
    pub source_exe: PathBuf,
    /// Start the trampoline with `CREATE_BREAKAWAY_FROM_JOB`: always in the launcher; off only where
    /// the caller's job forbids it and a host is wanted anyway (cargo runs the tests in such a job).
    pub breakaway: bool,
}

/// The host binary shipped next to the running launcher, if it is there.
/// B690 (his Desktop shortcut until 28.11 pointed at `target/release/deps/claude_launcher.exe`): cargo's
/// `deps` folder holds the launcher's binary but not the session host or the ConPTY sidecar beside it,
/// so every session ran without the host ("session host is not available ... using direct") and nothing
/// said why. The warning names the binary to start instead; None outside a `deps` folder. Pure.
pub fn deps_build_warning(exe: &Path) -> Option<String> {
    let dir = exe.parent()?;
    if dir.file_name()? != "deps" {
        return None;
    }
    let name = if cfg!(windows) {
        "claude-launcher.exe"
    } else {
        "claude-launcher"
    };
    let real = dir.parent()?.join(name);
    Some(format!(
        "Mizar was started from cargo's build folder ({}), where the session host is not built beside it:          sessions run without it and end when Mizar closes. Start {} instead.",
        dir.display(),
        real.display()
    ))
}

/// B690: the warning for this running binary, for the window's banner (off the main thread, B686) and
/// the app log.
#[tauri::command(async)]
pub fn launch_warning() -> Option<String> {
    let w = std::env::current_exe().ok().and_then(|e| deps_build_warning(&e));
    // said once in the app log too (the window asks at its start)
    static LOGGED: std::sync::Once = std::sync::Once::new();
    if let Some(w) = &w {
        LOGGED.call_once(|| log::warn!("{w}"));
    }
    w
}

pub fn host_exe_beside_current() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let p = exe.parent()?.join(HOST_EXE);
    p.is_file().then_some(p)
}

/// FNV-1a 64 — names the versioned copy by the binary's content (stable across toolchains).
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, b| {
        (h ^ *b as u64).wrapping_mul(0x0100_0000_01b3)
    })
}

/// `<home>/bin/v<major>-<hash>/claude-session-host.exe`.
pub fn versioned_exe_path(home: &Path, bytes: &[u8]) -> PathBuf {
    home.join("bin")
        .join(format!("v{PROTO_MAJOR}-{:016x}", fnv1a64(bytes)))
        .join(HOST_EXE)
}

/// Copy the host binary to its versioned path (once per build) and return that path, with the ConPTY
/// pair beside it when the source has one.
pub fn versioned_copy(home: &Path, source: &Path) -> io::Result<PathBuf> {
    let bytes = std::fs::read(source)?;
    let target = versioned_exe_path(home, &bytes);
    place_copy(&target, &bytes)?;
    if let (Some(from), Some(to)) = (source.parent(), target.parent()) {
        copy_sidecar(from, to);
    }
    Ok(target)
}

/// The ConPTY pair, in copy order: `conpty.dll` starts `x64/OpenConsole.exe` from its own folder and
/// falls back to conhost without it, so the DLL never lands first.
const SIDECAR_FILES: [&str; 2] = ["x64/OpenConsole.exe", "conpty.dll"];

/// B478 (d): put the ConPTY pair beside the host, so a host does not depend on the folder the launcher
/// was started from to find it. Both files or neither, as `pty::sidecar_conpty_in` counts them. A
/// folder an older build made gets the pair here too. Unlike the exe, the pair is not named by the
/// folder's hash, so a differing file has a lawful reason to stay: a new sidecar beside a running host
/// that holds the old one. A copy that fails is logged and costs only the sidecar: the host then runs
/// on the system ConPTY or the pair it finds, and the session's submit form follows this folder.
fn copy_sidecar(from: &Path, to: &Path) {
    if !crate::pty::sidecar_conpty_in(from) {
        return;
    }
    for rel in SIDECAR_FILES {
        let copied = std::fs::read(from.join(rel)).and_then(|bytes| place_copy(&to.join(rel), &bytes));
        if let Err(e) = copied {
            log::warn!(
                "host_client: {rel} was not copied beside the host in {}: {e}",
                to.display()
            );
            return;
        }
    }
}

/// B478 (d): a bare `LoadLibrary("conpty.dll")` (portable-pty) searches the current folder and `PATH`
/// after the system; the host's current folder is whatever the launcher had. From here on this process
/// loads DLLs by name only from its own folder and System32. The host calls it before anything else.
#[cfg(windows)]
pub fn restrict_dll_search() -> io::Result<()> {
    use windows_sys::Win32::System::LibraryLoader::{
        SetDefaultDllDirectories, LOAD_LIBRARY_SEARCH_APPLICATION_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32,
    };
    let flags = LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32;
    if unsafe { SetDefaultDllDirectories(flags) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Make `target` hold exactly `bytes`, or fail. B478 (g): the bytes decide, not the length: a same-sized
/// file that differs is replaced. The copy is written under a temporary name of its own and renamed
/// into place, so a half-written file is never run. A replace that fails is fine only if `target`
/// holds these bytes anyway (another spawn got there first, a running host locks it). The host exe's
/// folder is named by its hash, so an exe that differs and cannot be replaced has no lawful reason to
/// be there: the error makes the spawn a `HostError::Fallback`, a direct session with the banner.
fn place_copy(target: &Path, bytes: &[u8]) -> io::Result<()> {
    if std::fs::read(target).is_ok_and(|held| held == bytes) {
        return Ok(());
    }
    let dir = target.parent().expect("versioned path has a directory");
    std::fs::create_dir_all(dir)?;
    let name = target.file_name().unwrap_or_default().to_string_lossy();
    let tmp = dir.join(format!("{name}.tmp-{}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, bytes)?;
    if let Err(e) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        if !std::fs::read(target).is_ok_and(|held| held == bytes) {
            return Err(io::Error::new(
                e.kind(),
                format!(
                    "{} differs from its source and could not be replaced: {e}",
                    target.display()
                ),
            ));
        }
    }
    Ok(())
}

/// B478 review: restored sessions spawn at the same time, and on a fresh home each would mint its own
/// token (a host then refuses the others) or lose `create_new` and fall to a direct session.
static TOKEN_MINT: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The `HELLO` token every host of this launcher identity starts with, made on first use in the
/// per-user local data dir (another identity, an audit build, has another dir). B478 (c): the folder
/// and the token are owner-only on Windows; a token an older build wrote gets there on its next read.
pub fn load_or_create_token(home: &Path) -> io::Result<String> {
    let _minting = TOKEN_MINT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let path = home.join("token");
    if let Ok(t) = std::fs::read_to_string(&path) {
        let t = t.trim().to_string();
        if !t.is_empty() {
            owner_acl::restrict_folder(home);
            owner_acl::restrict_file(&path);
            return Ok(t);
        }
    }
    std::fs::create_dir_all(home)?;
    owner_acl::restrict_folder(home);
    let t = crate::control_token::generate_token();
    crate::control_token::write_private(home, "token", &format!("{t}\n"))?;
    Ok(t)
}

/// The COMPLETE env for the host plan: the plan's variables minus its removals, later winning. Keys
/// compare case-insensitively (`Path` / `PATH`); the first spelling is kept.
pub fn complete_env(env: &[(String, String)], remove: &[String]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::with_capacity(env.len());
    for (k, v) in env {
        if remove.iter().any(|r| r.eq_ignore_ascii_case(k)) {
            continue;
        }
        match out.iter_mut().find(|(ok, _)| ok.eq_ignore_ascii_case(k)) {
            Some(slot) => slot.1 = v.clone(),
            None => out.push((k.clone(), v.clone())),
        }
    }
    out
}

/// What [`spawn_or_attach`] hands back.
pub struct Attached {
    pub master: Box<dyn portable_pty::MasterPty + Send>,
    pub child: Box<dyn portable_pty::Child + Send + Sync>,
    pub hello: crate::host_protocol::HelloOk,
    /// `true` = a host that was already running for this uuid (nothing was started).
    pub reattached: bool,
    /// The folder of the host this spawn started. `None` on a re-attach.
    pub started_dir: Option<PathBuf>,
}

/// T1872: a session a host of THIS identity keeps alive, as a relaunched launcher sees it (project,
/// since when, memory). Unreported = `None`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct HostedSession {
    pub session_uuid: String,
    /// The host's own record (newer hosts), else the transcript's `cwd`, else unknown.
    pub cwd: Option<String>,
    /// Epoch milliseconds the host started.
    pub started_at: u64,
    pub claude_pid: Option<u32>,
    pub host_pid: u32,
    /// Working sets of `claude` + its host, bytes. `None` = could not be read (never 0).
    pub memory_bytes: Option<u64>,
    /// `claude` already ended and the host only lingers for its grace period.
    pub exited: bool,
    /// B378: epoch ms of the session's last input or output turn - the newer of its transcript's
    /// mtime (Claude Code appends every turn there) and the host's start. `None` = unknown.
    pub last_activity_ms: Option<u64>,
    /// B523: Claude Code keeps this session in its own background (no host of this launcher):
    /// `host_pid` is 0, Open attaches, End stops it there.
    #[serde(default)]
    pub in_cc_background: bool,
    /// B540: the session's own name - its `/rename` or Claude Code's generated title - filled by the
    /// listing command; `None` = none yet (the row then names the folder).
    #[serde(default)]
    pub title: Option<String>,
    /// B619: what the session is doing, from the one status source (`cc_status`): working,
    /// needs-you, done, idle, stopped, failed; `None` = no witness has it.
    #[serde(default)]
    pub cc_state: Option<String>,
}

/// Did THIS identity start the host of `uuid`? Its hosts log to `<home>/logs/<uuid>.log`; another
/// identity has another home, so the listing never dials a host that would refuse it.
pub fn started_here(home: &Path, uuid: &str) -> bool {
    crate::host_protocol::is_session_uuid(uuid) && home.join("logs").join(format!("{uuid}.log")).is_file()
}

/// A session's working directory from its transcript, wherever Claude Code filed it
/// (`~/.claude/projects/<slug>/<uuid>.jsonl`). `None` before the first message (no transcript yet).
pub fn cwd_from_transcript(projects_root: &Path, uuid: &str) -> Option<String> {
    crate::resume::read_cwd_within(&crate::path::find_transcript(projects_root, uuid)?, 64 * 1024)
}

/// The newest mtime (epoch ms) of a `*.jsonl` directly in `dir`. Directory entries only, no read.
fn newest_jsonl_ms(dir: &Path) -> Option<u64> {
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
        .filter_map(|e| e.metadata().ok()?.modified().ok())
        .filter_map(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .max()
}

/// B378: the newest thing Claude Code wrote for a session's project: the newest `*.jsonl` mtime in
/// its project folder (the host's cwd slug) AND in every folder that holds `<uuid>.jsonl`, plus that
/// uuid's `subagents/`. Deliberately wider than the host's own transcript, which stops changing
/// after `/clear` (the same process moves on to a new session id in the same folder) and while one
/// long subagent works. It only ever errs toward "active": another session in the same project
/// keeps this one alive too. Directory listings and entry metadata only, no file is read.
pub fn project_activity_ms(projects_root: &Path, cwd: Option<&str>, uuid: &str) -> Option<u64> {
    let mut folders: Vec<PathBuf> = Vec::new();
    if let Some(cwd) = cwd.filter(|c| !c.is_empty()) {
        folders.push(projects_root.join(crate::path::claude_project_slug_in(projects_root, Path::new(cwd))));
    }
    let name = format!("{uuid}.jsonl");
    for dir in std::fs::read_dir(projects_root).into_iter().flatten().flatten() {
        let p = dir.path();
        if p.join(&name).is_file() && !folders.contains(&p) {
            folders.push(p);
        }
    }
    folders
        .iter()
        .flat_map(|f| {
            [
                newest_jsonl_ms(f),
                newest_jsonl_ms(&f.join(uuid).join("subagents")),
            ]
        })
        .flatten()
        .max()
}

/// B378: a session's last activity - the newest project activity ([`project_activity_ms`]), never
/// earlier than the host's start (a session nobody has written to since it started is idle since
/// then). `None` = neither is known.
pub fn last_activity_ms(project_activity_ms: Option<u64>, started_at: u64) -> Option<u64> {
    let started = (started_at > 0).then_some(started_at);
    project_activity_ms.max(started)
}

/// B378 (owner's pick 2026-10-26): is an idle background session due for its `/exit`? Never when
/// pinned, never when the setting is off (`idle_hours == 0`), never on an unknown last activity:
/// a session is only ever ended on evidence that it sat idle the whole time.
pub fn idle_exit_due(last_activity_ms: Option<u64>, now_ms: u64, idle_hours: u32, pinned: bool) -> bool {
    if pinned || idle_hours == 0 {
        return false;
    }
    let Some(last) = last_activity_ms else {
        return false;
    };
    now_ms.saturating_sub(last) >= u64::from(idle_hours) * 3_600_000
}

/// B378: a writer that puts each write on the wire as one `INPUT` frame, so the submit sequence a
/// pane writes (`sessions::submit_bytes`, gaps included) reaches a host unchanged.
pub struct InputFrames<W: io::Write>(pub W);

impl<W: io::Write> io::Write for InputFrames<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.write_all(&crate::host_protocol::encode_frame(
            crate::host_protocol::FrameType::Input,
            buf,
        ))?;
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}

/// B378: how long a session must draw nothing before `/exit` is typed into it. A running turn's
/// spinner redraws many times a second; an idle composer draws nothing. The check also closes the
/// gap between the look and the keys.
pub const QUIET_WINDOW: std::time::Duration = std::time::Duration::from_millis(1500);

/// B378: the part of a deadline the keys need: the paste, the 350 ms gap and the Enter must never
/// be split by it (a paste without its Enter leaves `/exit` as a draft).
pub const KEYS_HEADROOM: std::time::Duration = std::time::Duration::from_secs(2);

/// B378: what the one read of the quiet window means. Bytes = the host sent output (or the exit):
/// the screen is changing. A clean close = the host went away. An error after the window = the
/// watchdog cancelled a read that saw nothing: quiet. An error before it = a real failure.
pub fn quiet_after(
    read: io::Result<usize>,
    elapsed: std::time::Duration,
    window: std::time::Duration,
) -> Result<(), String> {
    match read {
        Ok(0) => Err("the host closed the pipe during the quiet check".into()),
        Ok(_) => Err("the screen is still changing (output during the quiet check)".into()),
        Err(_) if elapsed >= window => Ok(()),
        Err(e) => Err(format!("the quiet check failed: {e}")),
    }
}

/// B378: may the keys still go? Only with [`KEYS_HEADROOM`] of the deadline left.
pub fn keys_fit(elapsed: std::time::Duration, deadline: std::time::Duration) -> bool {
    elapsed.saturating_add(KEYS_HEADROOM) <= deadline
}

#[cfg(windows)]
pub(crate) use win::own_user_sid;
#[cfg(windows)]
pub use win::{
    describe_hosted, end_hosted, hosted_uuids, is_hosted, kill_if_hosted, own_job_allows_breakaway,
    spawn_or_attach, type_into_hosted,
};

/// B385: a tmux-hosted session as a "Running in background" row: the folder from the pane (else the
/// transcript), the activity as on Windows, memory from `memory_of(pid)`. Pure but for the callbacks,
/// so it is tested on every platform.
#[cfg_attr(windows, allow(dead_code))] // macOS only (B385); tested everywhere
pub(crate) fn hosted_from_tmux(
    l: &crate::tmux_host::ListedSession,
    projects_root: Option<&Path>,
    memory_of: impl Fn(u32) -> Option<u64>,
) -> HostedSession {
    let started_at = l.created_s.saturating_mul(1000);
    let cwd = l
        .cwd
        .clone()
        .or_else(|| projects_root.and_then(|p| cwd_from_transcript(p, &l.uuid)));
    let activity = projects_root.and_then(|p| project_activity_ms(p, cwd.as_deref(), &l.uuid));
    HostedSession {
        session_uuid: l.uuid.clone(),
        cwd,
        started_at,
        claude_pid: l.pane_pid,
        host_pid: l.server_pid.unwrap_or(0),
        memory_bytes: l.pane_pid.and_then(memory_of),
        exited: l.dead,
        last_activity_ms: last_activity_ms(activity, started_at),
        in_cc_background: false,
        title: None,
        cc_state: None,
    }
}

/// B385: a process's resident memory from `ps -o rss=` (KiB), macOS / Linux.
#[cfg(not(windows))]
fn rss_bytes(pid: u32) -> Option<u64> {
    let out = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse::<u64>()
        .ok()
        .map(|kib| kib * 1024)
}

/// B385: on macOS the sessions live in tmux on this identity's socket (the socket is per identity,
/// so every launcher session on it is this launcher's).
#[cfg(not(windows))]
pub fn list_hosted(_home: &Path) -> Vec<HostedSession> {
    let Some(host) = crate::tmux_host::TmuxHost::detect() else {
        return Vec::new();
    };
    let projects = dirs::home_dir().map(|h| h.join(".claude").join("projects"));
    host.listed_sessions()
        .iter()
        .map(|l| hosted_from_tmux(l, projects.as_deref(), rss_bytes))
        .collect()
}

/// T1872: every live session a host of this identity serves (after a restart three hosts ran on,
/// ~300 MB each, unseen).
#[cfg(windows)]
pub fn list_hosted(home: &Path) -> Vec<HostedSession> {
    hosted_uuids()
        .into_iter()
        .filter(|u| started_here(home, u))
        .filter_map(|u| describe_hosted(home, &u))
        .collect()
}

#[cfg(not(windows))]
pub fn hosted_uuids() -> Vec<String> {
    Vec::new()
}

#[cfg(not(windows))]
pub fn describe_hosted(_home: &Path, _uuid: &str) -> Option<HostedSession> {
    None
}

/// B385: End on macOS kills the tmux session (claude with it), as closing its tab does.
#[cfg(not(windows))]
pub fn end_hosted(_home: &Path, uuid: &str) -> bool {
    crate::tmux_host::kill_session_if_hosted(uuid)
}

#[cfg(not(windows))]
pub fn spawn_or_attach(
    _cfg: &HostConfig,
    _plan: crate::host_protocol::HostPlan,
) -> Result<Attached, HostError> {
    Err(HostError::Fallback("the session host is Windows only".into()))
}

#[cfg(not(windows))]
pub fn kill_if_hosted(_home: &Path, _uuid: &str) -> bool {
    false
}

#[cfg(not(windows))]
pub fn is_hosted(_uuid: &str) -> bool {
    false
}

#[cfg(not(windows))]
pub fn type_into_hosted(
    _home: &Path,
    _uuid: &str,
    _look: impl FnOnce(&[u8], u16, u16) -> Result<(), String>,
    _keys: impl FnOnce(&mut dyn io::Write) -> Result<bool, String>,
) -> bool {
    false
}

#[cfg(not(windows))]
pub fn own_job_allows_breakaway() -> bool {
    false
}

/// Is `bytes` one well-formed binary SID? Revision 1, then the sub-authority count, a 6-byte
/// authority and exactly that many 4-byte sub-authorities.
#[cfg(any(windows, test))]
fn well_formed_sid(bytes: &[u8]) -> bool {
    bytes.len() >= 8 && bytes[0] == 1 && bytes.len() == 8 + 4 * bytes[1] as usize
}

/// B418 (1): does the session pipe's server run as this user? Both SIDs in their binary form (a
/// binary SID is canonical, so byte equality is `EqualSid`). Fail-closed: an unknown or malformed
/// SID on either side is never a match. Pure, so the decision is testable without a second account.
#[cfg(any(windows, test))]
pub(crate) fn same_user_sid(server: Option<&[u8]>, own: Option<&[u8]>) -> bool {
    match (server, own) {
        (Some(s), Some(o)) => well_formed_sid(s) && well_formed_sid(o) && s == o,
        _ => false,
    }
}

/// B418 (1): the verdict on a connected pipe's owner. `Err` names the cause, so the caller refuses
/// in words instead of treating the session as unhosted (which started a second host that could not
/// take the pipe name and timed out). Pure.
#[cfg(any(windows, test))]
pub(crate) fn pipe_owner_verdict(server: Result<&[u8], &str>, own: Option<&[u8]>) -> Result<(), String> {
    let Some(own) = own else {
        return Err("this process's own account could not be read".into());
    };
    match server {
        Err(e) => Err(format!("its server's account could not be read: {e}")),
        Ok(s) if same_user_sid(Some(s), Some(own)) => Ok(()),
        Ok(_) => Err("its server runs as another account".into()),
    }
}

/// A value read once and kept, but only once the read succeeds: a failed read is retried next time.
#[cfg(any(windows, test))]
fn cached_or_retry<T, E: std::fmt::Display>(
    cell: &std::sync::OnceLock<T>,
    read: impl FnOnce() -> Result<T, E>,
) -> Option<&T> {
    if let Some(v) = cell.get() {
        return Some(v);
    }
    match read() {
        Ok(v) => Some(cell.get_or_init(|| v)),
        Err(e) => {
            log::warn!("host_client: this process's user SID could not be read ({e}); retried next time");
            None
        }
    }
}

#[cfg(windows)]
mod win;

#[cfg(test)]
mod tests;

#[cfg(test)]
mod tmux_hosted_tests;
