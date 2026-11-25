//! B333 (MEASURED 2026-10-26 on the Mac audit twin, OS input): Tauri's default macOS app menu binds
//! ⌘M to Window > Minimize and ⌘W to Window / File > Close Window. A menu key equivalent wins over
//! the page, so ⌘M minimized the window instead of soloing the pane, and ⌘W closed the window - the
//! last one, so the app quit and took every direct-hosted session with it - instead of closing the
//! active pane (the shortcut list promises both). The app now installs the same menu with those two
//! items unbound: they stay in the menu and work by click, and the keys reach the page.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

pub(crate) const MINIMIZE_ID: &str = "lc-window-minimize";
pub(crate) const CLOSE_WINDOW_ID: &str = "lc-window-close";

/// The macOS app menu: Tauri's default, with Minimize and Close Window carrying no key.
#[cfg(target_os = "macos")]
pub(crate) fn build<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
    let pkg = app.package_info();
    let about = AboutMetadata {
        name: Some(pkg.name.clone()),
        version: Some(pkg.version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        authors: app.config().bundle.publisher.clone().map(|p| vec![p]),
        ..Default::default()
    };
    let unbound = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let window_menu = Submenu::with_id_and_items(
        app,
        tauri::menu::WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &unbound(MINIMIZE_ID, "Minimize")?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &unbound(CLOSE_WINDOW_ID, "Close Window")?,
        ],
    )?;
    let help_menu = Submenu::with_id_and_items(app, tauri::menu::HELP_SUBMENU_ID, "Help", true, &[])?;
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                pkg.name.clone(),
                true,
                &[
                    &PredefinedMenuItem::about(app, None, Some(about))?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::services(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::hide(app, None)?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::quit(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[&unbound(&format!("{CLOSE_WINDOW_ID}-file"), "Close Window")?],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(app, "View", true, &[&PredefinedMenuItem::fullscreen(app, None)?])?,
            &window_menu,
            &help_menu,
        ],
    )
}

/// What a click on one of the unbound items does, by its id.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum MenuAction {
    Minimize,
    CloseWindow,
}

pub(crate) fn action_for(id: &str) -> Option<MenuAction> {
    if id == MINIMIZE_ID {
        Some(MenuAction::Minimize)
    } else if id == CLOSE_WINDOW_ID || id == format!("{CLOSE_WINDOW_ID}-file") {
        Some(MenuAction::CloseWindow)
    } else {
        None
    }
}

/// The menu click: the focused window (the main one when none has focus) minimizes or closes.
#[cfg(target_os = "macos")]
pub(crate) fn on_event<R: tauri::Runtime>(app: &tauri::AppHandle<R>, id: &str) {
    use tauri::Manager;
    let Some(action) = action_for(id) else { return };
    let window = app
        .webview_windows()
        .into_values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| app.get_webview_window("main"));
    let Some(window) = window else { return };
    let _ = match action {
        MenuAction::Minimize => window.minimize(),
        MenuAction::CloseWindow => window.close(),
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b333_minimize_and_close_window_are_unbound_and_still_act_by_click() {
        assert_eq!(action_for(MINIMIZE_ID), Some(MenuAction::Minimize));
        assert_eq!(action_for(CLOSE_WINDOW_ID), Some(MenuAction::CloseWindow));
        assert_eq!(
            action_for(&format!("{CLOSE_WINDOW_ID}-file")),
            Some(MenuAction::CloseWindow)
        );
        assert_eq!(action_for("something-else"), None);
    }
}
