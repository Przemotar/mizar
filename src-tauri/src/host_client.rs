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
}

/// Did THIS identity start the host of `uuid`? Its hosts log to `<home>/logs/<uuid>.log`; another
/// identity has another home, so the listing never dials a host that would refuse it.
pub fn started_here(home: &Path, uuid: &str) -> bool {
    crate::host_protocol::is_session_uuid(uuid) && home.join("logs").join(format!("{uuid}.log")).is_file()
}

/// The first `cwd` a Claude Code transcript records (every user / assistant row carries one).
pub fn cwd_from_jsonl_head(text: &str) -> Option<String> {
    text.lines().take(200).find_map(|line| {
        let v: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
        v.get("cwd")?
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    })
}

/// A session's working directory from its transcript, wherever Claude Code filed it
/// (`~/.claude/projects/<slug>/<uuid>.jsonl`). `None` before the first message (no transcript yet).
pub fn cwd_from_transcript(projects_root: &Path, uuid: &str) -> Option<String> {
    let name = format!("{uuid}.jsonl");
    for dir in std::fs::read_dir(projects_root).ok()?.flatten() {
        let p = dir.path().join(&name);
        if let Ok(f) = std::fs::File::open(&p) {
            use std::io::Read;
            let mut head = Vec::with_capacity(64 * 1024);
            let _ = f.take(64 * 1024).read_to_end(&mut head);
            if let Some(cwd) = cwd_from_jsonl_head(&String::from_utf8_lossy(&head)) {
                return Some(cwd);
            }
        }
    }
    None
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
mod win {
    use super::*;
    use crate::host_protocol::*;
    use portable_pty::{Child, ChildKiller, ExitStatus, MasterPty, PtySize};
    use std::fs::OpenOptions;
    use std::io::{Read, Write};
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::IntoRawHandle;
    use std::os::windows::process::CommandExt;
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_BROKEN_PIPE, ERROR_IO_PENDING, FALSE, HANDLE, TRUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile, FILE_FLAG_OVERLAPPED};
    use windows_sys::Win32::System::JobObjects::{
        IsProcessInJob, JobObjectExtendedLimitInformation, QueryInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    };
    use windows_sys::Win32::System::Threading::{
        CreateEventW, GetCurrentProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

    const ERROR_FILE_NOT_FOUND: i32 = 2;
    const ERROR_PIPE_BUSY: i32 = 231;
    const SECURITY_IDENTIFICATION: u32 = 1 << 16;
    /// How long a freshly started host may take to create its pipe and answer `HELLO`.
    const HOST_ANSWER_TIMEOUT: Duration = Duration::from_secs(15);

    // ------------------------------------------------------------ the pipe (overlapped)

    /// The client end, overlapped: the reader sits in a read while keys and resizes are written.
    struct PipeConn(HANDLE);
    unsafe impl Send for PipeConn {}
    unsafe impl Sync for PipeConn {}

    impl Drop for PipeConn {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    fn overlapped(h: HANDLE, start: impl FnOnce(*mut OVERLAPPED) -> i32) -> io::Result<u32> {
        unsafe {
            let event = CreateEventW(std::ptr::null(), TRUE, 0, std::ptr::null());
            if event.is_null() {
                return Err(io::Error::last_os_error());
            }
            let mut ov: OVERLAPPED = std::mem::zeroed();
            ov.hEvent = event;
            let ok = start(&mut ov);
            let result = if ok == 0 && GetLastError() != ERROR_IO_PENDING {
                Err(io::Error::last_os_error())
            } else {
                let mut n = 0u32;
                if GetOverlappedResult(h, &ov, &mut n, TRUE) == 0 {
                    Err(io::Error::last_os_error())
                } else {
                    Ok(n)
                }
            };
            CloseHandle(event);
            result
        }
    }

    impl PipeConn {
        fn read(&self, buf: &mut [u8]) -> io::Result<usize> {
            let len = buf.len().min(u32::MAX as usize) as u32;
            match overlapped(self.0, |ov| unsafe {
                ReadFile(self.0, buf.as_mut_ptr(), len, std::ptr::null_mut(), ov)
            }) {
                Ok(n) => Ok(n as usize),
                Err(e) if e.raw_os_error() == Some(ERROR_BROKEN_PIPE as i32) => Ok(0),
                Err(e) => Err(e),
            }
        }
        fn write_all(&self, mut data: &[u8]) -> io::Result<()> {
            while !data.is_empty() {
                let len = data.len().min(1 << 20) as u32;
                let n = overlapped(self.0, |ov| unsafe {
                    WriteFile(self.0, data.as_ptr(), len, std::ptr::null_mut(), ov)
                })?;
                if n == 0 {
                    return Err(io::Error::new(io::ErrorKind::WriteZero, "pipe accepted 0 bytes"));
                }
                data = &data[n as usize..];
            }
            Ok(())
        }
        /// Wake a thread blocked in `read` on this handle.
        fn cancel(&self) {
            unsafe { CancelIoEx(self.0, std::ptr::null()) };
        }
    }

    struct ConnRead<'a>(&'a PipeConn);
    impl Read for ConnRead<'_> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.0.read(buf)
        }
    }

    /// The user SID of a process's token, in binary form.
    fn process_user_sid(process: HANDLE) -> io::Result<Vec<u8>> {
        use windows_sys::Win32::Security::{
            GetLengthSid, GetTokenInformation, IsValidSid, TokenUser, TOKEN_QUERY, TOKEN_USER,
        };
        use windows_sys::Win32::System::Threading::OpenProcessToken;
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut len = 0u32;
            GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut len);
            // u64 storage: TOKEN_USER starts with a pointer and must be pointer-aligned.
            let mut buf = vec![0u64; (len as usize).div_ceil(8).max(1)];
            let ok = GetTokenInformation(
                token,
                TokenUser,
                buf.as_mut_ptr().cast(),
                (buf.len() * 8) as u32,
                &mut len,
            );
            let result = if ok == 0 {
                Err(io::Error::last_os_error())
            } else {
                let user = &*(buf.as_ptr() as *const TOKEN_USER);
                let sid = user.User.Sid;
                if sid.is_null() || IsValidSid(sid) == 0 {
                    Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "the token carries no valid user SID",
                    ))
                } else {
                    let n = GetLengthSid(sid) as usize;
                    Ok(std::slice::from_raw_parts(sid as *const u8, n).to_vec())
                }
            };
            CloseHandle(token);
            result
        }
    }

    /// This process's user SID, kept once read. `None` when it cannot be read (then no pipe is
    /// trusted this time; the next call reads again).
    pub(crate) fn own_user_sid() -> Option<&'static [u8]> {
        static OWN: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
        cached_or_retry(&OWN, || process_user_sid(unsafe { GetCurrentProcess() })).map(Vec::as_slice)
    }

    /// B418 (1): the user SID of the process serving the pipe this handle is connected to.
    fn pipe_server_sid(pipe: HANDLE) -> io::Result<Vec<u8>> {
        use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
        unsafe {
            let mut pid = 0u32;
            if GetNamedPipeServerProcessId(pipe, &mut pid) == 0 {
                return Err(io::Error::last_os_error());
            }
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
            if process.is_null() {
                return Err(io::Error::last_os_error());
            }
            let sid = process_user_sid(process);
            CloseHandle(process);
            sid
        }
    }

    /// Log a foreign pipe once per session, not on every look of the background-sessions listing.
    fn warn_foreign_pipe_once(uuid: &str, why: &str) {
        static WARNED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
        let mut warned = WARNED.lock().unwrap_or_else(|p| p.into_inner());
        if !warned.iter().any(|u| u == uuid) {
            warned.push(uuid.to_string());
            log::warn!(
                "host_client: the pipe of session {uuid} is not served by this user ({why}) - refused; \
                 nothing is sent to it"
            );
        }
    }

    /// Open the session's pipe. `Ok(None)` = no host serves it. B418 (1): a pipe whose server does
    /// not run as this user (or whose owner cannot be read) is `Err(PermissionDenied)` naming the
    /// cause, closed before a byte is written: no token, no keys, and no second host started for a
    /// name that is taken.
    fn open_pipe(uuid: &str) -> io::Result<Option<PipeConn>> {
        let name = pipe_name(uuid)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "not a session uuid"))?;
        let t0 = Instant::now();
        loop {
            match OpenOptions::new()
                .read(true)
                .write(true)
                .custom_flags(FILE_FLAG_OVERLAPPED)
                // The host may identify this client, never act as it.
                .security_qos_flags(SECURITY_IDENTIFICATION)
                .open(&name)
            {
                Ok(f) => {
                    let conn = PipeConn(f.into_raw_handle() as HANDLE);
                    let server = pipe_server_sid(conn.0).map_err(|e| e.to_string());
                    let verdict =
                        pipe_owner_verdict(server.as_deref().map_err(String::as_str), own_user_sid());
                    return match verdict {
                        Ok(()) => Ok(Some(conn)),
                        Err(why) => {
                            warn_foreign_pipe_once(uuid, &why);
                            // Dropping `conn` closes our end before a single byte is written.
                            drop(conn);
                            Err(io::Error::new(
                                io::ErrorKind::PermissionDenied,
                                format!("the pipe of session {uuid} is not served by this user: {why}"),
                            ))
                        }
                    };
                }
                Err(e) if e.raw_os_error() == Some(ERROR_FILE_NOT_FOUND) => return Ok(None),
                // Every instance busy: the host re-arms a new one right after each connect.
                Err(e)
                    if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && t0.elapsed() < Duration::from_secs(5) =>
                {
                    std::thread::sleep(Duration::from_millis(50))
                }
                Err(e) => return Err(e),
            }
        }
    }

    /// Connect and say `HELLO`. `Ok(None)` = no host for this uuid.
    fn connect(uuid: &str, token: &str) -> Result<Option<(PipeConn, HelloOk)>, HostError> {
        let conn = match open_pipe(uuid) {
            Ok(Some(c)) => c,
            Ok(None) => return Ok(None),
            Err(e) => return Err(HostError::Refused(format!("its pipe could not be opened: {e}"))),
        };
        let ok = say_hello(&conn, token)?;
        Ok(Some((conn, ok)))
    }

    /// `HELLO` on an open pipe, and the host's answer.
    fn say_hello(conn: &PipeConn, token: &str) -> Result<HelloOk, HostError> {
        let hello = Hello {
            proto_major: PROTO_MAJOR,
            proto_minor: PROTO_MINOR,
            launcher_version: env!("CARGO_PKG_VERSION").into(),
            token: token.into(),
        };
        conn.write_all(&encode_json(FrameType::Hello, &hello))
            .map_err(|e| HostError::Refused(format!("HELLO could not be sent: {e}")))?;
        let reply = read_frame(&mut ConnRead(conn))
            .map_err(|e| HostError::Refused(format!("no answer to HELLO: {e}")))?
            .ok_or_else(|| HostError::Refused("the host closed the pipe after HELLO".into()))?;
        match reply.kind {
            FrameType::HelloOk => {
                let ok: HelloOk = decode_json(&reply).map_err(|e| HostError::Refused(e.to_string()))?;
                accept_hello_ok(&ok).map_err(|r| HostError::Refused(r.reason))?;
                Ok(ok)
            }
            FrameType::Error => {
                let r: Refusal = decode_json(&reply).unwrap_or(Refusal {
                    reason: "unreadable refusal".into(),
                });
                Err(HostError::Refused(format!(
                    "a host for this session is running but refused this launcher ({})",
                    r.reason
                )))
            }
            other => Err(HostError::Refused(format!("unexpected {other:?} after HELLO"))),
        }
    }

    // ------------------------------------------------------------ jobs

    /// Whether the launcher's own job lets its children leave; unknown reads as "try" (the spawn
    /// then answers with error 5).
    pub fn own_job_allows_breakaway() -> bool {
        unsafe {
            let mut in_job = FALSE;
            if IsProcessInJob(GetCurrentProcess(), std::ptr::null_mut(), &mut in_job) == 0 {
                return true;
            }
            if in_job == FALSE {
                return true;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            // A null job handle = the job this process is in (its immediate job when nested).
            let ok = QueryInformationJobObject(
                std::ptr::null_mut(),
                JobObjectExtendedLimitInformation,
                (&mut info as *mut JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                std::ptr::null_mut(),
            );
            if ok == 0 {
                return true;
            }
            job_allows_breakaway(true, info.BasicLimitInformation.LimitFlags)
        }
    }

    fn process_in_job(pid: u32) -> Option<bool> {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
            if h.is_null() {
                return None;
            }
            let mut in_job = FALSE;
            let ok = IsProcessInJob(h, std::ptr::null_mut(), &mut in_job);
            CloseHandle(h);
            (ok != 0).then_some(in_job != FALSE)
        }
    }

    // ------------------------------------------------------------ the pty pair over the pipe

    #[derive(Default)]
    struct EndState {
        exited: Option<u32>,
        /// The pipe ended without `EXITED`: the host itself is gone, and its session with it.
        gone: bool,
    }

    struct Shared {
        conn: PipeConn,
        write_lock: Mutex<()>,
        size: Mutex<PtySize>,
        end: Mutex<EndState>,
        end_cv: Condvar,
        detached: AtomicBool,
        reader_taken: AtomicBool,
        writer_taken: AtomicBool,
        claude_pid: Option<u32>,
        uuid: String,
    }

    impl Shared {
        fn send(&self, frame: &[u8]) -> io::Result<()> {
            let _g = self.write_lock.lock().unwrap_or_else(|p| p.into_inner());
            self.conn.write_all(frame)
        }
        /// Leave the session running and stop viewing it.
        fn detach(&self) {
            if self.detached.swap(true, Ordering::SeqCst) {
                return;
            }
            let _ = self.send(&encode_frame(FrameType::Detach, &[]));
            self.conn.cancel();
            self.end_cv.notify_all();
            log::info!(
                "host_client: detached from session {} (it keeps running)",
                self.uuid
            );
        }
        fn finish(&self, f: impl FnOnce(&mut EndState)) {
            f(&mut self.end.lock().unwrap_or_else(|p| p.into_inner()));
            self.end_cv.notify_all();
        }
    }

    struct HostReader {
        s: Arc<Shared>,
        pending: Vec<u8>,
        pos: usize,
        /// Output up to this seq arrived in the replay; a live chunk at or below it is a duplicate.
        replay_seq: u64,
    }

    impl Read for HostReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            loop {
                if self.pos < self.pending.len() {
                    let n = buf.len().min(self.pending.len() - self.pos);
                    buf[..n].copy_from_slice(&self.pending[self.pos..self.pos + n]);
                    self.pos += n;
                    return Ok(n);
                }
                if self.s.detached.load(Ordering::SeqCst) {
                    return Ok(0);
                }
                let frame = match read_frame(&mut ConnRead(&self.s.conn)) {
                    Ok(Some(f)) => f,
                    Ok(None) | Err(_) => {
                        if !self.s.detached.load(Ordering::SeqCst) {
                            self.s.finish(|e| e.gone = true);
                        }
                        return Ok(0);
                    }
                };
                match frame.kind {
                    FrameType::Replay | FrameType::Output => {
                        let Ok((seq, bytes)) = decode_seq(&frame.payload) else {
                            continue;
                        };
                        if frame.kind == FrameType::Replay {
                            self.replay_seq = seq;
                        } else if seq <= self.replay_seq {
                            continue;
                        }
                        self.pending = bytes.to_vec();
                        self.pos = 0;
                    }
                    FrameType::Exited => {
                        let code = decode_json::<Exited>(&frame).map(|e| e.code).unwrap_or(1);
                        self.s.finish(|e| e.exited = Some(code));
                        return Ok(0);
                    }
                    _ => {}
                }
            }
        }
    }

    struct HostWriter(Arc<Shared>);
    impl Write for HostWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            if self.0.detached.load(Ordering::SeqCst) {
                return Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "detached from the session host",
                ));
            }
            self.0.send(&encode_frame(FrameType::Input, buf))?;
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    struct HostMaster(Arc<Shared>);

    impl MasterPty for HostMaster {
        fn resize(&self, size: PtySize) -> Result<(), anyhow::Error> {
            self.0.send(&encode_json(
                FrameType::Resize,
                &Resize {
                    cols: size.cols,
                    rows: size.rows,
                },
            ))?;
            *self.0.size.lock().unwrap_or_else(|p| p.into_inner()) = size;
            Ok(())
        }
        fn get_size(&self) -> Result<PtySize, anyhow::Error> {
            Ok(*self.0.size.lock().unwrap_or_else(|p| p.into_inner()))
        }
        fn try_clone_reader(&self) -> Result<Box<dyn Read + Send>, anyhow::Error> {
            if self.0.reader_taken.swap(true, Ordering::SeqCst) {
                anyhow::bail!("the session host stream has one reader");
            }
            Ok(Box::new(HostReader {
                s: Arc::clone(&self.0),
                pending: Vec::new(),
                pos: 0,
                replay_seq: 0,
            }))
        }
        fn take_writer(&self) -> Result<Box<dyn Write + Send>, anyhow::Error> {
            if self.0.writer_taken.swap(true, Ordering::SeqCst) {
                anyhow::bail!("the writer was already taken");
            }
            Ok(Box::new(HostWriter(Arc::clone(&self.0))))
        }
    }

    struct HostChild(Arc<Shared>);

    impl std::fmt::Debug for HostChild {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(
                f,
                "HostChild({}, claude pid {:?})",
                self.0.uuid, self.0.claude_pid
            )
        }
    }

    impl ChildKiller for HostChild {
        /// DETACH, never an end: see the module doc (closing a tab sends `KILL` separately).
        fn kill(&mut self) -> io::Result<()> {
            self.0.detach();
            Ok(())
        }
        fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
            Box::new(HostChild(Arc::clone(&self.0)))
        }
    }

    impl Child for HostChild {
        fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
            let e = self.0.end.lock().unwrap_or_else(|p| p.into_inner());
            Ok(match (e.exited, e.gone) {
                (Some(code), _) => Some(ExitStatus::with_exit_code(code)),
                (None, true) => Some(ExitStatus::with_signal(super::HOST_GONE_SIGNAL)),
                (None, false) => None,
            })
        }
        fn wait(&mut self) -> io::Result<ExitStatus> {
            let mut e = self.0.end.lock().unwrap_or_else(|p| p.into_inner());
            loop {
                if let Some(code) = e.exited {
                    return Ok(ExitStatus::with_exit_code(code));
                }
                if e.gone {
                    return Ok(ExitStatus::with_signal(super::HOST_GONE_SIGNAL));
                }
                if self.0.detached.load(Ordering::SeqCst) {
                    return Err(io::Error::other(
                        "detached: the session is still running in its host",
                    ));
                }
                e = self.0.end_cv.wait(e).unwrap_or_else(|p| p.into_inner());
            }
        }
        fn process_id(&self) -> Option<u32> {
            self.0.claude_pid
        }
        fn as_raw_handle(&self) -> Option<std::os::windows::io::RawHandle> {
            None
        }
    }

    fn attach(conn: PipeConn, hello: HelloOk, reattached: bool) -> Result<Attached, HostError> {
        conn.write_all(&encode_json(FrameType::Attach, &Attach { since_seq: None }))
            .map_err(|e| HostError::Refused(format!("ATTACH could not be sent: {e}")))?;
        match process_in_job(hello.host_pid) {
            Some(true) => {
                note_fallback();
                log::warn!(
                    "host_client: IsProcessInJob(host pid {}) = true — the host is inside a job, so \
                     session {} may not survive the launcher closing",
                    hello.host_pid,
                    hello.session_uuid
                );
            }
            v => log::info!(
                "host_client: IsProcessInJob(host pid {}) = {v:?} (session {}, {})",
                hello.host_pid,
                hello.session_uuid,
                if reattached { "re-attached" } else { "new host" }
            ),
        }
        let shared = Arc::new(Shared {
            conn,
            write_lock: Mutex::new(()),
            size: Mutex::new(PtySize {
                rows: hello.rows,
                cols: hello.cols,
                pixel_width: 0,
                pixel_height: 0,
            }),
            end: Mutex::new(EndState::default()),
            end_cv: Condvar::new(),
            detached: AtomicBool::new(false),
            reader_taken: AtomicBool::new(false),
            writer_taken: AtomicBool::new(false),
            claude_pid: hello.claude_pid,
            uuid: hello.session_uuid.clone(),
        });
        Ok(Attached {
            master: Box::new(HostMaster(Arc::clone(&shared))),
            child: Box::new(HostChild(shared)),
            hello,
            reattached,
            started_dir: None,
        })
    }

    fn wait_pipe_gone(uuid: &str, within: Duration) -> bool {
        let t0 = Instant::now();
        while t0.elapsed() < within {
            if !is_hosted(uuid) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        !is_hosted(uuid)
    }

    /// Is a host of this launcher's protocol major serving this session? (The pipe listing.)
    pub fn is_hosted(uuid: &str) -> bool {
        std::fs::read_dir(r"\\.\pipe\")
            .map(|rd| {
                rd.flatten()
                    .any(|e| session_from_pipe_entry(&e.file_name().to_string_lossy()) == Some(uuid))
            })
            .unwrap_or(false)
    }

    /// Attach to the host already running this session, or start one for it.
    pub fn spawn_or_attach(cfg: &HostConfig, mut plan: HostPlan) -> Result<Attached, HostError> {
        let uuid = plan.session_uuid.clone();
        if pipe_name(&uuid).is_none() {
            return Err(HostError::Fallback(format!("not a session uuid: {uuid:?}")));
        }
        let token = load_or_create_token(&cfg.home)
            .map_err(|e| HostError::Fallback(format!("token under {}: {e}", cfg.home.display())))?;

        // 1. A host that is already running this session: re-attach, start nothing.
        if let Some((conn, hello)) = connect(&uuid, &token)? {
            if hello.exited.is_none() {
                log::info!(
                    "host_client: re-attaching to session {uuid} (host pid {}, claude pid {:?})",
                    hello.host_pid,
                    hello.claude_pid
                );
                return attach(conn, hello, true);
            }
            // Its claude ended and the host is only lingering to show why: end it, start afresh.
            let _ = conn.write_all(&encode_json(
                FrameType::Kill,
                &Kill {
                    reason: "a new spawn for an ended session".into(),
                },
            ));
            drop(conn);
            if !wait_pipe_gone(&uuid, Duration::from_secs(8)) {
                return Err(HostError::Refused(format!(
                    "the ended host of session {uuid} did not leave"
                )));
            }
        }

        // 2. Start one: versioned copy, plan file, trampoline.
        let exe = versioned_copy(&cfg.home, &cfg.source_exe)
            .map_err(|e| HostError::Fallback(format!("copy of {}: {e}", cfg.source_exe.display())))?;
        plan.token = token.clone();
        if plan.log_path.is_empty() {
            let logs = cfg.home.join("logs");
            let _ = std::fs::create_dir_all(&logs);
            plan.log_path = logs.join(format!("{uuid}.log")).to_string_lossy().into_owned();
        }
        let plans = cfg.home.join("plans");
        std::fs::create_dir_all(&plans)
            .map_err(|e| HostError::Fallback(format!("plan dir {}: {e}", plans.display())))?;
        let plan_path = plans.join(format!("{uuid}.json"));
        let plan_text = serde_json::to_string(&plan).expect("a plan serialises");
        crate::control_token::write_private(&plans, &format!("{uuid}.json"), &plan_text)
            .map_err(|e| HostError::Fallback(format!("plan file {}: {e}", plan_path.display())))?;
        let flags = if cfg.breakaway {
            TRAMPOLINE_FLAGS
        } else {
            TRAMPOLINE_FLAGS & !CREATE_BREAKAWAY_FROM_JOB
        };
        let status = std::process::Command::new(&exe)
            .arg("--trampoline")
            .arg(&plan_path)
            .creation_flags(flags)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        match status {
            Ok(s) if s.success() => {}
            Ok(s) => {
                let _ = std::fs::remove_file(&plan_path);
                return Err(HostError::Fallback(format!("the trampoline ended with {s}")));
            }
            Err(e) => {
                let _ = std::fs::remove_file(&plan_path);
                return Err(classify_spawn_error(&e));
            }
        }
        log::info!(
            "host_client: started a host for session {uuid} from {} (flags {flags:#010x})",
            exe.display()
        );

        // 3. Wait for it to answer.
        let t0 = Instant::now();
        while t0.elapsed() < HOST_ANSWER_TIMEOUT {
            if let Some((conn, hello)) = connect(&uuid, &token)? {
                let started_dir = exe.parent().map(Path::to_path_buf);
                return attach(conn, hello, false).map(|a| Attached { started_dir, ..a });
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        if plan_path.exists() {
            // The host never read its plan: nothing started.
            let _ = std::fs::remove_file(&plan_path);
            return Err(HostError::Fallback(format!(
                "the host for session {uuid} never started (log: {})",
                plan.log_path
            )));
        }
        Err(HostError::Refused(format!(
            "the host for session {uuid} read its plan but did not answer within {} s (log: {})",
            HOST_ANSWER_TIMEOUT.as_secs(),
            plan.log_path
        )))
    }

    /// T1872: the session uuids of every host of this protocol major (the pipe listing).
    pub fn hosted_uuids() -> Vec<String> {
        let mut out: Vec<String> = std::fs::read_dir(r"\\.\pipe\")
            .map(|rd| {
                rd.flatten()
                    .filter_map(|e| {
                        session_from_pipe_entry(&e.file_name().to_string_lossy()).map(str::to_string)
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.sort();
        out.dedup();
        out
    }

    /// Working set of one process, bytes.
    fn working_set(pid: u32) -> Option<u64> {
        use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
        use windows_sys::Win32::System::Threading::PROCESS_VM_READ;
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, FALSE, pid);
            if h.is_null() {
                return None;
            }
            let mut c: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
            c.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            let ok = K32GetProcessMemoryInfo(h, &mut c, c.cb);
            CloseHandle(h);
            (ok != 0).then_some(c.WorkingSetSize as u64)
        }
    }

    /// T1872: what the host of `uuid` says about its session; `None` when no host of this identity
    /// answers. A look, never an attach: HELLO, then DETACH.
    pub fn describe_hosted(home: &Path, uuid: &str) -> Option<HostedSession> {
        let token = std::fs::read_to_string(home.join("token")).ok()?;
        let (conn, hello) = connect(uuid, token.trim()).ok()??;
        let _ = conn.write_all(&encode_frame(FrameType::Detach, &[]));
        drop(conn);
        let memory = match (
            hello.claude_pid.and_then(working_set),
            working_set(hello.host_pid),
        ) {
            (Some(a), Some(b)) => Some(a + b),
            (Some(a), None) | (None, Some(a)) => Some(a),
            (None, None) => None,
        };
        let projects = dirs::home_dir().map(|h| h.join(".claude").join("projects"));
        let cwd = hello
            .cwd
            .clone()
            .or_else(|| projects.as_deref().and_then(|p| cwd_from_transcript(p, uuid)));
        let activity = projects
            .as_deref()
            .and_then(|p| project_activity_ms(p, cwd.as_deref(), uuid));
        Some(HostedSession {
            session_uuid: hello.session_uuid,
            cwd,
            started_at: hello.started_at,
            claude_pid: hello.claude_pid,
            host_pid: hello.host_pid,
            memory_bytes: memory,
            exited: hello.exited.is_some(),
            last_activity_ms: last_activity_ms(activity, hello.started_at),
            in_cc_background: false,
            title: None,
        })
    }

    /// T1872: END a background session: `KILL` to its host, then wait for the pipe to go. `true` only
    /// when it is measurably gone.
    pub fn end_hosted(home: &Path, uuid: &str) -> bool {
        if !kill_if_hosted(home, uuid) {
            return false;
        }
        wait_pipe_gone(uuid, Duration::from_secs(10))
    }

    /// Closing a TAB ends the session: send its host `KILL`. `false` = no host of this launcher
    /// serves that uuid (the direct host, or another launcher identity's host).
    pub fn kill_if_hosted(home: &Path, uuid: &str) -> bool {
        if pipe_name(uuid).is_none() || !is_hosted(uuid) {
            return false;
        }
        let Ok(token) = std::fs::read_to_string(home.join("token")) else {
            return false;
        };
        match connect(uuid, token.trim()) {
            Ok(Some((conn, _))) => {
                let sent = conn
                    .write_all(&encode_json(
                        FrameType::Kill,
                        &Kill {
                            reason: "close tab".into(),
                        },
                    ))
                    .is_ok();
                log::info!("host_client: KILL sent to the host of session {uuid} (ok={sent})");
                sent
            }
            Ok(None) => false,
            Err(e) => {
                log::warn!("host_client: KILL for session {uuid} not sent: {e}");
                false
            }
        }
    }

    /// One frame per write on the pipe, for [`InputFrames`].
    struct ConnWrite<'a>(&'a PipeConn);
    impl Write for ConnWrite<'_> {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.write_all(buf)?;
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// B378: the longest a look-then-type may hold the pipe (the keys take ~0.4 s of it).
    const TYPE_DEADLINE: Duration = Duration::from_secs(10);

    /// Run `f` with a watchdog: past `within`, every pending read / write on `conn` is cancelled
    /// (again every 100 ms until `f` returns), so a wedged host fails the call instead of hanging it.
    fn with_deadline<T>(conn: &PipeConn, within: Duration, f: impl FnOnce() -> T) -> T {
        use std::sync::mpsc::{channel, RecvTimeoutError};
        let (done, wait) = channel::<()>();
        std::thread::scope(|s| {
            s.spawn(move || {
                let mut limit = within;
                while wait.recv_timeout(limit) == Err(RecvTimeoutError::Timeout) {
                    conn.cancel();
                    limit = Duration::from_millis(100);
                }
            });
            let out = f();
            drop(done);
            out
        })
    }

    /// B378: type into a background session the way a person would, after LOOKING at it: HELLO,
    /// ATTACH, the replay of the host's ring (the screen as drawn), `look` judges it at the host's
    /// own size, [`QUIET_WINDOW`] with no output at all, at least [`KEYS_HEADROOM`] of the deadline
    /// left, then the keys as `INPUT` frames, then `DETACH`. ATTACH only snapshots the ring
    /// and gives this viewer a seat (`claude-session-host.rs` `serve`): it never resizes the
    /// ConPTY, and a seat that is not read is dropped by the host (`try_send`), never waited on.
    /// `true` = the keys were written; `false` = no host of this launcher serves the uuid, its
    /// `claude` already ended, `look` refused, a frame failed, or [`TYPE_DEADLINE`] passed.
    pub fn type_into_hosted(
        home: &Path,
        uuid: &str,
        look: impl FnOnce(&[u8], u16, u16) -> Result<(), String>,
        keys: impl FnOnce(&mut dyn io::Write) -> Result<bool, String>,
    ) -> bool {
        if pipe_name(uuid).is_none() || !is_hosted(uuid) {
            return false;
        }
        let Ok(token) = std::fs::read_to_string(home.join("token")) else {
            return false;
        };
        let conn = match open_pipe(uuid) {
            Ok(Some(c)) => c,
            Ok(None) => return false,
            Err(e) => {
                log::warn!("host_client: session {uuid}: its pipe could not be opened: {e}");
                return false;
            }
        };
        let t0 = Instant::now();
        let look_then_type = || -> Result<bool, String> {
            let hello = say_hello(&conn, token.trim()).map_err(|e| e.to_string())?;
            if hello.exited.is_some() {
                return Err("its claude already ended".into());
            }
            conn.write_all(&encode_json(FrameType::Attach, &Attach { since_seq: None }))
                .map_err(|e| format!("ATTACH could not be sent: {e}"))?;
            let replay = loop {
                let frame = read_frame(&mut ConnRead(&conn))
                    .map_err(|e| format!("no replay: {e}"))?
                    .ok_or("the host closed the pipe after ATTACH")?;
                match frame.kind {
                    FrameType::Replay => {
                        break decode_seq(&frame.payload).map_err(|e| e.to_string())?.1.to_vec()
                    }
                    FrameType::Error => return Err("the host refused ATTACH".into()),
                    _ => {}
                }
            };
            look(&replay, hello.cols, hello.rows)?;
            // Quiet: a running turn redraws many times a second, an idle composer draws nothing.
            // After ATTACH the host only ever sends OUTPUT or EXITED, so ONE read that the window's
            // watchdog cancels decides it - and any byte at all is a refusal.
            let mut byte = [0u8; 1];
            let q0 = Instant::now();
            let read = with_deadline(&conn, QUIET_WINDOW, || conn.read(&mut byte));
            quiet_after(read, q0.elapsed(), QUIET_WINDOW)?;
            if !keys_fit(t0.elapsed(), TYPE_DEADLINE) {
                return Err("too little of the deadline left to send the paste AND its Enter".into());
            }
            keys(&mut InputFrames(ConnWrite(&conn)))
        };
        let typed = with_deadline(&conn, TYPE_DEADLINE, || {
            let typed = look_then_type();
            let _ = conn.write_all(&encode_frame(FrameType::Detach, &[]));
            typed
        });
        match typed {
            Ok(written) => written,
            Err(e) => {
                log::info!("host_client: nothing typed into session {uuid}: {e}");
                false
            }
        }
    }

    #[cfg(test)]
    mod pipe_owner_tests {
        use super::*;
        use windows_sys::Win32::Storage::FileSystem::PIPE_ACCESS_DUPLEX;
        use windows_sys::Win32::System::Pipes::{CreateNamedPipeW, PIPE_TYPE_BYTE, PIPE_WAIT};

        #[test]
        fn b418_this_process_reads_its_own_sid() {
            let own = own_user_sid().expect("the test process has a user SID");
            assert!(same_user_sid(Some(own), Some(own)));
        }

        #[test]
        fn b418_a_pipe_this_user_serves_is_trusted() {
            // The real path end to end: a pipe of this process, opened as a client, names this
            // process as its server and this user as its owner.
            let uuid = uuid::Uuid::new_v4().to_string();
            let name = pipe_name(&uuid).expect("a uuid names a pipe");
            let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
            let server = unsafe {
                CreateNamedPipeW(
                    wide.as_ptr(),
                    PIPE_ACCESS_DUPLEX,
                    PIPE_TYPE_BYTE | PIPE_WAIT,
                    1,
                    4096,
                    4096,
                    0,
                    std::ptr::null(),
                )
            };
            assert!(
                !server.is_null() && server != windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE,
                "CreateNamedPipeW: {}",
                io::Error::last_os_error()
            );
            let conn = open_pipe(&uuid)
                .expect("open")
                .expect("our own pipe is not treated as absent");
            assert_eq!(
                pipe_server_sid(conn.0).expect("server sid"),
                own_user_sid().unwrap()
            );
            drop(conn);
            unsafe { CloseHandle(server) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A binary SID: revision 1, `subs` sub-authorities, authority 5 (NT), the given sub-authorities.
    fn sid(subs: &[u32]) -> Vec<u8> {
        let mut b = vec![1u8, subs.len() as u8, 0, 0, 0, 0, 0, 5];
        for s in subs {
            b.extend_from_slice(&s.to_le_bytes());
        }
        b
    }

    #[test]
    fn b418_only_a_pipe_served_by_the_same_user_is_ours() {
        let me = sid(&[21, 1_111, 2_222, 3_333, 1001]);
        assert!(same_user_sid(Some(&me), Some(&me.clone())));
        // Another account on the same machine: same domain part, another RID.
        let other = sid(&[21, 1_111, 2_222, 3_333, 1002]);
        assert!(!same_user_sid(Some(&other), Some(&me)));
        // SYSTEM (S-1-5-18) is not the owner either.
        assert!(!same_user_sid(Some(&sid(&[18])), Some(&me)));
        // Fail-closed: an unknown server or an unknown self is never a match.
        assert!(!same_user_sid(None, Some(&me)));
        assert!(!same_user_sid(Some(&me), None));
        assert!(!same_user_sid(None, None));
        // Malformed bytes (empty, truncated, wrong revision) never match, even equal ones.
        assert!(!same_user_sid(Some(&[]), Some(&[])));
        let truncated = me[..me.len() - 1].to_vec();
        assert!(!same_user_sid(Some(&truncated), Some(&truncated)));
        let mut wrong_rev = me.clone();
        wrong_rev[0] = 2;
        assert!(!same_user_sid(Some(&wrong_rev), Some(&wrong_rev)));
    }

    #[test]
    fn b418_a_foreign_or_unreadable_pipe_owner_is_refused_by_name() {
        let me = sid(&[21, 1_111, 2_222, 3_333, 1001]);
        let other = sid(&[21, 1_111, 2_222, 3_333, 1002]);
        assert_eq!(pipe_owner_verdict(Ok(&me), Some(&me)), Ok(()));
        assert!(pipe_owner_verdict(Ok(&other), Some(&me))
            .unwrap_err()
            .contains("another account"));
        assert!(pipe_owner_verdict(Err("access denied"), Some(&me))
            .unwrap_err()
            .contains("access denied"));
        assert!(pipe_owner_verdict(Ok(&me), None)
            .unwrap_err()
            .contains("this process's own account"));
    }

    #[test]
    fn b418_a_failed_read_is_not_cached_a_good_one_is() {
        let cell: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
        assert_eq!(cached_or_retry(&cell, || Err::<Vec<u8>, _>("busy")), None);
        assert!(cell.get().is_none(), "a failure is not remembered");
        assert_eq!(
            cached_or_retry(&cell, || Ok::<_, &str>(vec![1, 2])),
            Some(&vec![1, 2])
        );
        // Cached: the reader is not called again.
        assert_eq!(
            cached_or_retry(&cell, || -> Result<Vec<u8>, &str> { panic!("read twice") }),
            Some(&vec![1, 2])
        );
    }

    #[test]
    fn the_trampoline_leaves_the_job_with_no_console_and_its_own_group() {
        assert_eq!(TRAMPOLINE_FLAGS, 0x0100_0208, "design § (1) scenario C");
        assert_ne!(TRAMPOLINE_FLAGS & CREATE_BREAKAWAY_FROM_JOB, 0);
        assert_ne!(TRAMPOLINE_FLAGS & DETACHED_PROCESS, 0);
        assert_ne!(TRAMPOLINE_FLAGS & CREATE_NEW_PROCESS_GROUP, 0);
    }

    #[test]
    fn access_denied_on_the_spawn_falls_back_to_direct_and_names_the_job() {
        let e = io::Error::from_raw_os_error(5);
        match classify_spawn_error(&e) {
            HostError::Fallback(m) => assert!(m.contains("break away"), "{m}"),
            other => panic!("{other:?}"),
        }
        // Any other spawn failure started nothing either: a fallback, never a refusal.
        let e = io::Error::from_raw_os_error(2);
        assert!(matches!(classify_spawn_error(&e), HostError::Fallback(_)));
    }

    #[test]
    fn breakaway_is_possible_outside_a_job_or_when_the_job_allows_it() {
        assert!(job_allows_breakaway(false, 0));
        assert!(job_allows_breakaway(true, JOB_OBJECT_LIMIT_BREAKAWAY_OK));
        assert!(job_allows_breakaway(
            true,
            JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK | 0x2000
        ));
        // Scenario D: KILL_ON_JOB_CLOSE (0x2000) alone.
        assert!(!job_allows_breakaway(true, 0x2000));
    }

    #[test]
    fn the_versioned_copy_is_named_by_major_and_content() {
        let home = Path::new("h");
        let a = versioned_exe_path(home, b"build-a");
        let b = versioned_exe_path(home, b"build-b");
        assert_ne!(a, b);
        assert_eq!(a, versioned_exe_path(home, b"build-a"));
        let dir = a
            .parent()
            .unwrap()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert!(dir.starts_with(&format!("v{PROTO_MAJOR}-")), "{dir}");
        assert_eq!(a.file_name().unwrap(), HOST_EXE);
        assert_eq!(fnv1a64(b""), 0xcbf2_9ce4_8422_2325);
    }

    #[test]
    fn the_copy_is_made_once_and_reused() {
        let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.exe");
        std::fs::write(&src, b"fake host binary").unwrap();
        let home = dir.join("home");
        let first = versioned_copy(&home, &src).unwrap();
        assert_eq!(std::fs::read(&first).unwrap(), b"fake host binary");
        assert_eq!(versioned_copy(&home, &src).unwrap(), first);
        std::fs::write(&src, b"a rebuilt host binary").unwrap();
        assert_ne!(
            versioned_copy(&home, &src).unwrap(),
            first,
            "a new build gets a new dir"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn source_with_sidecar(dir: &Path) -> PathBuf {
        std::fs::create_dir_all(dir.join("x64")).unwrap();
        std::fs::write(dir.join("conpty.dll"), b"the dll").unwrap();
        std::fs::write(dir.join("x64").join("OpenConsole.exe"), b"the console").unwrap();
        let src = dir.join(HOST_EXE);
        std::fs::write(&src, b"the host").unwrap();
        src
    }

    /// B478 (d): the pair lands where the host looks, and `pty` counts it as a sidecar there.
    #[test]
    fn the_conpty_pair_goes_beside_the_host() {
        let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
        let src = source_with_sidecar(&dir.join("launcher"));
        let exe = versioned_copy(&dir.join("home"), &src).unwrap();
        let folder = exe.parent().unwrap();
        assert!(crate::pty::sidecar_conpty_in(folder));
        assert_eq!(std::fs::read(folder.join("conpty.dll")).unwrap(), b"the dll");
        assert_eq!(
            std::fs::read(folder.join("x64").join("OpenConsole.exe")).unwrap(),
            b"the console"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The upgrade path: a folder an older build made holds this host and no pair.
    #[test]
    fn a_folder_from_an_older_build_gets_the_pair() {
        let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
        let launcher = dir.join("launcher");
        let src = source_with_sidecar(&launcher);
        let home = dir.join("home");
        let exe = versioned_exe_path(&home, b"the host");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::write(&exe, b"the host").unwrap();
        assert_eq!(versioned_copy(&home, &src).unwrap(), exe);
        assert!(crate::pty::sidecar_conpty_in(exe.parent().unwrap()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn half_a_pair_or_none_is_not_copied() {
        let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
        let launcher = dir.join("launcher");
        let src = source_with_sidecar(&launcher);
        std::fs::remove_file(launcher.join("x64").join("OpenConsole.exe")).unwrap();
        let exe = versioned_copy(&dir.join("home"), &src).unwrap();
        let folder = exe.parent().unwrap();
        assert!(exe.is_file(), "the host itself is still copied");
        assert!(!folder.join("conpty.dll").exists());
        assert!(!folder.join("x64").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A running host keeps `conpty.dll` loaded and `OpenConsole.exe` running from this folder: a new
    /// spawn from the same build still works beside it.
    #[cfg(windows)]
    #[test]
    fn a_pair_a_running_host_holds_does_not_fail_the_spawn() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
        let launcher = dir.join("launcher");
        let src = source_with_sidecar(&launcher);
        let home = dir.join("home");
        let exe = versioned_copy(&home, &src).unwrap();
        let held = exe.parent().unwrap().join("conpty.dll");
        std::fs::write(launcher.join("conpty.dll"), b"a new dll").unwrap();
        const FILE_SHARE_READ: u32 = 1;
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&held)
            .unwrap();
        assert_eq!(versioned_copy(&home, &src).unwrap(), exe);
        assert_eq!(std::fs::read(&held).unwrap(), b"the dll", "the held file stays");
        assert!(crate::pty::sidecar_conpty_in(exe.parent().unwrap()));
        drop(lock);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The call only works if it comes before the first ConPTY: the DLL loads with the first session.
    #[test]
    fn the_host_narrows_its_dll_search_before_it_does_anything_else() {
        let src = include_str!("bin/claude-session-host.rs");
        let run = &src[src.find("pub fn run() -> i32").unwrap()..];
        let call = run.find("restrict_dll_search()").expect("the host calls it");
        assert!(call < run.find("std::env::args()").unwrap());
    }

    /// B478 (g): a copy of the right length with other bytes in it is not the host.
    #[test]
    fn a_same_sized_copy_with_other_bytes_is_replaced() {
        let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.exe");
        std::fs::write(&src, b"the real host").unwrap();
        let home = dir.join("home");
        let copy = versioned_copy(&home, &src).unwrap();
        std::fs::write(&copy, b"the fake host").unwrap();
        assert_eq!(versioned_copy(&home, &src).unwrap(), copy);
        assert_eq!(std::fs::read(&copy).unwrap(), b"the real host");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// B478 (g): the folder is named by the exe's hash, so an exe that differs is not a build that
    /// moved on, and it must not run. The error is what makes the spawn a direct session.
    #[cfg(windows)]
    #[test]
    fn a_differing_exe_that_cannot_be_replaced_is_refused() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.exe");
        std::fs::write(&src, b"the real host").unwrap();
        let home = dir.join("home");
        let copy = versioned_copy(&home, &src).unwrap();
        std::fs::write(&copy, b"the fake host").unwrap();
        const FILE_SHARE_READ: u32 = 1;
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&copy)
            .unwrap();
        let e = versioned_copy(&home, &src).unwrap_err();
        assert!(e.to_string().contains("could not be replaced"), "{e}");
        assert_eq!(
            std::fs::read(&copy).unwrap(),
            b"the fake host",
            "the locked file stays"
        );
        let leftovers = std::fs::read_dir(copy.parent().unwrap()).unwrap().count();
        assert_eq!(leftovers, 1, "no temporary file stays behind");
        drop(lock);
        versioned_copy(&home, &src).unwrap();
        assert_eq!(
            std::fs::read(&copy).unwrap(),
            b"the real host",
            "free again: replaced"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A running host locks its exe too, and that is no reason to refuse: the bytes are right.
    #[cfg(windows)]
    #[test]
    fn a_locked_exe_with_the_right_bytes_is_used() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = std::env::temp_dir().join(format!("lc-host-copy-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.exe");
        std::fs::write(&src, b"the real host").unwrap();
        let home = dir.join("home");
        let copy = versioned_copy(&home, &src).unwrap();
        const FILE_SHARE_READ: u32 = 1;
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&copy)
            .unwrap();
        assert_eq!(versioned_copy(&home, &src).unwrap(), copy);
        drop(lock);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// B478 review: the first spawns of a fresh home agree on one token, and none falls to direct.
    #[test]
    fn parallel_first_spawns_share_one_token() {
        let dir = std::env::temp_dir().join(format!("lc-host-token-{}", uuid::Uuid::new_v4()));
        let start = std::sync::Barrier::new(8);
        let tokens: Vec<String> = std::thread::scope(|s| {
            let all: Vec<_> = (0..8)
                .map(|_| {
                    s.spawn(|| {
                        start.wait();
                        load_or_create_token(&dir).unwrap()
                    })
                })
                .collect();
            all.into_iter().map(|t| t.join().unwrap()).collect()
        });
        assert!(tokens.iter().all(|t| t == &tokens[0]), "{tokens:?}");
        let held = std::fs::read_to_string(dir.join("token")).unwrap();
        assert_eq!(held.trim(), tokens[0]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_token_is_created_once_and_then_read_back() {
        let dir = std::env::temp_dir().join(format!("lc-host-token-{}", uuid::Uuid::new_v4()));
        let t = load_or_create_token(&dir).unwrap();
        assert_eq!(t.len(), 64);
        assert_eq!(load_or_create_token(&dir).unwrap(), t);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// B478 (c): a token an older build left with the folder's ACL is closed on its next read, and
    /// stays the same token: running hosts know it, and it is what lets a new launcher reach them.
    #[cfg(windows)]
    #[test]
    fn a_token_from_an_older_build_is_kept_and_closed() {
        let dir = std::env::temp_dir().join(format!("lc-host-token-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("token");
        std::fs::write(&path, "from-an-older-build\n").unwrap();
        assert!(!owner_acl::is_owner_only(&path));
        assert_eq!(load_or_create_token(&dir).unwrap(), "from-an-older-build");
        assert!(owner_acl::is_owner_only(&dir));
        assert!(owner_acl::is_owner_only(&path));
        assert_eq!(load_or_create_token(&dir).unwrap(), "from-an-older-build");
        assert!(std::fs::remove_dir_all(&dir).is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn a_new_token_is_owner_only_from_the_start() {
        let dir = std::env::temp_dir().join(format!("lc-host-token-{}", uuid::Uuid::new_v4()));
        let t = load_or_create_token(&dir).unwrap();
        assert!(owner_acl::is_owner_only(&dir));
        assert!(owner_acl::is_owner_only(&dir.join("token")));
        assert_eq!(std::fs::read_to_string(dir.join("token")).unwrap().trim(), t);
        assert!(std::fs::remove_dir_all(&dir).is_ok());
    }

    #[test]
    fn the_host_env_is_complete_deduplicated_and_scrubbed() {
        let env = vec![
            ("Path".to_string(), "C:\\a".to_string()),
            ("CLAUDECODE".to_string(), "1".to_string()),
            ("TERM".to_string(), "dumb".to_string()),
            ("PATH".to_string(), "C:\\b".to_string()),
            ("TERM".to_string(), "xterm-256color".to_string()),
        ];
        let out = complete_env(&env, &["CLAUDECODE".to_string()]);
        assert_eq!(
            out,
            vec![
                ("Path".to_string(), "C:\\b".to_string()),
                ("TERM".to_string(), "xterm-256color".to_string()),
            ]
        );
    }

    /// T1872: a background session's project, from its transcript when the host is too old to say.
    #[test]
    fn the_transcript_names_the_working_dir_of_a_session() {
        let text = concat!(
            r#"{"type":"permission-mode","permissionMode":"default"}"#,
            "\n",
            r#"{"type":"user","cwd":"C:\\Bare\\website-opus55","message":{"role":"user","content":"hi"}}"#,
            "\n"
        );
        assert_eq!(
            cwd_from_jsonl_head(text).as_deref(),
            Some(r"C:\Bare\website-opus55")
        );
        assert_eq!(cwd_from_jsonl_head("not json\n{}\n"), None);

        let root = std::env::temp_dir().join(format!("lc-t1872-proj-{}", uuid::Uuid::new_v4()));
        let uuid = "e685864b-0467-45a9-8133-e6db1348949a";
        std::fs::create_dir_all(root.join("C--Bare-website-opus55")).unwrap();
        std::fs::write(
            root.join("C--Bare-website-opus55").join(format!("{uuid}.jsonl")),
            text,
        )
        .unwrap();
        assert_eq!(
            cwd_from_transcript(&root, uuid).as_deref(),
            Some(r"C:\Bare\website-opus55")
        );
        assert_eq!(
            cwd_from_transcript(&root, "59132923-d0e6-4333-ae1b-4cb1bdd4ed50"),
            None
        );
        // T1907: the transcript moved to the worktree's dir; the session belongs to its first cwd.
        std::fs::create_dir_all(root.join("C--Bare--claude-worktrees-w")).unwrap();
        std::fs::rename(
            root.join("C--Bare-website-opus55").join(format!("{uuid}.jsonl")),
            root.join("C--Bare--claude-worktrees-w")
                .join(format!("{uuid}.jsonl")),
        )
        .unwrap();
        assert_eq!(
            cwd_from_transcript(&root, uuid).as_deref(),
            Some(r"C:\Bare\website-opus55")
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// T1872: only hosts THIS identity started are dialled (their log is under its home).
    #[test]
    fn only_hosts_this_identity_started_are_listed() {
        let home = std::env::temp_dir().join(format!("lc-t1872-home-{}", uuid::Uuid::new_v4()));
        let mine = "59132923-d0e6-4333-ae1b-4cb1bdd4ed50";
        std::fs::create_dir_all(home.join("logs")).unwrap();
        std::fs::write(home.join("logs").join(format!("{mine}.log")), "start").unwrap();
        assert!(started_here(&home, mine));
        assert!(!started_here(&home, "f0915d77-7c58-4b47-99b0-e9bc74969033"));
        assert!(!started_here(&home, "../token"), "not a uuid");
        let _ = std::fs::remove_dir_all(&home);
    }

    /// B378: the idle rule - pinned, off, unknown, under and over the threshold.
    #[test]
    fn an_idle_session_is_due_only_past_the_threshold_unpinned_and_on_evidence() {
        const H: u64 = 3_600_000;
        let now = 100 * H;
        let last = Some(now - 24 * H);
        assert!(idle_exit_due(last, now, 24, false), "exactly 24 h idle is due");
        assert!(idle_exit_due(Some(now - 30 * H), now, 24, false));
        assert!(
            !idle_exit_due(Some(now - 24 * H + 1), now, 24, false),
            "a millisecond short"
        );
        assert!(!idle_exit_due(last, now, 24, true), "a pin keeps it alive");
        assert!(
            !idle_exit_due(last, now, 0, false),
            "0 hours = the setting is off"
        );
        assert!(
            !idle_exit_due(None, now, 24, false),
            "unknown activity never ends a session"
        );
        assert!(
            !idle_exit_due(Some(now + H), now, 1, false),
            "a clock step back is not idleness"
        );
        assert!(
            idle_exit_due(Some(now - 2 * H), now, 1, false),
            "the hours are configurable"
        );
    }

    /// B378: last activity is the newer of the transcript's mtime and the host's start.
    #[test]
    fn last_activity_is_the_newer_of_the_transcript_and_the_host_start() {
        assert_eq!(last_activity_ms(Some(500), 100), Some(500));
        assert_eq!(
            last_activity_ms(Some(50), 100),
            Some(100),
            "a resumed session's old transcript"
        );
        assert_eq!(
            last_activity_ms(None, 100),
            Some(100),
            "no transcript yet: idle since the start"
        );
        assert_eq!(last_activity_ms(Some(50), 0), Some(50));
        assert_eq!(last_activity_ms(None, 0), None);
    }

    /// B378: activity is the newest `*.jsonl` of the session's project, wide on purpose: every folder
    /// holding the uuid's transcript (it moved with a worktree), a sibling transcript (`/clear`
    /// moved the process to a new id), its subagents, and the cwd's own folder - never an
    /// unrelated project.
    #[test]
    fn project_activity_counts_every_folder_of_the_session_and_nothing_else() {
        use std::time::{Duration, UNIX_EPOCH};
        const H: u64 = 3_600_000;
        let t0 = 1_800_000_000_000u64;
        let root = std::env::temp_dir().join(format!("lc-b378-proj-{}", uuid::Uuid::new_v4()));
        let uuid = "e685864b-0467-45a9-8133-e6db1348949a";
        let put = |rel: &str, at: u64| {
            let p = root.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, "{}\n").unwrap();
            std::fs::File::options()
                .write(true)
                .open(&p)
                .unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_millis(at))
                .unwrap();
        };
        assert_eq!(project_activity_ms(&root, None, uuid), None, "no projects root");
        put(&format!("-mock-alpha/{uuid}.jsonl"), t0 + H);
        put(&format!("-mock-beta/{uuid}.jsonl"), t0 + 2 * H);
        put(
            "-mock-gamma/f0915d77-7c58-4b47-99b0-e9bc74969033.jsonl",
            t0 + 9 * H,
        );
        assert_eq!(
            project_activity_ms(&root, None, uuid),
            Some(t0 + 2 * H),
            "the uuid in two folders: the newer one, not the first match"
        );
        put(
            "-mock-beta/4dcadefe-1041-40fc-aa05-c76dbfe2f857.jsonl",
            t0 + 5 * H,
        );
        assert_eq!(
            project_activity_ms(&root, None, uuid),
            Some(t0 + 5 * H),
            "after /clear"
        );
        put(
            &format!("-mock-alpha/{uuid}/subagents/agent-a1.jsonl"),
            t0 + 7 * H,
        );
        assert_eq!(
            project_activity_ms(&root, None, uuid),
            Some(t0 + 7 * H),
            "a subagent works"
        );
        put(
            "-mock-delta/59132923-d0e6-4333-ae1b-4cb1bdd4ed50.jsonl",
            t0 + 8 * H,
        );
        assert_eq!(
            project_activity_ms(&root, Some("/mock/delta"), uuid),
            Some(t0 + 8 * H),
            "the cwd's own project folder"
        );
        assert!(
            project_activity_ms(&root, None, uuid) < Some(t0 + 9 * H),
            "an unrelated project never counts"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// B378: the quiet window's one read, and the deadline's headroom for the keys.
    #[test]
    fn output_in_the_quiet_window_or_a_short_deadline_refuses_the_keys() {
        use std::time::Duration;
        let w = QUIET_WINDOW;
        let aborted = || Err(io::Error::from_raw_os_error(995));
        assert_eq!(
            quiet_after(aborted(), w, w),
            Ok(()),
            "cancelled at the window: quiet"
        );
        assert!(
            quiet_after(Ok(1), Duration::from_millis(40), w).is_err(),
            "a spinner frame"
        );
        assert!(quiet_after(Ok(64), w, w).is_err(), "output, however late");
        assert!(quiet_after(Ok(0), w, w).is_err(), "the host went away");
        assert!(
            quiet_after(aborted(), Duration::from_millis(10), w).is_err(),
            "a real failure"
        );

        let deadline = Duration::from_secs(10);
        assert!(keys_fit(Duration::from_secs(2), deadline));
        assert!(keys_fit(Duration::from_secs(8), deadline), "exactly 2 s left");
        assert!(!keys_fit(Duration::from_millis(8_001), deadline));
        assert!(!keys_fit(Duration::MAX, deadline), "no overflow");
    }

    /// B378: each write is one `INPUT` frame, in order.
    #[test]
    fn every_write_becomes_one_input_frame() {
        use crate::host_protocol::{encode_frame, read_frame, FrameType};
        use std::io::Write;
        let mut w = InputFrames(Vec::new());
        w.write_all(b"/exit").unwrap();
        w.write_all(b"\r").unwrap();
        let wire = w.0;
        assert_eq!(
            wire,
            [
                encode_frame(FrameType::Input, b"/exit"),
                encode_frame(FrameType::Input, b"\r")
            ]
            .concat()
        );
        let mut r = &wire[..];
        let first = read_frame(&mut r).unwrap().unwrap();
        assert_eq!(
            (first.kind, first.payload.as_slice()),
            (FrameType::Input, &b"/exit"[..])
        );
    }

    #[test]
    fn a_spawn_fallback_is_remembered_for_the_banner() {
        // Process-global and one-way: once set, the banner may not promise survival this run.
        note_fallback();
        assert!(fell_back());
    }
}

#[cfg(test)]
mod tmux_hosted_tests {
    //! B385: a tmux session becomes the same "Running in background" row a Windows host gives.
    use super::*;
    use crate::tmux_host::ListedSession;

    fn listed(cwd: Option<&str>, dead: bool) -> ListedSession {
        ListedSession {
            uuid: "1b2c3d4e-0000-4000-8000-000000000001".into(),
            created_s: 1_761_400_000,
            pane_pid: Some(4242),
            server_pid: Some(900),
            dead,
            cwd: cwd.map(String::from),
        }
    }

    #[test]
    fn the_row_carries_the_start_the_pids_the_memory_and_the_folder() {
        let h = hosted_from_tmux(&listed(Some("/mock/alpha"), false), None, |pid| {
            (pid == 4242).then_some(300 << 20)
        });
        assert_eq!(h.session_uuid, "1b2c3d4e-0000-4000-8000-000000000001");
        assert_eq!(h.started_at, 1_761_400_000_000);
        assert_eq!(h.claude_pid, Some(4242));
        assert_eq!(h.host_pid, 900);
        assert_eq!(h.memory_bytes, Some(300 << 20));
        assert_eq!(h.cwd.as_deref(), Some("/mock/alpha"));
        assert!(!h.exited);
        // no transcript known: activity falls back to the start, never before it
        assert_eq!(h.last_activity_ms, Some(1_761_400_000_000));
    }

    #[test]
    fn a_dead_pane_reads_as_ended_and_a_missing_reading_stays_unknown() {
        let h = hosted_from_tmux(&listed(None, true), None, |_| None);
        assert!(h.exited);
        assert_eq!(h.memory_bytes, None);
        assert_eq!(h.cwd, None);
    }
}
