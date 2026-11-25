//! T1900 (s853) — the audit instance never pops up over the owner's work.
//!
//! E2E probes start a second, separately-identified launcher (the audit instance). With the
//! config's `visible: true, center: true` Windows shows and ACTIVATES it in the middle of the
//! screen, stealing the keyboard from whatever the owner was typing into. When
//! `CLAUDE_LAUNCHER_BACKGROUND_WINDOW` is truthy the main window is created hidden and unfocused,
//! and `reveal` moves it outside every monitor before showing it without activation
//! (`SW_SHOWNOACTIVATE`, which tao uses for a window created with `focus: false`). CDP
//! screenshots, clicks and drags still work there. Absent, nothing changes for the owner's launcher.
//!
//! Why not `x`/`y` in the config: tao drops a creation position that lies on no monitor and falls
//! back to `CW_USEDEFAULT` (measured: the window landed at the cascade position 128,128).

use tauri::utils::config::WindowConfig;

pub const ENV: &str = "CLAUDE_LAUNCHER_BACKGROUND_WINDOW";

/// Physical position of the revealed window: left of and above any realistic virtual screen, and
/// not -32000 (the coordinate Windows reserves for minimised windows).
#[cfg(windows)] // only the Windows reveal path places the window
pub const OFFSCREEN_POS: i32 = -20000;

/// Is the switch on? `1`, `true`, `yes`, `on` (any case) = on; unset, empty or anything else = off.
pub fn enabled(value: Option<&str>) -> bool {
    matches!(
        value.map(|v| v.trim().to_ascii_lowercase()).as_deref(),
        Some("1" | "true" | "yes" | "on")
    )
}

/// Rewrite the configured windows for background mode: created hidden, unfocused, not centred.
pub fn apply(windows: &mut [WindowConfig]) {
    for w in windows {
        w.visible = false;
        w.focus = false;
        w.center = false;
    }
}

/// Apply background mode to the context's windows when the env switch is on; returns whether it did.
pub fn apply_from_env<R: tauri::Runtime>(ctx: &mut tauri::Context<R>) -> bool {
    let on = enabled(std::env::var(ENV).ok().as_deref());
    if on {
        apply(&mut ctx.config_mut().app.windows);
    }
    on
}

/// Background mode, from `setup`: move the hidden main window off-screen (synchronously, so the
/// move lands before the show), then show it without activation.
pub fn reveal<R: tauri::Runtime>(app: &tauri::App<R>) {
    use tauri::Manager;
    let Some(win) = app.get_webview_window("main") else {
        log::warn!("T1900: background mode, but no main window to reveal");
        return;
    };
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        use std::ffi::c_void;
        extern "system" {
            fn SetWindowPos(
                hwnd: *mut c_void,
                after: *mut c_void,
                x: i32,
                y: i32,
                cx: i32,
                cy: i32,
                flags: u32,
            ) -> i32;
        }
        const SWP_NOSIZE: u32 = 0x0001;
        const SWP_NOZORDER: u32 = 0x0004;
        const SWP_NOACTIVATE: u32 = 0x0010;
        unsafe {
            SetWindowPos(
                hwnd.0,
                std::ptr::null_mut(),
                OFFSCREEN_POS,
                OFFSCREEN_POS,
                0,
                0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }
    let _ = win.show();
    log::info!("T1900: background window mode — main window shown off-screen, not activated");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switch_parsing() {
        for v in ["1", "true", "TRUE", "yes", "on", " 1 "] {
            assert!(enabled(Some(v)), "{v:?} should enable");
        }
        for v in [None, Some(""), Some("0"), Some("false"), Some("no"), Some("2")] {
            assert!(!enabled(v), "{v:?} should not enable");
        }
    }

    #[test]
    fn apply_makes_window_hidden_unfocused_uncentred() {
        let mut ws = vec![WindowConfig {
            center: true,
            ..Default::default()
        }];
        assert!(ws[0].focus && ws[0].visible, "default config shows and focuses");
        apply(&mut ws);
        assert!(!ws[0].visible);
        assert!(!ws[0].focus);
        assert!(!ws[0].center);
    }
}
