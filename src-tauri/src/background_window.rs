//! T1900 (s853) — the audit instance never pops up over the owner's work.
//!
//! E2E probes start a second, separately-identified launcher (the audit instance). With the
//! config's `visible: true, center: true` Windows shows and ACTIVATES it in the middle of the
//! screen, stealing the keyboard from whatever the owner was typing into. When
//! `CLAUDE_LAUNCHER_BACKGROUND_WINDOW` is truthy the main window is created hidden and unfocused,
//! and `reveal` moves it outside every monitor before showing it without activation
//! (`SW_SHOWNOACTIVATE`, which tao uses for a window created with `focus: false`). CDP
//! screenshots, clicks and drags still work there. Absent, nothing changes for the owner's launcher.
//! On macOS `show` drew the window on the screen (only its focus was withheld); there it is ordered in
//! behind every window, transparent until it stands outside every monitor, and the copy has no Dock icon.
//!
//! Why not `x`/`y` in the config: tao drops a creation position that lies on no monitor and falls
//! back to `CW_USEDEFAULT` (measured: the window landed at the cascade position 128,128).

use tauri::utils::config::WindowConfig;

pub const ENV: &str = "CLAUDE_LAUNCHER_BACKGROUND_WINDOW";

/// Physical position of the revealed window: left of and above any realistic virtual screen, and
/// not -32000 (the coordinate Windows reserves for minimised windows).
#[cfg(any(windows, target_os = "macos"))]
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

/// The window outside every screen; one already there is left alone, so its own move ends the matter.
#[cfg(target_os = "macos")]
fn keep_off_screen(ns: &objc2_app_kit::NSWindow) {
    let at = f64::from(OFFSCREEN_POS);
    if ns.frame().origin.x > at / 2.0 {
        ns.setFrameOrigin(objc2_foundation::NSPoint::new(at, at));
    }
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
    #[cfg(target_os = "macos")]
    {
        let _ = app
            .handle()
            .set_activation_policy(tauri::ActivationPolicy::Accessory);
        if let Ok(ptr) = win.ns_window() {
            if !ptr.is_null() {
                // SAFETY: `ns_window` is the live NSWindow of this Tauri window, and `setup` runs on the
                // main thread, which AppKit requires.
                let ns = unsafe { &*(ptr as *const objc2_app_kit::NSWindow) };
                ns.setAlphaValue(0.0);
                ns.orderBack(None);
                // after it is ordered in: AppKit moves a titled window back onto a screen as it orders it
                keep_off_screen(ns);
                ns.setAlphaValue(1.0);
            }
        }
        // and as it resizes it (the driver's `resize` left 200 px of it on the screen)
        let again = win.clone();
        win.on_window_event(move |event| {
            if !matches!(
                event,
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_)
            ) {
                return;
            }
            if let Ok(ptr) = again.ns_window() {
                if !ptr.is_null() {
                    // SAFETY: as above; window events are delivered on the main thread.
                    keep_off_screen(unsafe { &*(ptr as *const objc2_app_kit::NSWindow) });
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = win.show();
        // Its taskbar button bore the name and the icon of the copy in use: a click on it raised a window
        // nobody can see. After the show, because the show puts the button back.
        let _ = win.set_skip_taskbar(true);
    }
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
