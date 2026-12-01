//! B762 (his restart, recorded 1.12): the main window flashed white for ~0.4 s before the page
//! painted, and came up at 1440 x 900 every time, so he maximised it by hand ~5 s in and the whole
//! layout reflowed once more. Now the window is created hidden on the dark background, takes the
//! size or the maximised state it was closed with before anyone sees it, and shows on the page's
//! first frame (`window_ready`), with a fallback so it can never stay hidden.
//!
//! - Saved on the main window's close request, in the app-config folder (`window-state.json`); a
//!   minimised window is not saved (its frame is not the one he wants back).
//! - A saved frame is used only when its centre lies on a monitor that is connected now (a laptop
//!   taken off its second screen opens where the config says instead).
//! - Not for the audit twin (background mode): its window is placed off-screen by its own code.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::Manager;

const FILE: &str = "window-state.json";
/// The longest the window stays hidden waiting for the page's first frame.
pub const SHOW_FALLBACK: std::time::Duration = std::time::Duration::from_secs(3);

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq)]
pub struct WindowState {
    pub maximized: bool,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// A monitor's rectangle in physical pixels: x, y, width, height.
pub type Rect = (i32, i32, u32, u32);

/// The saved state, if the file holds one. Pure.
pub fn parse(body: &str) -> Option<WindowState> {
    serde_json::from_str(body).ok()
}

/// Is the frame's centre on one of the monitors? Pure.
pub fn on_a_monitor(s: &WindowState, monitors: &[Rect]) -> bool {
    let cx = s.x as i64 + s.width as i64 / 2;
    let cy = s.y as i64 + s.height as i64 / 2;
    monitors.iter().any(|&(x, y, w, h)| {
        cx >= x as i64 && cx < x as i64 + w as i64 && cy >= y as i64 && cy < y as i64 + h as i64
    })
}

fn path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(FILE))
}

pub(crate) fn read_at(p: &Path) -> Option<WindowState> {
    parse(&std::fs::read_to_string(p).ok()?)
}

/// Save the main window's state (on its close request).
pub fn save(window: &tauri::Window) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return;
    };
    let state = WindowState {
        maximized,
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    };
    let Some(p) = path(window.app_handle()) else {
        return;
    };
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(body) = serde_json::to_string(&state) {
        if let Err(e) = std::fs::write(&p, body) {
            log::warn!("[window-state] could not save {}: {e}", p.display());
        }
    }
}

/// At launch, before the window shows: the saved frame, or maximised.
pub fn apply_at_launch(app: &tauri::AppHandle, win: &tauri::WebviewWindow) {
    let Some(state) = path(app).and_then(|p| read_at(&p)) else {
        return;
    };
    let monitors: Vec<Rect> = win
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| (m.position().x, m.position().y, m.size().width, m.size().height))
        .collect();
    if !on_a_monitor(&state, &monitors) {
        log::info!("[window-state] the saved frame is on no connected monitor; the default frame stays");
        return;
    }
    let _ = win.set_position(tauri::PhysicalPosition::new(state.x, state.y));
    let _ = win.set_size(tauri::PhysicalSize::new(state.width, state.height));
    if state.maximized {
        let _ = win.maximize();
    }
}

/// The window shows itself after SHOW_FALLBACK if the page never said it painted.
pub fn show_by_fallback(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(SHOW_FALLBACK);
        if let Some(w) = app.get_webview_window("main") {
            if !w.is_visible().unwrap_or(true) {
                log::warn!("[window-state] the page did not report its first frame in {SHOW_FALLBACK:?}; showing the window");
                let _ = w.show();
                let _ = w.set_focus();
            }
        }
    });
}

/// The page painted its first frame: show the window (once; later calls change nothing).
#[tauri::command]
pub async fn window_ready(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" && !window.is_visible().unwrap_or(true) {
        window.show().map_err(|e| e.to_string())?;
        let _ = window.set_focus();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b762_the_saved_state_round_trips_and_a_bad_file_is_none() {
        let s = WindowState {
            maximized: true,
            x: -8,
            y: -8,
            width: 2576,
            height: 1398,
        };
        assert_eq!(parse(&serde_json::to_string(&s).unwrap()), Some(s));
        assert_eq!(parse("not json"), None);
        assert_eq!(parse(""), None);
    }

    #[test]
    fn b762_a_frame_is_used_only_on_a_connected_monitor() {
        let main: Rect = (0, 0, 2560, 1440);
        let s = WindowState {
            maximized: false,
            x: 100,
            y: 100,
            width: 1440,
            height: 900,
        };
        assert!(on_a_monitor(&s, &[main]));
        // maximised on the primary screen: Windows puts the frame 8 px outside, the centre is in
        assert!(on_a_monitor(
            &WindowState {
                maximized: true,
                x: -8,
                y: -8,
                width: 2576,
                height: 1456
            },
            &[main]
        ));
        // left on a second screen that is gone now
        assert!(!on_a_monitor(
            &WindowState {
                maximized: false,
                x: 2700,
                y: 100,
                width: 1440,
                height: 900
            },
            &[main]
        ));
        assert!(!on_a_monitor(&s, &[]));
    }
}
