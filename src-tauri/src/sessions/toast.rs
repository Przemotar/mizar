//! The desktop notification when a pane is ready, clickable on Windows and macOS.
//! B83: split out of `sessions.rs`; every item is re-exported from `crate::sessions`.

/// T302b session 123: emit native OS notification (Windows toast / macOS Banner).
/// Trigger: a pane went busy -> ready (claude finished its work). The frontend
/// keeps a 30s per-pane cooldown, so it does not ring in a loop on every
/// stop_reason: end_turn inside a long-running flow.
///
/// T1850: `tab_id` = the pane the toast is about. On Windows such a toast is clickable: the click
/// raises the launcher window and emits `lc-toast-activated` `{ tabId }`, which the frontend
/// routes to that pane. B336: macOS does the same through its own notification (see
/// `show_clickable_banner`). Without a tab id, or where the click cannot be routed, the plugin's
/// plain toast is shown.
#[tauri::command]
pub fn notify_pane_ready(
    app: tauri::AppHandle,
    title: String,
    body: String,
    tab_id: Option<String>,
    subtitle: Option<String>,
    project_id: Option<String>,
    project_name: Option<String>,
) -> Result<(), String> {
    // B433: the session under the title; an empty one is none.
    let subtitle = subtitle.filter(|s| !s.trim().is_empty());
    // B455: the one project a toast is about; its buttons are built on Windows (the Mac half waits
    // for a Mac session: NSUserNotification action buttons cannot be compiled here).
    let project = project_id
        .zip(project_name)
        .filter(|(id, name)| !id.is_empty() && !name.is_empty());
    #[cfg(windows)]
    if let Some(tab_id) = tab_id {
        return show_clickable_toast(app, title, body, subtitle, tab_id, project);
    }
    #[cfg(not(windows))]
    let _ = project;
    // B336 review: a toast with no pane (the quota-only fold, toast-fold.ts) goes the same way with
    // an empty tab id - its click only raises the window - so the plugin never replaces our
    // notification-center delegate (it would, from a tokio worker, on each of its toasts).
    #[cfg(target_os = "macos")]
    let (title, body) =
        match show_clickable_banner(&app, title, body, subtitle.clone(), tab_id.unwrap_or_default()) {
            Ok(()) => return Ok(()),
            Err((title, body)) => (title, body),
        };
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = tab_id;
    // The plugin's plain toast has no subtitle: the session goes after the body.
    let body = plain_toast_body(&body, subtitle.as_deref());
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| e.to_string())
}

/// B433: the plain toast (no clickable route) has title and body only; the session it is about
/// goes on its own last line, as the Windows toast draws it.
pub(crate) fn plain_toast_body(body: &str, subtitle: Option<&str>) -> String {
    match subtitle {
        Some(sub) => format!(
            "{body}
{sub}"
        ),
        None => body.to_string(),
    }
}

/// B336: whether a macOS banner can carry its pane to the click. Only when the process IS the
/// app bundle (its main bundle path ends in `.app`) and posts under the app's own bundle id: a
/// click then comes back to this process's notification-center delegate with the banner's
/// `userInfo`. The path matters because mac-notification-sys swizzles `-[NSBundle
/// bundleIdentifier]`: after the plugin's first toast a bare binary out of `target/` reports the
/// app's id too, while macOS routes its clicks to the installed app. A binary with no bundle id
/// gets no notification center at all, and under `tauri dev` the plugin posts as Terminal - all
/// keep the plain toast.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn mac_banner_is_clickable(
    bundle_id: Option<&str>,
    bundle_path: Option<&str>,
    identifier: &str,
) -> bool {
    let is_app = bundle_path.is_some_and(|p| p.trim_end_matches('/').ends_with(".app"));
    is_app && bundle_id.is_some_and(|id| !id.is_empty() && id == identifier)
}

/// B336: the pane a clicked macOS banner was about, read from its `userInfo` value. An empty
/// value (or a banner posted by the plugin, which has no `userInfo`) routes nowhere.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn mac_click_tab_id(user_info_tab_id: Option<String>) -> Option<String> {
    user_info_tab_id.filter(|t| !t.is_empty())
}

/// B336: the `userInfo` key a macOS banner carries its pane under.
#[cfg(any(target_os = "macos", test))]
pub(crate) const MAC_BANNER_TAB_KEY: &str = "tabId";

/// T1850: the toast's app id, chosen the way tauri-plugin-notification chooses it: the app's own
/// identifier for an installed build, `None` (= the PowerShell id, which Windows always accepts)
/// for a binary running out of `target/debug` or `target/release`, whose identifier is not
/// registered with Windows and would show no toast at all.
#[cfg(any(windows, test))] // Windows toasts only
pub(crate) fn toast_app_id(exe_dir: &std::path::Path, identifier: &str) -> Option<String> {
    let dir = exe_dir.display().to_string().replace('\\', "/");
    if dir.ends_with("/target/debug") || dir.ends_with("/target/release") {
        None
    } else {
        Some(identifier.to_string())
    }
}

/// T1850: the payload of `lc-toast-activated` - which pane the clicked toast was about (B336:
/// the same payload on macOS).
#[cfg(any(windows, target_os = "macos", test))]
pub(crate) fn toast_activation_payload(tab_id: &str) -> serde_json::Value {
    serde_json::json!({ "tabId": tab_id })
}

/// B455: the library writes a button's text and action into XML attributes as they are.
#[cfg(any(windows, test))]
fn xml_attr(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\'', "&apos;")
        .replace('"', "&quot;")
}

/// B455 (the maintainer's pick, B433 variant 2): the toast's two buttons as (text, action), ready for the XML.
#[cfg(any(windows, test))]
pub(crate) fn toast_buttons(project_id: &str, project_name: &str) -> [(String, String); 2] {
    [
        ("Open".to_string(), "open".to_string()),
        (
            xml_attr(&format!("Quiet {project_name} for 1 h")),
            xml_attr(&format!("quiet:{project_id}")),
        ),
    ]
}

/// B455: what a click on the toast asked for. The body and Open bring the pane up; Quiet leaves the
/// window where it is.
#[cfg(any(windows, test))]
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ToastClick {
    Open,
    Quiet(String),
}

#[cfg(any(windows, test))]
pub(crate) fn toast_click(action: Option<&str>) -> ToastClick {
    match action.and_then(|a| a.strip_prefix("quiet:")) {
        Some(id) if !id.is_empty() => ToastClick::Quiet(id.to_string()),
        _ => ToastClick::Open,
    }
}

#[cfg(windows)]
pub(super) fn show_clickable_toast(
    app: tauri::AppHandle,
    title: String,
    body: String,
    subtitle: Option<String>,
    tab_id: String,
    project: Option<(String, String)>,
) -> Result<(), String> {
    use tauri_winrt_notification::Toast;
    let exe = tauri::utils::platform::current_exe().map_err(|e| e.to_string())?;
    let exe_dir = exe.parent().ok_or_else(|| "no exe directory".to_string())?;
    let app_id = toast_app_id(exe_dir, &app.config().identifier)
        .unwrap_or_else(|| Toast::POWERSHELL_APP_ID.to_string());
    // Shown off the calling thread, as the plugin does; the click arrives on a WinRT thread and
    // must not touch a window there (the single-instance scar, lib.rs), so it is marshalled.
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let mut toast = Toast::new(&app_id).title(&title).text1(&body);
        // B433: the session, grey under the body (the mockup's attribution line).
        if let Some(sub) = subtitle.as_deref() {
            toast = toast.text2(sub);
        }
        if let Some((id, name)) = project.as_ref() {
            for (text, action) in toast_buttons(id, name) {
                toast = toast.add_button(&text, &action);
            }
        }
        let shown = toast
            .on_activated(move |action| {
                use tauri::{Emitter, Manager};
                let h = handle.clone();
                if let ToastClick::Quiet(id) = toast_click(action.as_deref()) {
                    let _ = handle.run_on_main_thread(move || {
                        let _ = h.emit("lc-toast-quiet", serde_json::json!({ "projectId": id }));
                    });
                    return Ok(());
                }
                let payload = toast_activation_payload(&tab_id);
                let _ = handle.run_on_main_thread(move || {
                    if let Some(win) = h.get_webview_window("main") {
                        let _ = win.unminimize();
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                    let _ = h.emit("lc-toast-activated", payload);
                });
                Ok(())
            })
            .show();
        if let Err(e) = shown {
            log::warn!("clickable toast failed: {e:?}");
        }
    });
    Ok(())
}

/// B336: the macOS click route. tauri-plugin-notification posts through mac-notification-sys
/// (NSUserNotification) with no way to attach a payload or hear a click; this posts the same kind
/// of banner itself with the pane in `userInfo`, and a notification-center delegate that lives
/// for the app's life turns a click into the Windows path: raise the window, emit
/// `lc-toast-activated` `{ tabId }`. Everything runs on the main thread (AppKit's delegate calls
/// arrive there). An empty `tab_id` (a toast about no pane) posts the same banner; its click only
/// raises the window. Limits: the center has one delegate, and the plugin installs its own on each
/// of its toasts, so ours is set again before every banner; the plugin only posts where this
/// cannot (no app bundle, see `mac_banner_is_clickable`), and then never both in one process.
/// Returns the title and body back when the click cannot be routed, for the plugin's plain toast.
#[cfg(target_os = "macos")]
fn show_clickable_banner(
    app: &tauri::AppHandle,
    title: String,
    body: String,
    subtitle: Option<String>,
    tab_id: String,
) -> Result<(), (String, String)> {
    let bundle = objc2_foundation::NSBundle::mainBundle();
    let bundle_id = bundle.bundleIdentifier().map(|s| s.to_string());
    let bundle_path = bundle.bundlePath().to_string();
    if !mac_banner_is_clickable(bundle_id.as_deref(), Some(&bundle_path), &app.config().identifier) {
        return Err((title, body));
    }
    let _ = mac_banner::APP.set(app.clone());
    // S15 (2026-10-26): no banner was seen and nothing in the log said one was posted; the line
    // names the pane only, never the text.
    log::info!(
        "macOS banner posted (pane {})",
        if tab_id.is_empty() { "-" } else { &tab_id }
    );
    let posted =
        app.run_on_main_thread(move || mac_banner::post(&title, subtitle.as_deref(), &body, &tab_id));
    if let Err(e) = posted {
        log::warn!("clickable banner failed: {e}");
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[allow(deprecated)] // NSUserNotification: the API the plugin itself uses; still delivered.
mod mac_banner {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, MainThreadMarker, MainThreadOnly};
    use objc2_foundation::{
        NSDictionary, NSString, NSUserNotification, NSUserNotificationCenter,
        NSUserNotificationCenterDelegate,
    };
    use std::cell::OnceCell;
    use std::sync::OnceLock;

    pub(super) static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

    thread_local! {
        // The center holds its delegate weakly; this keeps ours alive (main thread only).
        static DELEGATE: OnceCell<Retained<BannerDelegate>> = const { OnceCell::new() };
    }

    define_class!(
        // SAFETY: NSObject has no subclassing requirements; no Drop.
        #[unsafe(super = NSObject)]
        #[thread_kind = MainThreadOnly]
        #[name = "LauncherPaneBannerDelegate"]
        struct BannerDelegate;

        unsafe impl NSObjectProtocol for BannerDelegate {}

        unsafe impl NSUserNotificationCenterDelegate for BannerDelegate {
            // SAFETY: the signature matches the protocol method.
            #[unsafe(method(userNotificationCenter:didActivateNotification:))]
            fn did_activate(&self, center: &NSUserNotificationCenter, notification: &NSUserNotification) {
                let tab = notification
                    .userInfo()
                    .and_then(|info| info.objectForKey(&NSString::from_str(super::MAC_BANNER_TAB_KEY)))
                    .and_then(|v| v.downcast::<NSString>().ok())
                    .map(|s| s.to_string());
                center.removeDeliveredNotification(notification);
                let Some(app) = APP.get() else { return };
                use tauri::{Emitter, Manager};
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                }
                // A banner about no pane (empty tab id) only raises the window.
                if let Some(tab) = super::mac_click_tab_id(tab) {
                    let _ = app.emit("lc-toast-activated", super::toast_activation_payload(&tab));
                }
            }
        }
    );

    pub(super) fn post(title: &str, subtitle: Option<&str>, body: &str, tab_id: &str) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let delegate = DELEGATE.with(|cell| {
            cell.get_or_init(|| unsafe { msg_send![BannerDelegate::alloc(mtm), init] })
                .clone()
        });
        let center = NSUserNotificationCenter::defaultUserNotificationCenter();
        // SAFETY: the delegate outlives the center's weak reference (DELEGATE, never dropped).
        unsafe { center.setDelegate(Some(ProtocolObject::from_ref(&*delegate))) };
        let n = NSUserNotification::new();
        n.setTitle(Some(&NSString::from_str(title)));
        // B433: the session as the banner's subtitle.
        if let Some(sub) = subtitle {
            n.setSubtitle(Some(&NSString::from_str(sub)));
        }
        n.setInformativeText(Some(&NSString::from_str(body)));
        let key = NSString::from_str(super::MAC_BANNER_TAB_KEY);
        let value = NSString::from_str(tab_id);
        let value_obj: &AnyObject = &value;
        let info = NSDictionary::from_slices(&[&*key], &[value_obj]);
        // SAFETY: a plist-safe dictionary of NSString.
        unsafe { n.setUserInfo(Some(&info)) };
        center.deliverNotification(&n);
    }
}

#[cfg(test)]
mod toast_tests {
    use super::*;

    #[test]
    fn a_dev_build_uses_the_fallback_app_id_an_installed_one_its_identifier() {
        let id = "com.example.launcher";
        assert_eq!(
            toast_app_id(std::path::Path::new("C:/repo/src-tauri/target/debug"), id),
            None
        );
        assert_eq!(
            toast_app_id(std::path::Path::new("C:\\repo\\src-tauri\\target\\release"), id),
            None
        );
        assert_eq!(
            toast_app_id(std::path::Path::new("C:/Program Files/Claude Launcher"), id),
            Some(id.to_string())
        );
    }

    #[test]
    fn a_plain_toast_carries_the_session_on_its_last_line() {
        assert_eq!(
            plain_toast_body("Bash: git push", Some("release notes")),
            "Bash: git push
release notes"
        );
        assert_eq!(plain_toast_body("Finished its turn", None), "Finished its turn");
    }

    #[test]
    fn a_click_names_the_pane_the_toast_was_about() {
        assert_eq!(
            toast_activation_payload("tab-7"),
            serde_json::json!({ "tabId": "tab-7" })
        );
    }

    #[test]
    fn a_project_name_cannot_break_the_toast_xml() {
        let [open, quiet] = toast_buttons("p&1", "Tom's <R&D>");
        assert_eq!(open, ("Open".to_string(), "open".to_string()));
        assert_eq!(quiet.0, "Quiet Tom&apos;s &lt;R&amp;D&gt; for 1 h");
        assert_eq!(quiet.1, "quiet:p&amp;1");
    }

    #[test]
    fn a_click_is_read_from_the_action_the_system_hands_back() {
        assert_eq!(toast_click(Some("quiet:p1")), ToastClick::Quiet("p1".to_string()));
        assert_eq!(toast_click(Some("open")), ToastClick::Open);
        assert_eq!(toast_click(None), ToastClick::Open); // the toast's body
        assert_eq!(toast_click(Some("quiet:")), ToastClick::Open);
    }

    #[test]
    fn a_mac_banner_is_clickable_only_from_the_app_bundle_under_its_own_id() {
        let id = "com.example.launcher";
        let app = Some("/Applications/Mizar.app");
        assert!(mac_banner_is_clickable(Some(id), app, id));
        assert!(mac_banner_is_clickable(Some(id), Some("/opt/x/Mizar.app/"), id));
        // `tauri dev`: the plugin posts as Terminal - clicks never come back here.
        assert!(!mac_banner_is_clickable(Some("com.apple.Terminal"), app, id));
        // A bare binary with no bundle: no notification center at all.
        assert!(!mac_banner_is_clickable(None, app, id));
        assert!(!mac_banner_is_clickable(Some(""), app, id));
        // A bare binary after the plugin's swizzle reports the app's id - its path gives it away.
        assert!(!mac_banner_is_clickable(
            Some(id),
            Some("/opt/repo/src-tauri/target/release"),
            id
        ));
        assert!(!mac_banner_is_clickable(Some(id), None, id));
    }

    #[test]
    fn a_mac_click_routes_to_the_banners_pane_and_a_plain_banner_nowhere() {
        assert_eq!(mac_click_tab_id(Some("tab-7".into())), Some("tab-7".into()));
        assert_eq!(mac_click_tab_id(Some(String::new())), None);
        assert_eq!(mac_click_tab_id(None), None);
        // The payload the frontend reads is the Windows one.
        assert_eq!(MAC_BANNER_TAB_KEY, "tabId");
        assert_eq!(
            toast_activation_payload(&mac_click_tab_id(Some("tab-7".into())).unwrap()),
            serde_json::json!({ "tabId": "tab-7" })
        );
    }
}
