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
    let name =
        pipe_name(uuid).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "not a session uuid"))?;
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
                let verdict = pipe_owner_verdict(server.as_deref().map_err(String::as_str), own_user_sid());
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
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && t0.elapsed() < Duration::from_secs(5) => {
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
                .filter_map(|e| session_from_pipe_entry(&e.file_name().to_string_lossy()).map(str::to_string))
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
        cc_state: None,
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
                FrameType::Replay => break decode_seq(&frame.payload).map_err(|e| e.to_string())?.1.to_vec(),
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
