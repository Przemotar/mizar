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
    project: Option<ToastProject>,
    how: Option<ToastHow>,
) -> Result<(), String> {
    // B433: the session under the title; an empty one is none.
    let subtitle = subtitle.filter(|s| !s.trim().is_empty());
    // B455: the one project a toast is about; its buttons are built on Windows.
    let project = project
        .map(|p| (p.id, p.name))
        .filter(|(id, name)| !id.is_empty() && !name.is_empty());
    // B629 (variant 2): grouped under its project, kept on screen while it waits for him.
    let how = how.unwrap_or_default();
    #[cfg(windows)]
    if let Some(tab_id) = tab_id {
        return show_clickable_toast(app, title, body, subtitle, tab_id, project, how);
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = (project, how);
    // B336 review: a toast with no pane (the quota-only fold, toast-fold.ts) goes the same way with
    // an empty tab id - its click only raises the window - so the plugin never replaces our
    // notification-center delegate (it would, from a tokio worker, on each of its toasts).
    #[cfg(target_os = "macos")]
    let (title, body) = {
        let thread = project.filter(|_| how.group).map(|(id, _)| id);
        match show_clickable_banner(
            &app,
            title,
            body,
            subtitle.clone(),
            tab_id.unwrap_or_default(),
            thread,
        ) {
            Ok(()) => return Ok(()),
            Err((title, body)) => (title, body),
        }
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

/// B455: the one project a toast is about (its "Quiet ... for 1 h", B629: its header).
#[derive(serde::Deserialize, Clone, Debug)]
pub struct ToastProject {
    pub id: String,
    pub name: String,
}

/// B629: how a toast is shown - under its project's header, and kept on screen ("needs you").
#[derive(serde::Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ToastHow {
    pub group: bool,
    pub keep: bool,
}

/// B629: take a pane's toasts back out of the Notification Center (the pane was opened).
#[tauri::command]
pub async fn clear_pane_toasts(app: tauri::AppHandle, tab_id: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        let Some((tag, group)) = shown_toasts().lock().remove(&tab_id) else {
            return Ok(());
        };
        let exe = tauri::utils::platform::current_exe().map_err(|e| e.to_string())?;
        let exe_dir = exe.parent().ok_or_else(|| "no exe directory".to_string())?;
        let app_id =
            toast_app_id(exe_dir, &app.config().identifier).unwrap_or_else(|| POWERSHELL_APP_ID.to_string());
        // a WinRT call: off the main thread (command_threading)
        tauri::async_runtime::spawn_blocking(move || {
            win_toast::remove(&app_id, &tag, &group).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(target_os = "macos")]
    {
        if mac_banner::can_post(&app) {
            app.run_on_main_thread(move || mac_banner::take_back(&tab_id))
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (app, tab_id);
        Ok(())
    }
}

/// B629: the tag a pane's toasts carry (Windows allows 64 characters): a later toast of the same
/// pane replaces its earlier one, and opening the pane removes it.
#[cfg(any(windows, test))]
pub(crate) fn toast_tag(tab_id: &str) -> String {
    tab_id.chars().take(64).collect()
}

/// B629: the group a pane's toasts carry - its project's id when grouped, else one group for all.
#[cfg(any(windows, test))]
pub(crate) fn toast_group(project: Option<&(String, String)>, how: ToastHow) -> String {
    match project {
        Some((id, _)) if how.group => id.chars().take(64).collect(),
        _ => "mizar".to_string(),
    }
}

/// B629: the toast's XML. `<header>` makes the Notification Center stack a project's toasts under
/// its name; the reminder scenario keeps a "needs you" toast on screen until he acts (Windows wants
/// a button for it, so only a toast with buttons gets it). Every text is escaped.
#[cfg(any(windows, test))]
pub(crate) fn toast_xml(
    title: &str,
    body: &str,
    subtitle: Option<&str>,
    project: Option<&(String, String)>,
    how: ToastHow,
) -> String {
    let buttons = project.map(|(id, name)| toast_buttons(id, name));
    let scenario = if how.keep && buttons.is_some() {
        r#" scenario="reminder""#
    } else {
        ""
    };
    let header = match project {
        Some((id, name)) if how.group => format!(
            r#"<header id="{}" title="{}" arguments="open"/>"#,
            xml_attr(&id.chars().take(64).collect::<String>()),
            xml_attr(name)
        ),
        _ => String::new(),
    };
    let sub = subtitle
        .map(|t| format!("<text>{}</text>", xml_attr(t)))
        .unwrap_or_default();
    let actions = buttons
        .map(|bs| {
            let inner: String = bs
                .iter()
                .map(|(text, action)| format!(r#"<action content="{text}" arguments="{action}"/>"#))
                .collect();
            format!("<actions>{inner}</actions>")
        })
        .unwrap_or_default();
    format!(
        r#"<toast{scenario}>{header}<visual><binding template="ToastGeneric"><text>{}</text><text>{}</text>{sub}</binding></visual>{actions}</toast>"#,
        xml_attr(title),
        xml_attr(body)
    )
}

/// The app id Windows accepts for a binary it does not know (what the toast library falls back to).
#[cfg(windows)]
const POWERSHELL_APP_ID: &str =
    "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

/// B629: the tag and group each pane's last toast went out with, for `clear_pane_toasts`.
#[cfg(windows)]
fn shown_toasts() -> &'static parking_lot::Mutex<std::collections::HashMap<String, (String, String)>> {
    static SHOWN: std::sync::OnceLock<
        parking_lot::Mutex<std::collections::HashMap<String, (String, String)>>,
    > = std::sync::OnceLock::new();
    SHOWN.get_or_init(Default::default)
}

/// B629: the toast through WinRT itself - the library Mizar used before cannot set a tag, a group
/// or a header.
#[cfg(windows)]
mod win_toast {
    use windows::core::{IInspectable, Interface, HSTRING};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastActivatedEventArgs, ToastNotification, ToastNotificationManager};

    /// What the system hands back on a click: the button's arguments, or none for the body.
    fn activated_action(insp: &Option<IInspectable>) -> Option<String> {
        let args = insp.as_ref()?.cast::<ToastActivatedEventArgs>().ok()?;
        let a = args.Arguments().ok()?.to_string();
        (!a.is_empty()).then_some(a)
    }

    pub(super) fn show(
        app_id: &str,
        xml: &str,
        tag: &str,
        group: &str,
        on_click: impl Fn(Option<String>) + Send + 'static,
    ) -> windows::core::Result<()> {
        let doc = XmlDocument::new()?;
        doc.LoadXml(&HSTRING::from(xml))?;
        let toast = ToastNotification::CreateToastNotification(&doc)?;
        toast.SetTag(&HSTRING::from(tag))?;
        toast.SetGroup(&HSTRING::from(group))?;
        toast.Activated(&TypedEventHandler::new(move |_, insp| {
            on_click(activated_action(&insp));
            Ok(())
        }))?;
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))?.Show(&toast)
    }

    pub(super) fn remove(app_id: &str, tag: &str, group: &str) -> windows::core::Result<()> {
        ToastNotificationManager::History()?.RemoveGroupedTagWithId(
            &HSTRING::from(tag),
            &HSTRING::from(group),
            &HSTRING::from(app_id),
        )
    }

    /// The (tag, group) pairs this app id has in the Notification Center (the live probe below).
    #[cfg(test)]
    pub(super) fn in_center(app_id: &str) -> windows::core::Result<Vec<(String, String)>> {
        let list = ToastNotificationManager::History()?.GetHistoryWithId(&HSTRING::from(app_id))?;
        (0..list.Size()?)
            .map(|i| {
                let t = list.GetAt(i)?;
                Ok((t.Tag()?.to_string(), t.Group()?.to_string()))
            })
            .collect()
    }

    /// B629, measured by hand (it puts a real toast on this machine's screen for a moment):
    /// `cargo test --lib live_toast -- --ignored`. A toast with its pane's tag and its project's
    /// group reaches the Notification Center, and the removal `clear_pane_toasts` uses takes it out.
    #[cfg(test)]
    #[test]
    #[ignore]
    fn b629_live_toast_is_tagged_grouped_and_taken_back() {
        let app = super::POWERSHELL_APP_ID;
        let p = ("mock-alpha".to_string(), "alpha".to_string());
        let how = super::ToastHow {
            group: true,
            keep: false,
        };
        let xml = super::toast_xml(
            "alpha finished",
            "Finished its turn",
            Some("B629 probe"),
            Some(&p),
            how,
        );
        show(app, &xml, "b629-probe-tab", "mock-alpha", |_| {}).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(1500));
        let before = in_center(app).unwrap();
        assert!(
            before.contains(&("b629-probe-tab".into(), "mock-alpha".into())),
            "not in the center: {before:?}"
        );
        remove(app, "b629-probe-tab", "mock-alpha").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(500));
        let after = in_center(app).unwrap();
        assert!(
            !after.iter().any(|(t, _)| t == "b629-probe-tab"),
            "still there: {after:?}"
        );
    }
}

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

/// B455 / B629: text and attribute values, escaped for the toast's XML.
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
    how: ToastHow,
) -> Result<(), String> {
    let exe = tauri::utils::platform::current_exe().map_err(|e| e.to_string())?;
    let exe_dir = exe.parent().ok_or_else(|| "no exe directory".to_string())?;
    let app_id =
        toast_app_id(exe_dir, &app.config().identifier).unwrap_or_else(|| POWERSHELL_APP_ID.to_string());
    let xml = toast_xml(&title, &body, subtitle.as_deref(), project.as_ref(), how);
    let tag = toast_tag(&tab_id);
    let group = toast_group(project.as_ref(), how);
    shown_toasts()
        .lock()
        .insert(tab_id.clone(), (tag.clone(), group.clone()));
    // Shown off the calling thread; the click arrives on a WinRT thread and must not touch a
    // window there (the single-instance scar, lib.rs), so it is marshalled.
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let on_click = move |action: Option<String>| {
            use tauri::Emitter;
            let h = handle.clone();
            if let ToastClick::Quiet(id) = toast_click(action.as_deref()) {
                let _ = handle.run_on_main_thread(move || {
                    let _ = h.emit("lc-toast-quiet", serde_json::json!({ "projectId": id }));
                });
                return;
            }
            let payload = toast_activation_payload(&tab_id);
            let _ = handle.run_on_main_thread(move || {
                crate::raise_main_window(&h);
                let _ = h.emit("lc-toast-activated", payload);
            });
        };
        if let Err(e) = win_toast::show(&app_id, &xml, &tag, &group, on_click) {
            log::warn!("clickable toast failed: {e:?}");
        }
    });
    Ok(())
}

/// B336: the macOS banner, posted by the app itself so that a click knows its pane: the pane rides in
/// `userInfo`, and a delegate that lives for the app's life turns a click into the Windows path (raise
/// the window, emit `lc-toast-activated` `{ tabId }`). An empty `tab_id` (a toast about no pane) posts
/// the same banner; its click only raises the window. `thread` groups a project's banners (B629).
///
/// B361: through UNUserNotificationCenter. The older NSUserNotification (the plugin's way too) asks the
/// user for nothing, and macOS 26 takes such a banner and never shows it (measured: `visibility: []` in
/// NotificationCenter's log, for every banner Mizar ever posted). The first banner asks for the
/// permission; macOS remembers the answer. Returns the title and body back when there is no app bundle
/// to post from (`mac_banner_is_clickable`), for the plugin's plain toast.
#[cfg(target_os = "macos")]
fn show_clickable_banner(
    app: &tauri::AppHandle,
    title: String,
    body: String,
    subtitle: Option<String>,
    tab_id: String,
    thread: Option<String>,
) -> Result<(), (String, String)> {
    if !mac_banner::can_post(app) {
        return Err((title, body));
    }
    let posted = app.run_on_main_thread(move || {
        mac_banner::post(&title, subtitle.as_deref(), &body, &tab_id, thread.as_deref())
    });
    if let Err(e) = posted {
        log::warn!("clickable banner failed: {e}");
    }
    Ok(())
}

/// Whether macOS shows Mizar's banners: "on", "off" (refused; macOS does not ask again, only System
/// Settings turns it on), "unasked". None where there is nothing to ask (another system, no bundle).
#[tauri::command]
pub async fn banner_permission(app: tauri::AppHandle) -> Option<String> {
    #[cfg(target_os = "macos")]
    if mac_banner::can_post(&app) {
        return mac_banner::permission().await.map(str::to_string);
    }
    let _ = app;
    None
}

/// macOS's own page for Mizar's notifications.
#[tauri::command]
pub async fn open_banner_settings(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let page = format!(
            "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={}",
            app.config().identifier
        );
        crate::silent_command("open")
            .arg(page)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    let _ = app;
    Ok(())
}

/// From `setup`, on the main thread: a click on a banner that outlived its Mizar starts the app, and
/// macOS hands the click to the delegate that is there by the end of the launch.
#[cfg(target_os = "macos")]
pub(crate) fn listen_for_banner_clicks(app: &tauri::AppHandle) {
    if mac_banner::can_post(app) {
        mac_banner::listen();
    }
}

/// A pane's banner has one name, so its next one takes the place of the last and opening it takes it back.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn mac_banner_id(tab_id: &str) -> String {
    if tab_id.is_empty() {
        "mizar".into()
    } else {
        format!("pane-{tab_id}")
    }
}

#[cfg(target_os = "macos")]
mod mac_banner {
    use block2::{Block, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, MainThreadMarker, MainThreadOnly};
    use objc2_foundation::{NSArray, NSDictionary, NSError, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
        UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
        UNNotificationSettings, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::cell::OnceCell;
    use std::sync::{Once, OnceLock};

    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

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

        unsafe impl UNUserNotificationCenterDelegate for BannerDelegate {
            // B779: a turn ending in the main window while a detached pane window has focus is told too.
            // The caller has already decided a banner is wanted, so it is always presented.
            // SAFETY: the signature matches the protocol method.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                done: &Block<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                done.call((
                    UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,
                ));
            }

            // SAFETY: the signature matches the protocol method.
            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                done: &Block<dyn Fn()>,
            ) {
                let info = response.notification().request().content().userInfo();
                let key = NSString::from_str(super::MAC_BANNER_TAB_KEY);
                // SAFETY: `userInfo` is the dictionary of NSString `post` put there; the value is checked.
                let value: Option<Retained<AnyObject>> = unsafe { msg_send![&info, objectForKey: &*key] };
                let tab = value
                    .and_then(|v| v.downcast::<NSString>().ok())
                    .map(|s| s.to_string());
                if let Some(app) = APP.get() {
                    // the delegate's thread is macOS's to choose; the window is the main thread's
                    let app_there = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        use tauri::Emitter;
                        crate::raise_main_window(&app_there);
                        // A banner about no pane (empty tab id) only raises the window.
                        if let Some(tab) = super::mac_click_tab_id(tab) {
                            let _ =
                                app_there.emit("lc-toast-activated", super::toast_activation_payload(&tab));
                        }
                    });
                }
                done.call(());
            }
        }
    );

    /// Outside an app bundle there is no notification center: asking for it ends the process.
    pub(super) fn can_post(app: &tauri::AppHandle) -> bool {
        let _ = APP.set(app.clone());
        let bundle = objc2_foundation::NSBundle::mainBundle();
        let id = bundle.bundleIdentifier().map(|s| s.to_string());
        super::mac_banner_is_clickable(
            id.as_deref(),
            Some(&bundle.bundlePath().to_string()),
            &app.config().identifier,
        )
    }

    /// A copy started for a test never puts macOS's question on the user's screen: "provisional" asks for
    /// nothing, and its banners go to the Notification Center alone.
    fn wanted() -> UNAuthorizationOptions {
        let test_copy =
            crate::background_window::enabled(std::env::var(crate::background_window::ENV).ok().as_deref());
        let options = UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound;
        if test_copy {
            options | UNAuthorizationOptions::Provisional
        } else {
            options
        }
    }

    pub(super) fn listen() {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let delegate = DELEGATE.with(|cell| {
            cell.get_or_init(|| unsafe { msg_send![BannerDelegate::alloc(mtm), init] })
                .clone()
        });
        // the center's reference is weak; DELEGATE never drops it
        UNUserNotificationCenter::currentNotificationCenter()
            .setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    }

    pub(super) fn post(title: &str, subtitle: Option<&str>, body: &str, tab_id: &str, thread: Option<&str>) {
        listen();
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        // B433: the session as the banner's subtitle.
        if let Some(sub) = subtitle {
            content.setSubtitle(&NSString::from_str(sub));
        }
        content.setBody(&NSString::from_str(body));
        if let Some(thread) = thread {
            content.setThreadIdentifier(&NSString::from_str(thread));
        }
        let key = NSString::from_str(super::MAC_BANNER_TAB_KEY);
        let value = NSString::from_str(tab_id);
        let value_obj: &AnyObject = &value;
        let info = NSDictionary::from_slices(&[&*key], &[value_obj]);
        // SAFETY: a plist-safe dictionary of NSString.
        unsafe { content.setUserInfo(info.cast_unchecked()) };
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&super::mac_banner_id(tab_id)),
            &content,
            None,
        );
        // the pane only, never the text
        let pane = if tab_id.is_empty() {
            "-".to_string()
        } else {
            tab_id.to_string()
        };
        let answered = RcBlock::new(move |granted: Bool, error: *mut NSError| {
            if !granted.as_bool() {
                static SAID: Once = Once::new();
                // SAFETY: null or a live error for the length of the call.
                let why = unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string());
                SAID.call_once(|| log::warn!("macOS shows no banners of Mizar: they are off in System Settings > Notifications ({why:?})"));
                return;
            }
            let pane = pane.clone();
            let posted = RcBlock::new(move |error: *mut NSError| {
                // SAFETY: as above.
                match unsafe { error.as_ref() } {
                    None => log::info!("macOS banner posted (pane {pane})"),
                    Some(e) => log::warn!(
                        "macOS refused a banner (pane {pane}): {}",
                        e.localizedDescription()
                    ),
                }
            });
            UNUserNotificationCenter::currentNotificationCenter()
                .addNotificationRequest_withCompletionHandler(&request, Some(&posted));
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .requestAuthorizationWithOptions_completionHandler(wanted(), &answered);
    }

    pub(super) async fn permission() -> Option<&'static str> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let tx = std::sync::Mutex::new(Some(tx));
        {
            let answered = RcBlock::new(move |settings: std::ptr::NonNull<UNNotificationSettings>| {
                // SAFETY: a live settings object for the length of the call.
                let status = unsafe { settings.as_ref() }.authorizationStatus();
                if let Some(tx) = tx.lock().ok().and_then(|mut t| t.take()) {
                    let _ = tx.send(status);
                }
            });
            UNUserNotificationCenter::currentNotificationCenter()
                .getNotificationSettingsWithCompletionHandler(&answered);
        }
        Some(match rx.await.ok()? {
            UNAuthorizationStatus::NotDetermined => "unasked",
            UNAuthorizationStatus::Denied => "off",
            _ => "on",
        })
    }

    pub(super) fn take_back(tab_id: &str) {
        let ids = NSArray::from_retained_slice(&[NSString::from_str(&super::mac_banner_id(tab_id))]);
        UNUserNotificationCenter::currentNotificationCenter()
            .removeDeliveredNotificationsWithIdentifiers(&ids);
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

    /// B629 (E20, variant 2): a project's toasts stack under its header; a "needs you" one stays.
    #[test]
    fn b629_a_toast_is_grouped_under_its_project_and_a_waiting_one_stays() {
        let p = ("alpha-id".to_string(), "alpha".to_string());
        let on = ToastHow {
            group: true,
            keep: true,
        };
        let xml = toast_xml("alpha asks", "Merge <now>?", Some("Fix login"), Some(&p), on);
        assert!(
            xml.starts_with(
                r#"<toast scenario="reminder"><header id="alpha-id" title="alpha" arguments="open"/>"#
            ),
            "{xml}"
        );
        assert!(
            xml.contains("<text>Merge &lt;now&gt;?</text><text>Fix login</text>"),
            "{xml}"
        );
        assert!(
            xml.contains(r#"<action content="Quiet alpha for 1 h" arguments="quiet:alpha-id"/>"#),
            "{xml}"
        );
        // a finished turn: no reminder; grouping off: no header
        let done = toast_xml(
            "alpha finished",
            "Finished its turn",
            None,
            Some(&p),
            ToastHow {
                group: false,
                keep: false,
            },
        );
        assert!(done.starts_with("<toast><visual>"), "{done}");
        // no buttons (no project): Windows keeps no reminder without one, so none is asked
        assert!(toast_xml("t", "b", None, None, on).starts_with("<toast><visual>"));
    }

    #[test]
    fn b629_a_panes_toasts_share_its_tag_and_its_projects_group() {
        let p = ("alpha-id".to_string(), "alpha".to_string());
        assert_eq!(toast_tag("tab-1"), "tab-1");
        assert_eq!(toast_tag(&"x".repeat(80)).len(), 64);
        assert_eq!(
            toast_group(
                Some(&p),
                ToastHow {
                    group: true,
                    keep: false
                }
            ),
            "alpha-id"
        );
        assert_eq!(
            toast_group(
                Some(&p),
                ToastHow {
                    group: false,
                    keep: false
                }
            ),
            "mizar"
        );
        assert_eq!(
            toast_group(
                None,
                ToastHow {
                    group: true,
                    keep: false
                }
            ),
            "mizar"
        );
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
    fn a_panes_banner_has_one_name() {
        assert_eq!(mac_banner_id("tab-7"), "pane-tab-7");
        assert_ne!(mac_banner_id(""), mac_banner_id("tab-7"));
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
