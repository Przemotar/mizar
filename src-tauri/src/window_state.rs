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
    /// B827: 2 = the frame is the window's normal one even when `maximized` (what 'restore down'
    /// gives); an older file (0) saved a maximised window with its maximised frame.
    #[serde(default)]
    pub v: u8,
}

/// B827: the file's version whose frame is always the normal one.
pub const NORMAL_FRAME_V: u8 = 2;

/// B827: the main window's last frame this run that was neither maximised nor minimised.
static LAST_NORMAL: std::sync::Mutex<Option<WindowState>> = std::sync::Mutex::new(None);

/// What a close saves: the frame as it is, or for a maximised window the last normal frame (this
/// run's, else the one saved before), so 'restore down' after the next start gives that size back,
/// not a window the size of the screen. With neither, the maximised frame marked as one (`v` 0): the
/// next start keeps the config's frame for 'restore down'. Pure.
pub fn state_to_save(
    maximized: bool,
    current: WindowState,
    last_normal: Option<WindowState>,
    saved: Option<WindowState>,
) -> WindowState {
    let normal = if maximized {
        last_normal.or(saved.filter(|s| !s.maximized || s.v >= NORMAL_FRAME_V))
    } else {
        None
    };
    // B859: a maximised frame is never marked a normal one, or every later start gives it back
    let v = if maximized && normal.is_none() {
        0
    } else {
        NORMAL_FRAME_V
    };
    let frame = normal.unwrap_or(current);
    WindowState {
        maximized,
        x: frame.x,
        y: frame.y,
        width: frame.width,
        height: frame.height,
        v,
    }
}

/// The main window's events: B762 saves its frame and maximise on the close request, for the next
/// start (not the audit twin's: background mode places it by its own code); B827 notes its last
/// normal frame as it moves or is resized.
pub fn on_window_event<R: tauri::Runtime>(w: &tauri::Window<R>, e: &tauri::WindowEvent) {
    if w.label() != "main" {
        return;
    }
    match e {
        tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => note_frame(w),
        tauri::WindowEvent::CloseRequested { .. } if !twin() => save(w),
        _ => {}
    }
}

/// The audit twin (background mode), whose window is never saved.
fn twin() -> bool {
    crate::background_window::enabled(std::env::var(crate::background_window::ENV).ok().as_deref())
}

/// B827: the main window moved or was resized; a frame that is neither maximised nor minimised is
/// the one 'restore down' should give back.
pub fn note_frame<R: tauri::Runtime>(window: &tauri::Window<R>) {
    if window.is_maximized().unwrap_or(true) || window.is_minimized().unwrap_or(true) {
        return;
    }
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return;
    };
    if let Ok(mut last) = LAST_NORMAL.lock() {
        *last = Some(WindowState {
            maximized: false,
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            v: NORMAL_FRAME_V,
        });
    }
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

fn path<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(FILE))
}

pub(crate) fn read_at(p: &Path) -> Option<WindowState> {
    parse(&std::fs::read_to_string(p).ok()?)
}

/// Save the main window's state (on its close request, and before a restart of the app).
pub fn save<R: tauri::Runtime>(window: &tauri::Window<R>) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return;
    };
    let Some(p) = path(window.app_handle()) else {
        return;
    };
    let current = WindowState {
        maximized,
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        v: NORMAL_FRAME_V,
    };
    let last_normal = LAST_NORMAL.lock().ok().and_then(|l| *l);
    let state = state_to_save(maximized, current, last_normal, read_at(&p));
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
    // B827: an older file's maximised frame is no normal frame: the config's frame stays the one
    // 'restore down' gives
    if !state.maximized || state.v >= NORMAL_FRAME_V {
        let _ = win.set_position(tauri::PhysicalPosition::new(state.x, state.y));
        let _ = win.set_size(tauri::PhysicalSize::new(state.width, state.height));
        if let Ok(mut last) = LAST_NORMAL.lock() {
            *last = Some(WindowState {
                maximized: false,
                ..state
            });
        }
    }
    if state.maximized {
        let _ = win.maximize();
    }
}

/// B827: the main window's state before the app restarts itself (an update), which skips the
/// window's close request.
pub fn save_main<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    if twin() {
        return;
    }
    if let Some(main) = app.get_webview_window("main") {
        save(&main.as_ref().window());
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
            v: 0,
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
            v: 0,
        };
        assert!(on_a_monitor(&s, &[main]));
        // maximised on the primary screen: Windows puts the frame 8 px outside, the centre is in
        assert!(on_a_monitor(
            &WindowState {
                maximized: true,
                x: -8,
                y: -8,
                width: 2576,
                height: 1456,
                v: 0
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
                height: 900,
                v: 0
            },
            &[main]
        ));
        assert!(!on_a_monitor(&s, &[]));
    }

    // B827: a maximised close saved the maximised frame, so after the next start 'restore down'
    // left a window the size of the screen
    #[test]
    fn b827_a_maximised_close_keeps_the_last_normal_frame() {
        let frame = |maximized, x, y, width, height, v| WindowState {
            maximized,
            x,
            y,
            width,
            height,
            v,
        };
        let maxed = frame(true, -8, -8, 2576, 1398, 2);
        let normal = frame(false, 200, 120, 1440, 900, 2);
        // this run's normal frame wins
        assert_eq!(
            state_to_save(true, maxed, Some(normal), None),
            frame(true, 200, 120, 1440, 900, NORMAL_FRAME_V)
        );
        // none this run (opened maximised and never restored): the frame saved before
        let before = frame(true, 300, 150, 1280, 800, NORMAL_FRAME_V);
        assert_eq!(
            state_to_save(true, maxed, None, Some(before)),
            frame(true, 300, 150, 1280, 800, NORMAL_FRAME_V)
        );
        // an older file's maximised frame is not taken for a normal one
        let old = frame(true, -8, -8, 2576, 1398, 0);
        assert_eq!(
            state_to_save(true, maxed, None, Some(old)),
            frame(true, -8, -8, 2576, 1398, 0)
        );
        // B859: nor is this run's, on a fresh install maximised at once
        assert_eq!(state_to_save(true, maxed, None, None).v, 0);
        // a window that is not maximised saves its own frame
        assert_eq!(
            state_to_save(false, normal, Some(frame(false, 0, 0, 800, 600, 2)), Some(before)),
            normal
        );
        // a file of an older version still reads
        assert_eq!(
            parse(r#"{"maximized":true,"x":-8,"y":-8,"width":2576,"height":1398}"#).map(|s| s.v),
            Some(0)
        );
    }
}
