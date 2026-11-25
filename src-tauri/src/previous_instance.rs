//! B590 review (high): the single-instance lock is named after the identifier (`<id>-sim`, the
//! vendored tauri-plugin-single-instance), so after the rename a running Coorbit and a starting
//! Mizar would not see each other: an agent's `--spawn`, a link or a taskbar click on the new exe
//! (build:exe renames the running one aside) would start a second app next to the first, which
//! copies the old profile while it is in use and shares its session hosts.
//!
//! So a build whose identifier inherits from an older one first asks: is the older one running?
//! If it is, this launch is handed to it exactly as the plugin hands a second launch to the first
//! (the same window class, `WM_COPYDATA` id and `cwd|arg|arg` payload), and this process exits
//! before anything is copied. Once the old app is closed, the next start migrates and runs as the
//! new one. Windows only: on macOS the old app is quit by hand before the first Mizar start (the Mac
//! session's checklist), and Linux had no shipped Coorbit.

/// Hand this launch to a running instance of `prev_id`. `true` = handed over (exit now).
#[cfg(windows)]
pub(crate) fn hand_over(prev_id: &str) -> bool {
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::DataExchange::COPYDATASTRUCT;
    use windows_sys::Win32::System::Threading::OpenMutexW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowW, SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_COPYDATA,
    };

    /// `SYNCHRONIZE`: enough to open a named mutex to see that it exists.
    const SYNCHRONIZE: u32 = 0x0010_0000;
    /// The vendored plugin's `WMCOPYDATA_SINGLE_INSTANCE_DATA`.
    const SINGLE_INSTANCE_DATA: usize = 1542;
    /// An old app that is starting (mutex, no window yet) gets this long to show its window; one
    /// that is exiting (an update) lets go of its mutex within it.
    const SETTLE: Duration = Duration::from_secs(10);

    let wide = |s: String| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let mutex = wide(format!("{prev_id}-sim"));
    let class = wide(format!("{prev_id}-sic"));
    let window = wide(format!("{prev_id}-siw"));
    let started = Instant::now();
    loop {
        // SAFETY: plain Win32 calls with NUL-terminated wide strings that outlive them.
        let handle = unsafe { OpenMutexW(SYNCHRONIZE, 0, mutex.as_ptr()) };
        if handle.is_null() {
            return false; // not running
        }
        unsafe { CloseHandle(handle) };
        let hwnd = unsafe { FindWindowW(class.as_ptr(), window.as_ptr()) };
        if !hwnd.is_null() {
            let cwd = std::env::current_dir().unwrap_or_default();
            let args = std::env::args().collect::<Vec<String>>().join("|");
            let data = format!("{}|{args}\0", cwd.to_str().unwrap_or_default());
            let cds = COPYDATASTRUCT {
                dwData: SINGLE_INSTANCE_DATA,
                cbData: data.len() as u32,
                lpData: data.as_ptr() as _,
            };
            // Review: a hung old window must not hang this launch (the plugin's own SendMessageW
            // would). Either way this process exits: running beside a live old app is the harm.
            let mut result = 0usize;
            let sent = unsafe {
                SendMessageTimeoutW(
                    hwnd,
                    WM_COPYDATA,
                    0,
                    &cds as *const _ as isize,
                    SMTO_ABORTIFHUNG,
                    5_000,
                    &mut result,
                )
            };
            if sent == 0 {
                eprintln!("{prev_id} is running but did not answer; close it, then start again");
            } else {
                eprintln!("{prev_id} is running: this launch was handed to it");
            }
            return true;
        }
        if started.elapsed() > SETTLE {
            // a mutex with no window for this long: a stuck old process; go on as the new app
            eprintln!("{prev_id} holds its lock but shows no window; starting as the new identity");
            return false;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

#[cfg(not(windows))]
pub(crate) fn hand_over(_prev_id: &str) -> bool {
    false
}
