//! B333 (MEASURED 2026-10-26 on the Mac audit twin, OS input): Tauri's default macOS app menu binds
//! ⌘M to Window > Minimize and ⌘W to Window / File > Close Window. A menu key equivalent wins over
//! the page, so ⌘M minimized the window instead of soloing the pane, and ⌘W closed the window - the
//! last one, so the app quit and took every direct-hosted session with it - instead of closing the
//! active pane (the shortcut list promises both). The app now installs the same menu with those two
//! items unbound: they stay in the menu and work by click, and the keys reach the page.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

pub(crate) const MINIMIZE_ID: &str = "lc-window-minimize";
pub(crate) const CLOSE_WINDOW_ID: &str = "lc-window-close";
/// B782 (Mac pass 2.12, HIG): Settings in the app menu and Report a Problem in Help - a Mac app's
/// own places for them (the page already opens both by key; the menu showed neither).
pub(crate) const SETTINGS_ID: &str = "lc-app-settings";
pub(crate) const REPORT_ID: &str = "lc-help-report";
/// B773: the app menu's Quit, ours instead of the predefined one.
pub(crate) const QUIT_ID: &str = "lc-app-quit";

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
    let help_menu = Submenu::with_id_and_items(
        app,
        tauri::menu::HELP_SUBMENU_ID,
        "Help",
        true,
        &[&MenuItem::with_id(
            app,
            REPORT_ID,
            "Report a Problem…",
            true,
            None::<&str>,
        )?],
    )?;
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
                    &MenuItem::with_id(app, SETTINGS_ID, "Settings…", true, Some("CmdOrCtrl+,"))?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::services(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::hide(app, None)?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    // B773 (Mac code review 2.12): the predefined Quit went straight to AppKit's
                    // terminate - no close request, so the window's guard (the mid-turn ask,
                    // keep-or-end) never ran and direct-host sessions died mid-turn. Ours sends
                    // the main window through its close path and quits once it has gone.
                    &MenuItem::with_id(
                        app,
                        QUIT_ID,
                        format!("Quit {}", pkg.name),
                        true,
                        Some("CmdOrCtrl+Q"),
                    )?,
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
    Quit,
    Settings,
    Report,
}

pub(crate) fn action_for(id: &str) -> Option<MenuAction> {
    if id == MINIMIZE_ID {
        Some(MenuAction::Minimize)
    } else if id == CLOSE_WINDOW_ID || id == format!("{CLOSE_WINDOW_ID}-file") {
        Some(MenuAction::CloseWindow)
    } else if id == QUIT_ID {
        Some(MenuAction::Quit)
    } else if id == SETTINGS_ID {
        Some(MenuAction::Settings)
    } else if id == REPORT_ID {
        Some(MenuAction::Report)
    } else {
        None
    }
}

/// The menu click: the focused window (the main one when none has focus) minimizes or closes.
#[cfg(target_os = "macos")]
pub(crate) fn on_event<R: tauri::Runtime>(app: &tauri::AppHandle<R>, id: &str) {
    use tauri::Manager;
    let Some(action) = action_for(id) else { return };
    if action == MenuAction::Quit {
        return quit_through_close(app);
    }
    // B782: the page's own events open Settings and the report dialog (the same paths its keys use)
    let page_event = match action {
        MenuAction::Settings => Some("lc-open-settings"),
        MenuAction::Report => Some("lc-open-report"),
        _ => None,
    };
    if let Some(name) = page_event {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.eval(format!(
                "window.dispatchEvent(new CustomEvent('{name}', {{ detail: null }}))"
            ));
            let _ = main.set_focus();
        }
        return;
    }
    let window = app
        .webview_windows()
        .into_values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| app.get_webview_window("main"));
    let Some(window) = window else { return };
    let _ = match action {
        MenuAction::Minimize => window.minimize(),
        MenuAction::CloseWindow => window.close(),
        MenuAction::Quit | MenuAction::Settings | MenuAction::Report => Ok(()),
    };
}

/// B773: Quit = the main window's close request (its guard asks, waits or ends sessions as for the
/// red button); once the window has gone the app exits, detached windows included. A cancelled ask
/// leaves the window, and the watch ends after an hour.
#[cfg(target_os = "macos")]
fn quit_through_close<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    let Some(main) = app.get_webview_window("main") else {
        return app.exit(0);
    };
    if main.close().is_err() {
        return app.exit(0);
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(3600);
        while std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(200));
            if app.get_webview_window("main").is_none() {
                return app.exit(0);
            }
        }
    });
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

    #[test]
    fn b773_quit_is_ours_so_it_goes_through_the_close_guard() {
        assert_eq!(action_for(QUIT_ID), Some(MenuAction::Quit));
        let menu = include_str!("app_menu.rs");
        let build = &menu
            [menu.find("pub(crate) fn build").unwrap()..menu.find("pub(crate) enum MenuAction").unwrap()];
        assert!(
            !build.contains("PredefinedMenuItem::quit"),
            "the predefined Quit skips the window's guard"
        );
        assert!(build.contains("QUIT_ID") && build.contains("CmdOrCtrl+Q"));
    }

    #[test]
    fn b782_settings_and_report_have_their_mac_places() {
        assert_eq!(action_for(SETTINGS_ID), Some(MenuAction::Settings));
        assert_eq!(action_for(REPORT_ID), Some(MenuAction::Report));
        let menu = include_str!("app_menu.rs");
        assert!(menu.contains(r#"SETTINGS_ID, "Settings…", true, Some("CmdOrCtrl+,")"#));
    }
}
