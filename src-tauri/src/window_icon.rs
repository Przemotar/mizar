//! B204 (owner report 2026-10-14 15:56, "why is this icon so low-quality on the PC?"): Windows'
//! taskbar and title-bar icon came out blurry. Tauri's codegen (2.5.5 in our lock) builds the
//! default window icon from the FIRST entry of `icons/icon.ico`, which is 16 x 16, and Windows
//! scaled that one bitmap up to 20 / 30 / 40 px at 125 %. The exe carries the whole multi-size ICO
//! as its icon resource (tauri-build embeds it as id 32512), so each window gets its small and big
//! icon loaded from that resource at the exact sizes its DPI asks for - the way Windows' own apps
//! do - on its first focus and again when it moves to a monitor with another scale.

/// Small and big icon edge in px for a DPI: 16 and 32 at 96 dpi, scaled like
/// `GetSystemMetricsForDpi(SM_CXSMICON / SM_CXICON)`. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn icon_sizes(dpi: u32) -> (i32, i32) {
    let scale = |base: u32| ((base * dpi + 48) / 96) as i32;
    (scale(16), scale(32))
}

/// The DPI a Tauri scale factor stands for (1.25 -> 120). Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn dpi_of(scale_factor: f64) -> u32 {
    (scale_factor * 96.0).round().clamp(96.0, 960.0) as u32
}

pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    #[cfg(windows)]
    {
        use tauri::WindowEvent;
        match event {
            WindowEvent::Focused(true) => apply(window, None),
            WindowEvent::ScaleFactorChanged { scale_factor, .. } => apply(window, Some(*scale_factor)),
            _ => {}
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (window, event);
    }
}

#[cfg(windows)]
fn apply(window: &tauri::Window, scale: Option<f64>) {
    use std::collections::{HashMap, HashSet};
    use std::sync::Mutex;
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        LoadImageW, SendMessageW, ICON_BIG, ICON_SMALL, IMAGE_ICON, LR_DEFAULTCOLOR, WM_SETICON,
    };

    /// Which window already wears the icon for which DPI (a focus change must not redo it).
    static DONE: Mutex<Option<HashSet<(String, u32)>>> = Mutex::new(None);
    /// One loaded pair per DPI, shared by every window (handles as usize: HICON is not Send).
    static LOADED: Mutex<Option<HashMap<u32, (usize, usize)>>> = Mutex::new(None);

    let Ok(hwnd) = window.hwnd() else { return };
    let dpi = dpi_of(scale.unwrap_or_else(|| window.scale_factor().unwrap_or(1.0)));
    {
        let mut done = DONE.lock().unwrap_or_else(|e| e.into_inner());
        if !done
            .get_or_insert_with(HashSet::new)
            .insert((window.label().to_string(), dpi))
        {
            return;
        }
    }
    let (small, big) = {
        let mut loaded = LOADED.lock().unwrap_or_else(|e| e.into_inner());
        let map = loaded.get_or_insert_with(HashMap::new);
        if let Some(pair) = map.get(&dpi) {
            *pair
        } else {
            let (s, b) = icon_sizes(dpi);
            // SAFETY: plain Win32 calls on this process's own module and a live window handle; a
            // failed load returns null and is skipped below.
            let load = |edge: i32| unsafe {
                LoadImageW(
                    GetModuleHandleW(std::ptr::null()),
                    32512 as _,
                    IMAGE_ICON,
                    edge,
                    edge,
                    LR_DEFAULTCOLOR,
                ) as usize
            };
            let pair = (load(s), load(b));
            if pair.0 == 0 || pair.1 == 0 {
                log::warn!("window icon: the exe's icon resource did not load at {s}/{b} px (dpi {dpi})");
                return;
            }
            map.insert(dpi, pair);
            pair
        }
    };
    // SAFETY: `hwnd` is this window's live handle; WM_SETICON takes an HICON in lParam.
    unsafe {
        SendMessageW(hwnd.0 as _, WM_SETICON, ICON_SMALL as usize, small as isize);
        SendMessageW(hwnd.0 as _, WM_SETICON, ICON_BIG as usize, big as isize);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b204_icon_edges_follow_the_dpi() {
        assert_eq!(icon_sizes(96), (16, 32));
        assert_eq!(icon_sizes(120), (20, 40), "125 %, the owner's PC");
        assert_eq!(icon_sizes(144), (24, 48));
        assert_eq!(icon_sizes(192), (32, 64));
    }

    #[test]
    fn b204_scale_factor_to_dpi() {
        assert_eq!(dpi_of(1.0), 96);
        assert_eq!(dpi_of(1.25), 120);
        assert_eq!(dpi_of(1.5), 144);
        assert_eq!(dpi_of(0.0), 96, "a bogus factor never asks for a 0 px icon");
    }
}
