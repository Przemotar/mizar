//! T1819 H2 (s849) — `claude-session-host`: ONE Windows session, detached from the launcher.
//!
//! WHY. On Windows every `claude` was a child of the launcher, so an Update, a closed window or a
//! crash ended every session (T1818). This process owns the session's ConPTY instead, keeps
//! reading it with nobody attached, and serves it on a named pipe, so a launcher that comes back
//! re-attaches to a session that never stopped. Spec: the design note
//! `results/2026-09-23-launcher-windows-session-host-design-s849.md` § (2)-(5); the wire format is
//! `claude_launcher_lib::host_protocol` (H1).
//!
//! USAGE. `claude-session-host <plan.json>` — the plan (`HostPlan`) names the program, its args,
//! its COMPLETE environment, cwd, grid and the HELLO token. The host deletes the plan file once it
//! has read it (it carries the environment and the token).
//!
//! WHAT IT GUARANTEES (each measured by `tests/session_host.rs`):
//!   · the ConPTY is read without pause into a 256 KB seq-stamped ring — a ConPTY nobody drains
//!     blocks its child on its first write (design § (2), scenario F);
//!   · one pipe instance per viewer; a viewer that goes away changes nothing for the session;
//!   · KILL ends the child and everything it started (one job object per session), then the host;
//!     a child that exits is reported as EXITED and the
//!     host lingers for a grace (60 s) so a relaunching launcher can still see why it ended;
//!   · the pipe is created with FILE_FLAG_FIRST_PIPE_INSTANCE BEFORE the child starts, so a second
//!     host for the same session gives up without starting a second `claude`;
//!   · the pipe's DACL names only the current user, and remote clients are rejected.
//!
//! TRAMPOLINE (H3). `claude-session-host --trampoline <plan.json>` starts the real host (this same
//! exe, no console, its own process group) and exits at once. The launcher starts the trampoline,
//! never the host, so no live process of the host's ancestry leads back to the launcher: a
//! process-tree kill of the launcher (`taskkill /T`, Task Manager's "End process tree") ends the
//! launcher only (design § (1), scenarios E / E2). The launcher's client is `host_client.rs`.

#[cfg(not(windows))]
fn main() {
    eprintln!("claude-session-host: Windows only (macOS and Linux use the tmux host)");
    std::process::exit(2);
}

#[cfg(windows)]
fn main() {
    std::process::exit(win::run());
}

#[cfg(windows)]
mod win {
    use claude_launcher_lib::host_protocol::*;
    use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
    use std::fs::{File, OpenOptions};
    use std::io::{self, Read, Write};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, LocalFree, ERROR_BROKEN_PIPE, ERROR_IO_PENDING, ERROR_PIPE_CONNECTED,
        FALSE, HANDLE, INVALID_HANDLE_VALUE, TRUE,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        ReadFile, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, PIPE_ACCESS_DUPLEX,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE,
        PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };
    use windows_sys::Win32::System::Threading::{
        CreateEventW, GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };
    use windows_sys::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};

    /// Live chunks queued per viewer before it counts as stuck and is dropped. The ConPTY reader
    /// never waits for a viewer — that is the whole point — so a stuck one loses its seat instead
    /// (it re-attaches and gets the ring).
    const VIEWER_QUEUE: usize = 4096;

    // ------------------------------------------------------------ log

    struct Log(Mutex<Option<File>>);

    impl Log {
        fn open(path: &str) -> Self {
            Log(Mutex::new(
                OpenOptions::new().create(true).append(true).open(path).ok(),
            ))
        }
        fn line(&self, msg: &str) {
            if let Some(f) = self.0.lock().unwrap().as_mut() {
                let _ = writeln!(f, "{} pid={} {msg}", now_ms(), std::process::id());
            }
        }
    }

    fn now_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    // ------------------------------------------------------------ the pipe (overlapped)

    /// One connected server end. Overlapped, because a viewer's reads (its keystrokes) and our
    /// writes (its output) run at the same time on two threads — on a synchronous handle Windows
    /// serialises the two and a blocked read stalls every write.
    struct PipeConn(HANDLE);
    unsafe impl Send for PipeConn {}
    unsafe impl Sync for PipeConn {}

    impl Drop for PipeConn {
        fn drop(&mut self) {
            // No DisconnectNamedPipe: it discards data the viewer has not read yet (a refusal).
            unsafe { CloseHandle(self.0) };
        }
    }

    /// Run one overlapped call to completion. `start` issues it and returns (ok, bytes).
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
    }

    struct PipeReader(Arc<PipeConn>);
    impl Read for PipeReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.0.read(buf)
        }
    }

    /// The current user's SID as a string (`S-1-5-21-…`).
    fn current_user_sid() -> io::Result<String> {
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut len = 0u32;
            GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut len);
            let mut buf = vec![0u8; len as usize];
            let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), len, &mut len);
            CloseHandle(token);
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            let user = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut wide: *mut u16 = std::ptr::null_mut();
            if ConvertSidToStringSidW(user.User.Sid, &mut wide) == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut n = 0;
            while *wide.add(n) != 0 {
                n += 1;
            }
            let s = String::from_utf16_lossy(std::slice::from_raw_parts(wide, n));
            LocalFree(wide.cast());
            Ok(s)
        }
    }

    /// A security descriptor built from `host_protocol::pipe_sddl`. Kept alive for the process.
    struct Security {
        sd: PSECURITY_DESCRIPTOR,
    }
    unsafe impl Send for Security {}
    unsafe impl Sync for Security {}

    impl Security {
        fn for_current_user() -> io::Result<Self> {
            let sid = current_user_sid()?;
            let sddl = pipe_sddl(&sid)
                .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, format!("not a SID: {sid}")))?;
            let wide: Vec<u16> = sddl.encode_utf16().chain(Some(0)).collect();
            let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            let ok = unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    wide.as_ptr(),
                    SDDL_REVISION_1,
                    &mut sd,
                    std::ptr::null_mut(),
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Security { sd })
        }
        fn attributes(&self) -> SECURITY_ATTRIBUTES {
            SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: self.sd,
                bInheritHandle: 0,
            }
        }
    }

    fn create_instance(name: &[u16], sec: &Security, first: bool) -> io::Result<HANDLE> {
        let attrs = sec.attributes();
        let mode =
            PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
        let h = unsafe {
            CreateNamedPipeW(
                name.as_ptr(),
                mode,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                64 * 1024,
                64 * 1024,
                0,
                &attrs,
            )
        };
        if h == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(h)
    }

    fn wait_for_viewer(h: HANDLE) -> io::Result<()> {
        unsafe {
            let event = CreateEventW(std::ptr::null(), TRUE, 0, std::ptr::null());
            let mut ov: OVERLAPPED = std::mem::zeroed();
            ov.hEvent = event;
            let ok = ConnectNamedPipe(h, &mut ov);
            let err = GetLastError();
            let r = if ok != 0 || err == ERROR_PIPE_CONNECTED {
                Ok(())
            } else if err == ERROR_IO_PENDING {
                let mut n = 0;
                if GetOverlappedResult(h, &ov, &mut n, TRUE) == 0 {
                    Err(io::Error::last_os_error())
                } else {
                    Ok(())
                }
            } else {
                Err(io::Error::from_raw_os_error(err as i32))
            };
            CloseHandle(event);
            r
        }
    }

    // ------------------------------------------------------------ the session's job (T1819 L2)

    /// The job object that holds claude and everything it starts. MEASURED in H5 (s849): KILL
    /// terminated claude only, and its background Bash loop (`bash.exe`, parent = claude) kept
    /// running after the host had exited. Children inherit a job, so ending the JOB ends the
    /// tree; `KILL_ON_JOB_CLOSE` also ends it when the host itself dies (a crash included), since
    /// the host holds the only handle.
    struct SessionJob(HANDLE);
    unsafe impl Send for SessionJob {}
    unsafe impl Sync for SessionJob {}

    impl SessionJob {
        /// A fresh job with kill-on-close, and `pid` in it. Assigned right after the spawn:
        /// claude needs hundreds of milliseconds before it starts any child.
        fn for_pid(pid: u32) -> io::Result<SessionJob> {
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let job = SessionJob(job);
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                if SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                ) == 0
                {
                    return Err(io::Error::last_os_error());
                }
                let proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, FALSE, pid);
                if proc.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let ok = AssignProcessToJobObject(job.0, proc);
                let err = io::Error::last_os_error();
                CloseHandle(proc);
                if ok == 0 {
                    return Err(err);
                }
                Ok(job)
            }
        }

        /// End every process in the job. `TerminateJobObject` returns nonzero on success.
        fn terminate(&self) -> io::Result<()> {
            if unsafe { TerminateJobObject(self.0, 1) } == 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        }
    }

    impl Drop for SessionJob {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    /// What portable-pty's `ChildKiller::kill` result means. portable-pty 0.9 inverts
    /// `TerminateProcess`'s return value on Windows (a success comes back as `Err` carrying
    /// OS error 0 — "The operation completed successfully"), which is where every H5 KILL logged
    /// `kill failed: … (os error 0)`. `None` = the kill worked; `Some(e)` = a real failure.
    pub(super) fn real_kill_error(r: io::Result<()>) -> Option<io::Error> {
        match r {
            Ok(()) => None,
            Err(e) if e.raw_os_error() == Some(0) => None,
            Err(e) => Some(e),
        }
    }

    // ------------------------------------------------------------ the session

    enum Msg {
        Output(u64, Arc<Vec<u8>>),
        Exited(u32),
    }

    /// Ring, viewers and the exit code live under ONE lock, so a viewer that attaches never misses
    /// a chunk between its replay and its first live chunk, nor an exit.
    struct Stream {
        ring: OutputRing,
        viewers: Vec<(u64, SyncSender<Msg>)>,
        exited: Option<u32>,
    }

    struct Session {
        plan: HostPlan,
        log: Log,
        stream: Mutex<Stream>,
        writer: Mutex<Box<dyn Write + Send>>,
        master: Mutex<Box<dyn MasterPty + Send>>,
        killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
        /// `None` = the job could not be set up (logged); KILL then ends claude alone.
        job: Option<SessionJob>,
        size: Mutex<(u16, u16)>,
        claude_pid: Option<u32>,
        started_at: u64,
        killing: AtomicBool,
        next_viewer: AtomicU64,
    }

    impl Session {
        fn hello_ok(&self) -> HelloOk {
            let (cols, rows) = *self.size.lock().unwrap();
            HelloOk {
                proto_major: PROTO_MAJOR,
                proto_minor: PROTO_MINOR,
                host_version: env!("CARGO_PKG_VERSION").into(),
                capabilities: HOST_CAPABILITIES.iter().map(|s| s.to_string()).collect(),
                session_uuid: self.plan.session_uuid.clone(),
                claude_pid: self.claude_pid,
                host_pid: std::process::id(),
                cols,
                rows,
                started_at: self.started_at,
                exited: self.stream.lock().unwrap().exited.map(|code| Exited { code }),
                cwd: Some(self.plan.cwd.clone()),
            }
        }
    }

    fn read_plan() -> Result<HostPlan, String> {
        let path = std::env::args()
            .nth(1)
            .ok_or("usage: claude-session-host <plan.json>")?;
        let text = std::fs::read(&path).map_err(|e| format!("read {path}: {e}"))?;
        let _ = std::fs::remove_file(&path);
        let plan: HostPlan = serde_json::from_slice(&text).map_err(|e| format!("plan {path}: {e}"))?;
        if pipe_name(&plan.session_uuid).is_none() {
            return Err(format!("not a session uuid: {:?}", plan.session_uuid));
        }
        Ok(plan)
    }

    /// B478 review: where `conpty.dll` really came from. portable-pty falls back to kernel32 without a
    /// word when the load fails, so a session that works proves nothing. Ask after `openpty`, which is
    /// what loads it. `None` = not loaded.
    fn loaded_conpty() -> Option<String> {
        use windows_sys::Win32::System::LibraryLoader::{GetModuleFileNameW, GetModuleHandleW};
        let name: Vec<u16> = "conpty.dll".encode_utf16().chain(Some(0)).collect();
        let module = unsafe { GetModuleHandleW(name.as_ptr()) };
        if module.is_null() {
            return None;
        }
        let mut path = vec![0u16; 32 * 1024];
        let len = unsafe { GetModuleFileNameW(module, path.as_mut_ptr(), path.len() as u32) } as usize;
        (len > 0).then(|| String::from_utf16_lossy(&path[..len]))
    }

    /// Start the real host from this exe and leave: exit 0 = started, 7 = could not start.
    fn trampoline(plan_path: &str) -> i32 {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        let exe = match std::env::current_exe() {
            Ok(p) => p,
            Err(e) => {
                eprintln!("claude-session-host --trampoline: current_exe: {e}");
                return 7;
            }
        };
        match std::process::Command::new(exe)
            .arg(plan_path)
            .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
        {
            Ok(_) => 0,
            Err(e) => {
                eprintln!("claude-session-host --trampoline: spawn: {e}");
                7
            }
        }
    }

    pub fn run() -> i32 {
        let dll_search = claude_launcher_lib::host_client::restrict_dll_search();
        let args: Vec<String> = std::env::args().collect();
        if args.get(1).map(String::as_str) == Some("--trampoline") {
            return match args.get(2) {
                Some(plan) => trampoline(plan),
                None => {
                    eprintln!("usage: claude-session-host --trampoline <plan.json>");
                    2
                }
            };
        }
        let plan = match read_plan() {
            Ok(p) => p,
            Err(e) => {
                eprintln!("claude-session-host: {e}");
                return 2;
            }
        };
        let log_path = if plan.log_path.is_empty() {
            std::env::temp_dir()
                .join(format!("claude-session-host-{}.log", plan.session_uuid))
                .to_string_lossy()
                .into_owned()
        } else {
            plan.log_path.clone()
        };
        let log = Log::open(&log_path);
        let name = pipe_name(&plan.session_uuid).expect("checked in read_plan");
        log.line(&format!(
            "start session={} pipe={name} program={}",
            plan.session_uuid, plan.program
        ));
        if let Err(e) = dll_search {
            log.line(&format!("the DLL search stays the default one: {e}"));
        }

        let sec = match Security::for_current_user() {
            Ok(s) => s,
            Err(e) => {
                // Never fall back to the default DACL (Everyone may read it).
                log.line(&format!("no user security descriptor ({e}) — refusing to serve"));
                return 4;
            }
        };
        let wname: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        // First instance BEFORE the child: a duplicate host must not start a second claude.
        let first = match create_instance(&wname, &sec, true) {
            Ok(h) => h,
            Err(e) => {
                log.line(&format!(
                    "the pipe is already served by another host ({e}) — exiting"
                ));
                return 3;
            }
        };

        let pair = match native_pty_system().openpty(PtySize {
            rows: plan.rows,
            cols: plan.cols,
            pixel_width: 0,
            pixel_height: 0,
        }) {
            Ok(p) => p,
            Err(e) => {
                log.line(&format!("openpty failed: {e}"));
                return 5;
            }
        };
        log.line(&match loaded_conpty() {
            Some(path) => format!("conpty: {path}"),
            None => "conpty: none loaded, on the system ConPTY".to_string(),
        });
        let mut cmd = CommandBuilder::new(&plan.program);
        cmd.args(&plan.args);
        cmd.env_clear();
        for (k, v) in &plan.env {
            cmd.env(k, v);
        }
        cmd.cwd(&plan.cwd);
        let mut child = match pair.slave.spawn_command(cmd) {
            Ok(c) => c,
            Err(e) => {
                log.line(&format!("spawn failed: {e}"));
                return 6;
            }
        };
        drop(pair.slave);
        let claude_pid = child.process_id();
        let killer = child.clone_killer();
        let reader = pair.master.try_clone_reader().expect("ConPTY reader");
        let writer = pair.master.take_writer().expect("ConPTY writer");
        log.line(&format!(
            "child pid={claude_pid:?} grid={}x{}",
            plan.cols, plan.rows
        ));
        let job = match claude_pid.map(SessionJob::for_pid) {
            Some(Ok(j)) => {
                log.line("child is in the session job (KILL ends its whole tree)");
                Some(j)
            }
            Some(Err(e)) => {
                log.line(&format!("no session job ({e}) — KILL ends claude only"));
                None
            }
            None => None,
        };

        let grace = plan.exit_grace_secs.unwrap_or(EXIT_GRACE_SECS);
        let session = Arc::new(Session {
            size: Mutex::new((plan.cols, plan.rows)),
            plan,
            log,
            stream: Mutex::new(Stream {
                ring: OutputRing::new(RING_CAP),
                viewers: Vec::new(),
                exited: None,
            }),
            writer: Mutex::new(writer),
            master: Mutex::new(pair.master),
            killer: Mutex::new(killer),
            job,
            claude_pid,
            started_at: now_ms(),
            killing: AtomicBool::new(false),
            next_viewer: AtomicU64::new(1),
        });

        // The reader: never pauses, attached viewer or not.
        {
            let s = Arc::clone(&session);
            let mut reader = reader;
            std::thread::spawn(move || {
                let mut buf = vec![0u8; 64 * 1024];
                let mut total: u64 = 0;
                let mut own_size = claude_launcher_lib::console_size::ConsoleSizeReports::default();
                // B620: Claude Code's OSC 7501 query, answered here before the start-up DA reply
                let mut program_status = claude_launcher_lib::program_status::ProgramStatusProbe::default();
                loop {
                    let n = match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => n,
                        Err(e) => {
                            s.log.line(&format!("ConPTY read ended: {e}"));
                            break;
                        }
                    };
                    total += n as u64;
                    answer_startup_queries(&s, &buf[..n], program_status.observe(&buf[..n]));
                    let request = own_size.last_request(&buf[..n]);
                    keep_the_viewers_grid(&s, &mut own_size, request);
                    let data = Arc::new(buf[..n].to_vec());
                    let mut st = s.stream.lock().unwrap();
                    let seq = st.ring.push(&data);
                    st.viewers.retain(
                        |(id, tx)| match tx.try_send(Msg::Output(seq, Arc::clone(&data))) {
                            Ok(()) => true,
                            Err(TrySendError::Full(_)) => {
                                s.log.line(&format!(
                                    "viewer {id} is not reading — dropped (it re-attaches from the ring)"
                                ));
                                false
                            }
                            Err(TrySendError::Disconnected(_)) => false,
                        },
                    );
                }
                s.log.line(&format!("ConPTY reader done after {total} bytes"));
            });
        }

        // The waiter: the child's exit is reported, then the grace, then the host leaves.
        {
            let s = Arc::clone(&session);
            std::thread::spawn(move || {
                let code = child.wait().map(|st| st.exit_code()).unwrap_or(u32::MAX);
                {
                    let mut st = s.stream.lock().unwrap();
                    st.exited = Some(code);
                    st.viewers
                        .retain(|(_, tx)| tx.try_send(Msg::Exited(code)).is_ok());
                }
                if s.killing.load(Ordering::SeqCst) {
                    s.log
                        .line(&format!("child ended by KILL (code {code}) — host exits"));
                    std::process::exit(0);
                }
                s.log.line(&format!("child exited code={code} — grace {grace} s"));
                std::thread::sleep(Duration::from_secs(grace));
                s.log.line("grace over — host exits");
                std::process::exit(0);
            });
        }

        // The pipe server: one instance per viewer, the next one armed as soon as one connects.
        let mut next = Some(first);
        loop {
            let h = match next.take() {
                Some(h) => h,
                None => match create_instance(&wname, &sec, false) {
                    Ok(h) => h,
                    Err(e) => {
                        session.log.line(&format!("create pipe instance failed: {e}"));
                        std::thread::sleep(Duration::from_millis(500));
                        continue;
                    }
                },
            };
            if let Err(e) = wait_for_viewer(h) {
                session.log.line(&format!("connect failed: {e}"));
                unsafe { CloseHandle(h) };
                continue;
            }
            let conn = Arc::new(PipeConn(h));
            let s = Arc::clone(&session);
            std::thread::spawn(move || serve(s, conn));
        }
    }

    fn serve(s: Arc<Session>, conn: Arc<PipeConn>) {
        let id = s.next_viewer.fetch_add(1, Ordering::SeqCst);
        let mut rd = PipeReader(Arc::clone(&conn));
        let hello = match read_frame(&mut rd) {
            Ok(Some(f)) if f.kind == FrameType::Hello => decode_json::<Hello>(&f),
            Ok(_) => return,
            Err(e) => {
                s.log.line(&format!("viewer {id}: bad first frame: {e}"));
                return;
            }
        };
        let verdict = hello
            .map_err(|e| Refusal {
                reason: e.to_string(),
            })
            .and_then(|h| check_hello(&h, &s.plan.token));
        if let Err(r) = verdict {
            s.log.line(&format!("viewer {id} refused: {}", r.reason));
            let _ = conn.write_all(&encode_json(FrameType::Error, &r));
            return;
        }
        if conn
            .write_all(&encode_json(FrameType::HelloOk, &s.hello_ok()))
            .is_err()
        {
            return;
        }
        s.log.line(&format!("viewer {id} connected"));
        let mut attached = false;
        loop {
            let frame = match read_frame(&mut rd) {
                Ok(Some(f)) => f,
                Ok(None) => break,
                Err(e) => {
                    s.log.line(&format!("viewer {id}: {e}"));
                    break;
                }
            };
            match frame.kind {
                FrameType::Attach if !attached => {
                    attached = true;
                    let (tx, rx) = sync_channel::<Msg>(VIEWER_QUEUE);
                    let (seq, bytes, exited) = {
                        let mut st = s.stream.lock().unwrap();
                        let (seq, bytes) = st.ring.snapshot();
                        if st.exited.is_none() {
                            st.viewers.push((id, tx));
                        }
                        (seq, bytes, st.exited)
                    };
                    if conn
                        .write_all(&encode_seq(FrameType::Replay, seq, &bytes))
                        .is_err()
                    {
                        break;
                    }
                    s.log.line(&format!(
                        "viewer {id} attached: replay seq={seq} bytes={}",
                        bytes.len()
                    ));
                    match exited {
                        Some(code) => {
                            let _ = conn.write_all(&encode_json(FrameType::Exited, &Exited { code }));
                        }
                        None => {
                            let c = Arc::clone(&conn);
                            std::thread::spawn(move || forward(rx, c));
                        }
                    }
                }
                FrameType::Input => {
                    let mut w = s.writer.lock().unwrap();
                    if w.write_all(&frame.payload).and_then(|_| w.flush()).is_err() {
                        s.log.line(&format!("viewer {id}: ConPTY write failed"));
                    }
                }
                FrameType::Resize => {
                    if let Ok(r) = decode_json::<Resize>(&frame) {
                        let size = PtySize {
                            rows: r.rows,
                            cols: r.cols,
                            pixel_width: 0,
                            pixel_height: 0,
                        };
                        match s.master.lock().unwrap().resize(size) {
                            Ok(()) => *s.size.lock().unwrap() = (r.cols, r.rows),
                            Err(e) => s.log.line(&format!("resize {}x{} failed: {e}", r.cols, r.rows)),
                        }
                    }
                }
                FrameType::Kill => {
                    let reason = decode_json::<Kill>(&frame).map(|k| k.reason).unwrap_or_default();
                    s.log.line(&format!("KILL from viewer {id}: {reason}"));
                    s.killing.store(true, Ordering::SeqCst);
                    let failure = match &s.job {
                        Some(job) => job.terminate().err(),
                        None => real_kill_error(s.killer.lock().unwrap().kill()),
                    };
                    if let Some(e) = failure {
                        s.log.line(&format!("kill failed: {e}"));
                    }
                    // Backstop: if the waiter never sees the exit, leave anyway — KILL is final.
                    std::thread::spawn(|| {
                        std::thread::sleep(Duration::from_secs(5));
                        std::process::exit(0);
                    });
                    break;
                }
                FrameType::Detach => break,
                other => s.log.line(&format!("viewer {id}: ignored {other:?}")),
            }
        }
        // Detached (or gone): release its seat, which also ends its forwarder.
        s.stream.lock().unwrap().viewers.retain(|(v, _)| *v != id);
        s.log.line(&format!("viewer {id} detached"));
    }

    /// MEASURED (H2 first run, s849): portable-pty opens the ConPTY with `PSEUDOCONSOLE_INHERIT_CURSOR`,
    /// so conhost's first output is a cursor-position query (`ESC[6n`) and NOTHING else flows until
    /// the terminal answers — the child sat silent for 115 s with a viewer attached that only read.
    /// The host IS the terminal now, and a session must start with no viewer attached, so it answers
    /// the start-up queries itself — the same two replies, in the same 3 s window, that the direct
    /// path's responder gives (`sessions.rs`, T617). H3: the launcher's responder must stay quiet on
    /// the host path, or claude gets the answer twice.
    /// B620: and Claude Code's OSC 7501 query (`osc7501_asked`, at any time), answered FIRST - a
    /// question still open when the DA reply lands counts as unsupported (`program_status`).
    fn answer_startup_queries(s: &Session, chunk: &[u8], osc7501_asked: u32) {
        let startup = now_ms().saturating_sub(s.started_at) <= 3_000;
        if !startup && osc7501_asked == 0 {
            return;
        }
        let mut w = s.writer.lock().unwrap();
        for reply in
            claude_launcher_lib::program_status::reader_replies(chunk, osc7501_asked, startup, |_| true)
        {
            let _ = w.write_all(reply).and_then(|_| w.flush());
            s.log.line(match reply {
                b"\x1b[1;1R" => "answered the start-up cursor-position query (ESC[6n)",
                b"\x1b[?1;2c" => "answered the start-up device-attributes query (ESC[c)",
                _ => "answered Claude Code's OSC 7501 query",
            });
        }
    }

    /// B571 part 2: a child's `CSI 8 ; rows ; cols t` resizes its own console; one that differs
    /// from the viewer's grid is answered by resizing the ConPTY back to it. The finding and the
    /// deciding live in `claude_launcher_lib::console_size` (B586: shared with the app's direct
    /// reader); this applies the decision to this host's session.
    fn keep_the_viewers_grid(
        s: &Session,
        reports: &mut claude_launcher_lib::console_size::ConsoleSizeReports,
        request: Option<(u16, u16)>,
    ) {
        use claude_launcher_lib::console_size::Correction;
        // B586 review: nothing to decide on most reads - no lock taken then (as before the move)
        if request.is_none() && !reports.has_pending() {
            return;
        }
        // master, then size: the order of the viewer's Resize
        let master = s.master.lock().unwrap();
        let (own_cols, own_rows) = *s.size.lock().unwrap();
        match reports.decide(request, (own_cols, own_rows), now_ms()) {
            Correction::None => {}
            Correction::Capped {
                asked: (cols, rows),
                log,
            } => {
                if log {
                    s.log.line(&format!(
                        "the child keeps resizing its console ({cols}x{rows}); corrected again later"
                    ));
                }
            }
            Correction::PutBack { asked: (cols, rows) } => {
                let size = PtySize {
                    rows: own_rows,
                    cols: own_cols,
                    pixel_width: 0,
                    pixel_height: 0,
                };
                match master.resize(size) {
                    Ok(()) => s.log.line(&format!(
                        "the child resized its console to {cols}x{rows}; put back on the viewer's {own_cols}x{own_rows}"
                    )),
                    Err(e) => s.log.line(&format!(
                        "putting the console back on {own_cols}x{own_rows} failed: {e}"
                    )),
                }
            }
        }
    }

    fn forward(rx: Receiver<Msg>, conn: Arc<PipeConn>) {
        for msg in rx {
            let frame = match msg {
                Msg::Output(seq, data) => encode_seq(FrameType::Output, seq, &data),
                Msg::Exited(code) => encode_json(FrameType::Exited, &Exited { code }),
            };
            if conn.write_all(&frame).is_err() {
                return;
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::real_kill_error;
        use std::io;

        #[test]
        fn portable_ptys_inverted_success_is_not_a_kill_failure() {
            // What portable-pty 0.9 returns after a TerminateProcess that WORKED.
            assert!(real_kill_error(Err(io::Error::from_raw_os_error(0))).is_none());
            assert!(real_kill_error(Ok(())).is_none());
            // Access denied (5) is a real failure and must still be logged.
            assert_eq!(
                real_kill_error(Err(io::Error::from_raw_os_error(5))).and_then(|e| e.raw_os_error()),
                Some(5)
            );
        }
    }
}
