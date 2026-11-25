//! B350 - "Open the window filling the screen" (macOS only).
//!
//! In native full screen macOS hides the title bar with the traffic lights until the pointer reaches
//! the top edge - every app behaves this way and an app cannot override it. Apple's answer for a big
//! window that keeps its controls is Fill: the window takes the screen's visible frame (below the
//! menu bar, beside the Dock) in the normal desktop Space. With this setting on, the main window is
//! set to that frame once, at launch. Nothing else moves it: after launch the window is the user's.
//!
//! - Off by default; stored per identity in the app-config folder (`open-filling-screen.txt`, `on`
//!   / `off`), like the projects root. Settings > Appearance > Window toggles it (macOS only; Windows
//!   has Maximize with its caption buttons always visible, so the row is hidden there).
//! - Not for the audit instance. The real guard is its own identity: the twin runs under its own
//!   identifier (`e2e/audit-instance.mjs`), so it has its own app-config folder where this file is
//!   never written - also when the QA driver shows it on screen (`--show`, no background mode).
//!   Background mode (the window off-screen) is a second check.
//! - A window already in native full screen is left alone. That is a guard, not a promise: tao does
//!   not restore a window into full screen, so at `setup` the window is never in it today.
//! - The frame has no saved-frame store to fight: the window opens at the config's 1440 x 900,
//!   centred, on every launch; this setting replaces that frame only.

// The geometry and the setting are pure and tested on every platform; only macOS applies them.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::path::{Path, PathBuf};

const SETTING_FILE: &str = "open-filling-screen.txt";

/// The main window's minimum size (`minWidth` / `minHeight` in `tauri.conf.json`; a test keeps them
/// in step).
pub const MIN_WIDTH: f64 = 720.0;
pub const MIN_HEIGHT: f64 = 640.0;

/// A rectangle in AppKit screen coordinates: origin at the bottom-left, y grows upwards, points.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The window frame for a screen's visible frame. The window takes the visible frame exactly; on a
/// screen smaller than the window's minimum size it keeps the minimum and hangs from the visible
/// frame's top-left corner (below the menu bar, never under it).
pub fn fill_frame(visible: Frame, min_width: f64, min_height: f64) -> Frame {
    let width = visible.width.max(min_width);
    let height = visible.height.max(min_height);
    Frame {
        x: visible.x,
        // AppKit's y grows upwards: keep the TOP edge where the visible frame's top edge is.
        y: visible.y + visible.height - height,
        width,
        height,
    }
}

/// Does the window get the fill frame at this launch? `background_mode` backs up the audit twin's
/// own identity (module doc); `fullscreen` is a guard only (tao opens no window in full screen).
pub fn should_fill(setting_on: bool, background_mode: bool, fullscreen: bool) -> bool {
    setting_on && !background_mode && !fullscreen
}

/// The setting file's body: `on` (also `1`, `true`, `yes`) = on; absent, empty or anything else = off.
pub fn parse_setting(body: Option<&str>) -> bool {
    matches!(
        body.map(|b| b.trim().to_ascii_lowercase()).as_deref(),
        Some("on" | "1" | "true" | "yes")
    )
}

pub fn setting_body(on: bool) -> &'static str {
    if on {
        "on"
    } else {
        "off"
    }
}

fn setting_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .map(|d| d.join(SETTING_FILE))
        .map_err(|e| format!("app config dir: {e}"))
}

pub(crate) fn read_setting_at(path: &Path) -> bool {
    parse_setting(std::fs::read_to_string(path).ok().as_deref())
}

pub(crate) fn write_setting_at(path: &Path, on: bool) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    }
    crate::atomic_write::write_atomic(path, setting_body(on))
        .map_err(|e| format!("write {}: {e}", path.display()))
}

/// Is "Open the window filling the screen" on? Off when the file was never written.
#[tauri::command]
pub async fn window_fill_get(app: tauri::AppHandle) -> Result<bool, String> {
    Ok(read_setting_at(&setting_path(&app)?))
}

/// Store the setting; it takes effect at the next launch. Returns the stored value.
#[tauri::command]
pub async fn window_fill_set(app: tauri::AppHandle, on: bool) -> Result<bool, String> {
    let path = setting_path(&app)?;
    write_setting_at(&path, on)?;
    log::info!("B350: open filling the screen = {}", setting_body(on));
    Ok(read_setting_at(&path))
}

/// From `setup`, on the main thread: give the main window its fill frame when the setting is on.
#[cfg(target_os = "macos")]
pub fn apply_at_launch(app: &tauri::AppHandle, window: &tauri::Window, background_mode: bool) {
    let Ok(path) = setting_path(app) else { return };
    let on = read_setting_at(&path);
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    if !should_fill(on, background_mode, fullscreen) {
        if on {
            log::info!("B350: fill skipped (background mode {background_mode}, full screen {fullscreen})");
        }
        return;
    }
    let Ok(ptr) = window.ns_window() else { return };
    if ptr.is_null() {
        return;
    }
    // SAFETY: `ns_window` is the live NSWindow of this Tauri window, and `setup` runs on the main
    // thread, which AppKit requires.
    unsafe { set_fill_frame(&*(ptr as *const objc2_app_kit::NSWindow)) }
}

#[cfg(target_os = "macos")]
unsafe fn set_fill_frame(window: &objc2_app_kit::NSWindow) {
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    // The screen the window is on; the main screen when it is on none.
    let screen = window
        .screen()
        .or_else(|| objc2::MainThreadMarker::new().and_then(objc2_app_kit::NSScreen::mainScreen));
    let Some(screen) = screen else {
        log::warn!("B350: no screen for the main window, fill skipped");
        return;
    };
    let v = screen.visibleFrame();
    let f = fill_frame(
        Frame {
            x: v.origin.x,
            y: v.origin.y,
            width: v.size.width,
            height: v.size.height,
        },
        MIN_WIDTH,
        MIN_HEIGHT,
    );
    window.setFrame_display(
        NSRect::new(NSPoint::new(f.x, f.y), NSSize::new(f.width, f.height)),
        true,
    );
    log::info!("B350: main window filled the screen: {f:?}");
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn frame(x: f64, y: f64, width: f64, height: f64) -> Frame {
        Frame { x, y, width, height }
    }

    #[test]
    fn the_window_takes_the_visible_frame_exactly() {
        // A 1512 x 982 built-in display: menu bar 33 pt at the top, Dock hidden.
        let v = frame(0.0, 0.0, 1512.0, 949.0);
        assert_eq!(fill_frame(v, MIN_WIDTH, MIN_HEIGHT), v);
        // Dock on the left (64 pt) and at the bottom (70 pt) move the origin with it.
        let left = frame(64.0, 0.0, 1448.0, 949.0);
        assert_eq!(fill_frame(left, MIN_WIDTH, MIN_HEIGHT), left);
        let bottom = frame(0.0, 70.0, 1512.0, 879.0);
        assert_eq!(fill_frame(bottom, MIN_WIDTH, MIN_HEIGHT), bottom);
    }

    #[test]
    fn a_second_screen_keeps_its_own_origin() {
        // A display left of and below the main one: negative AppKit coordinates.
        let v = frame(-1920.0, -300.0, 1920.0, 1055.0);
        assert_eq!(fill_frame(v, MIN_WIDTH, MIN_HEIGHT), v);
    }

    #[test]
    fn a_screen_below_the_minimum_keeps_the_minimum_from_the_top_left() {
        let v = frame(0.0, 50.0, 700.0, 600.0);
        let f = fill_frame(v, MIN_WIDTH, MIN_HEIGHT);
        assert_eq!(f.width, MIN_WIDTH);
        assert_eq!(f.height, MIN_HEIGHT);
        assert_eq!(f.x, 0.0);
        // the top edge stays at the visible frame's top (650), never under the menu bar
        assert_eq!(f.y + f.height, v.y + v.height);
    }

    #[test]
    fn fill_only_when_on_in_the_owners_window_and_not_in_full_screen() {
        assert!(should_fill(true, false, false));
        assert!(!should_fill(false, false, false), "off by default");
        assert!(
            !should_fill(true, true, false),
            "background mode (the twin, off-screen) never fills"
        );
        assert!(
            !should_fill(true, false, true),
            "never resize a window that is in full screen"
        );
    }

    #[test]
    fn the_setting_is_off_unless_written_on() {
        assert!(!parse_setting(None));
        assert!(!parse_setting(Some("")));
        assert!(!parse_setting(Some("off")));
        assert!(!parse_setting(Some("maybe")));
        assert!(parse_setting(Some("on")));
        assert!(parse_setting(Some(" ON\n")));
        assert!(parse_setting(Some("1")));
        assert!(parse_setting(Some(setting_body(true))));
        assert!(!parse_setting(Some(setting_body(false))));
    }

    #[test]
    fn the_setting_round_trips_through_its_file() {
        let dir = std::env::temp_dir().join(format!("b350-fill-{}", std::process::id()));
        let path = dir.join("nested").join(SETTING_FILE);
        assert!(!read_setting_at(&path), "never written = off");
        write_setting_at(&path, true).unwrap();
        assert!(read_setting_at(&path));
        write_setting_at(&path, false).unwrap();
        assert!(!read_setting_at(&path));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_minimum_matches_the_window_config() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let main = &conf["app"]["windows"][0];
        assert_eq!(main["minWidth"].as_f64(), Some(MIN_WIDTH));
        assert_eq!(main["minHeight"].as_f64(), Some(MIN_HEIGHT));
        let mac: serde_json::Value = serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        let main = &mac["app"]["windows"][0];
        assert_eq!(main["minWidth"].as_f64(), Some(MIN_WIDTH));
        assert_eq!(main["minHeight"].as_f64(), Some(MIN_HEIGHT));
        // The setting replaces the launch frame; it must not be native full screen by config.
        assert_eq!(mac["app"]["windows"][0]["fullscreen"].as_bool(), Some(false));
    }
}
