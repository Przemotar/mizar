//! B609 (report 2026-11-24-1502): a process Mizar starts must never put up a Windows error dialog.
//!
//! The report showed `git.exe - Application Error (0xc0000142)` beside Mizar's dead-view dialog: a
//! DLL that failed to initialise (the machine out of desktop heap / processes: 492 processes at the
//! time), which Windows reports as a hard error, a modal box nobody asked for, from a windowless
//! child (CREATE_NO_WINDOW hides the console, not the loader's error box).
//!
//! The error mode is per process and a child INHERITS it (unless started with
//! CREATE_DEFAULT_ERROR_MODE, which Mizar never passes). So it is set once, first thing at start:
//! `SEM_FAILCRITICALERRORS` - critical errors (a DLL that cannot initialise, a missing disk) fail
//! back to the caller instead of a dialog - and every child (git, the session hosts, the shells and
//! whatever they start) inherits it; the failed spawn is then an ordinary error Mizar logs. Crash
//! dialogs (`SEM_NOGPFAULTERRORBOX`) stay as they were: a crash of Mizar itself still reaches
//! Windows Error Reporting. Processes Claude Code starts follow Claude Code's own choice.
//!
//! macOS / Linux: no such dialog; nothing to do.

/// Set the no-dialog error mode for this process and every child it starts from now on.
#[cfg(windows)]
pub(crate) fn quiet_child_errors() {
    use windows_sys::Win32::System::Diagnostics::Debug::{
        GetErrorMode, SetErrorMode, SEM_FAILCRITICALERRORS,
    };
    // SAFETY: plain Win32 calls on this process's own error mode; no pointers.
    unsafe {
        SetErrorMode(GetErrorMode() | SEM_FAILCRITICALERRORS);
    }
}

#[cfg(not(windows))]
pub(crate) fn quiet_child_errors() {}

#[cfg(all(test, windows))]
mod tests {
    use std::io::Write;
    use std::os::windows::io::AsRawHandle;

    /// A child's hard-error mode as the kernel keeps it: bit 0 set = critical errors show a dialog.
    fn hard_error_mode(child: &std::process::Child) -> u32 {
        use windows_sys::Wdk::System::Threading::NtQueryInformationProcess;
        const PROCESS_DEFAULT_HARD_ERROR_MODE: i32 = 12;
        let mut mode = 0u32;
        let mut len = 0u32;
        // SAFETY: a live child's handle, a u32 out-buffer of the size passed.
        let status = unsafe {
            NtQueryInformationProcess(
                child.as_raw_handle() as _,
                PROCESS_DEFAULT_HARD_ERROR_MODE,
                &mut mode as *mut u32 as *mut _,
                4,
                &mut len,
            )
        };
        assert_eq!(status, 0, "NtQueryInformationProcess failed: {status:#x}");
        mode
    }

    /// E7: a git Mizar spawns (windowless, through the spawn helper) runs with critical-error
    /// dialogs off, so a DLL that fails to initialise in it fails back instead of raising a box.
    #[test]
    fn e7_a_spawned_git_never_raises_an_error_dialog() {
        use windows_sys::Win32::System::Diagnostics::Debug::SetErrorMode;
        let git_mode = || {
            let mut child = crate::git_command()
                .args(["hash-object", "--stdin"])
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::null())
                .spawn()
                .expect("git spawns");
            let mode = hard_error_mode(&child);
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(b"b609\n");
            }
            let _ = child.wait();
            mode
        };
        // Windows' default (what a process started from Explorer has): dialogs on, inherited.
        // SAFETY: this process's own error mode. A shell may have started the test with it off.
        unsafe { SetErrorMode(0) };
        assert_eq!(
            git_mode() & 1,
            1,
            "the default must show dialogs, or this proves nothing"
        );
        super::quiet_child_errors();
        let mode = git_mode();
        assert_eq!(
            mode & 1,
            0,
            "the child would show critical-error dialogs (mode {mode:#x})"
        );
    }
}
