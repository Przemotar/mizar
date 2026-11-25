//! B329: the macOS audit twin keeps rendering while another window covers it.
//!
//! AppKit tells a window when it is fully covered (`NSWindowOcclusionStateVisible` cleared), and
//! WKWebView then treats its page as hidden: it stops painting (a window shot comes back one flat
//! colour), pauses CSS animations, and throttles rAF / ResizeObserver, so a list that mounts its
//! rows from a measured size never mounts them. The audit twin is driven over `/ui/*` while the
//! owner works in his own full-screen window, so every shot-based check failed.
//!
//! Two switches, both ONLY when the UI driver is armed (`ui_driver::enabled`), so the owner's
//! normal launcher behaves exactly as before:
//! * WKWebView's `_setWindowOcclusionDetectionEnabled:NO` (WebKit's own private switch, present in
//!   WKWebViewPrivate.h since macOS 10.13): the page counts as visible whatever the window's
//!   occlusion state. Guarded with `respondsToSelector:` - a WebKit without it logs and does nothing.
//!   The switch alone is not enough (MEASURED on macOS 26: a popover's fade stayed on frame 0 and
//!   the window shot stayed one colour): WebKit recomputes visibility only on its next view-state
//!   event, so the view is hidden and unhidden in the same run-loop turn right after it.
//! * an `NSProcessInfo` activity (user-initiated, latency-critical, idle sleep still allowed), so
//!   App Nap does not coalesce the covered app's timers.

/// What to do for this launch. Pure, so the decision is tested on every platform.
#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    /// Not the audit twin: the owner's app keeps WebKit's default.
    Skip,
    /// The driver is armed, but this is not macOS (WebView2 has its own flags, set by the probes).
    NotMac,
    /// Armed on macOS, and this WebKit has the switch.
    Apply,
    /// Armed on macOS, but this WebKit lacks the private selector: a logged no-op.
    Unsupported,
}

pub fn decide(driver_armed: bool, is_macos: bool, has_selector: bool) -> Decision {
    match (driver_armed, is_macos, has_selector) {
        (false, _, _) => Decision::Skip,
        (true, false, _) => Decision::NotMac,
        (true, true, true) => Decision::Apply,
        (true, true, false) => Decision::Unsupported,
    }
}

/// Apply the unoccluded mode to `window` when the driver is armed. Called from the app's page-load
/// hook, so the main window and every detached session window get it (idempotent on a reload).
pub fn install<R: tauri::Runtime>(window: &tauri::Webview<R>) {
    let armed = crate::ui_driver::enabled();
    // The selector is only known inside the web view; `true` here lets Skip / NotMac decide first.
    match decide(armed, cfg!(target_os = "macos"), true) {
        Decision::Skip => return, // the owner's launcher: nothing changed, nothing logged
        Decision::NotMac => {
            log::info!("B329: unoccluded mode is macOS-only");
            return;
        }
        Decision::Apply | Decision::Unsupported => {}
    }
    #[cfg(target_os = "macos")]
    {
        let label = window.label().to_string();
        let res =
            window.with_webview(move |wv| {
                // SAFETY: on macOS `inner()` is the window's live WKWebView, and this closure runs on
                // the main thread, where WebKit must be called.
                let view = unsafe { (wv.inner() as *const objc2::runtime::AnyObject).as_ref() };
                let Some(view) = view else {
                    log::warn!("B329: unoccluded mode not applied to {label}: no web view");
                    return;
                };
                let sel = objc2::sel!(_setWindowOcclusionDetectionEnabled:);
                // SAFETY: respondsToSelector: is NSObject's, on a live object.
                let has: bool = unsafe { objc2::msg_send![view, respondsToSelector: sel] };
                hold_off_app_nap();
                match decide(armed, true, has) {
                    Decision::Apply => {
                        // SAFETY: the selector exists (checked above) and takes one BOOL.
                        let _: () =
                            unsafe { objc2::msg_send![view, _setWindowOcclusionDetectionEnabled: false] };
                        let now: bool = unsafe { objc2::msg_send![view, _windowOcclusionDetectionEnabled] };
                        // SAFETY: AppKit calls on the live view and its window, on the main thread.
                        let refocused = unsafe { recompute_visibility(view) };
                        log::warn!(
                        "B329: unoccluded mode applied to {label} (audit driver armed): WebKit occlusion \
                         detection off (reads {now}){}",
                        if refocused { ", first responder restored" } else { "" }
                    );
                    }
                    _ => log::warn!(
                        "B329: unoccluded mode NOT applied to {label}: this WebKit has no \
                     _setWindowOcclusionDetectionEnabled:"
                    ),
                }
            });
        if let Err(e) = res {
            log::warn!("B329: unoccluded mode not applied: with_webview: {e}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// The switch only stores a flag: WebKit keeps the visibility it computed when the (already
/// covered) window came up until its next view-state event. A hide and unhide in the same run-loop
/// turn is that event - nothing is drawn in between - and WebKit recomputes the page as visible.
/// Hiding a view that holds the first responder hands it to the next key view and unhiding does not
/// give it back (review), so the focus is put back when the web view or a descendant held it.
/// Returns whether it was. Safety: `view` is the live WKWebView; main thread.
#[cfg(target_os = "macos")]
unsafe fn recompute_visibility(view: &objc2::runtime::AnyObject) -> bool {
    use objc2::runtime::AnyObject;
    use objc2::{msg_send, sel};
    let window: *mut AnyObject = msg_send![view, window];
    let held = match window.as_ref() {
        None => false,
        Some(w) => {
            let fr: *mut AnyObject = msg_send![w, firstResponder];
            match fr.as_ref() {
                None => false,
                Some(fr) if std::ptr::eq(fr, view) => true,
                Some(fr) => {
                    let is_view: bool = msg_send![fr, respondsToSelector: sel!(isDescendantOf:)];
                    is_view && {
                        let inside: bool = msg_send![fr, isDescendantOf: view];
                        inside
                    }
                }
            }
        }
    };
    let _: () = msg_send![view, setHidden: true];
    let _: () = msg_send![view, setHidden: false];
    if held {
        if let Some(w) = window.as_ref() {
            let _: bool = msg_send![w, makeFirstResponder: view];
        }
    }
    held
}

/// One activity per process, held for its life (the token is leaked on purpose: ending it would
/// let App Nap back in), logged once.
#[cfg(target_os = "macos")]
fn hold_off_app_nap() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};
        let reason = NSString::from_str("audit driver: rendering while covered (B329)");
        let opts =
            NSActivityOptions::UserInitiatedAllowingIdleSystemSleep | NSActivityOptions::LatencyCritical;
        let token = NSProcessInfo::processInfo().beginActivityWithOptions_reason(opts, &reason);
        std::mem::forget(token);
        log::warn!("B329: App Nap held off for this process (audit driver armed)");
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_owners_app_is_never_changed() {
        // Not armed: skipped on every platform, whatever WebKit offers.
        for mac in [true, false] {
            for sel in [true, false] {
                assert_eq!(decide(false, mac, sel), Decision::Skip);
            }
        }
    }

    #[test]
    fn armed_on_a_mac_applies_only_with_the_selector() {
        assert_eq!(decide(true, true, true), Decision::Apply);
        assert_eq!(decide(true, true, false), Decision::Unsupported);
    }

    #[test]
    fn armed_elsewhere_is_not_mac() {
        assert_eq!(decide(true, false, true), Decision::NotMac);
        assert_eq!(decide(true, false, false), Decision::NotMac);
    }
}
