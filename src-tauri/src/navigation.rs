//! B273 (audit 5): what a window may navigate to. Every webview (the main window and each
//! `detached_*` window) stays on the app's own origin; a link that would carry the whole window to
//! a remote page is opened in the system browser instead, and anything else is refused.
//!
//! The handler sees different things per platform: WebView2 (Windows) reports top-level
//! navigations only, WKWebView (macOS) reports every frame's, the Artifacts panel's `lcpreview`
//! frame and the file drawer's `about:srcdoc` / `blob:` frames included. So the preview origin is
//! allowed only where frames reach the handler: on Windows it could only be a top-level load,
//! which must never happen (a custom scheme counts as a local origin with IPC there).

use tauri::{Manager, Runtime, Url};

/// Ignore a second external open inside this window, so a page cannot fire a burst of browser tabs.
const EXTERNAL_OPEN_GAP_MS: i64 = 1000;
static LAST_EXTERNAL_OPEN_MS: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);

/// What happens to one navigation.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Navigation {
    /// The app's own page (or a local frame of it): let the webview go.
    Allow,
    /// A web or mail link: refuse it here and hand it to the system browser / mail app.
    OpenExternally,
    /// Anything else: refused.
    Refuse,
}

fn same_origin(url: &Url, scheme: &str, host: &str, port: Option<u16>) -> bool {
    url.scheme().eq_ignore_ascii_case(scheme)
        && url.host_str().is_some_and(|h| h.eq_ignore_ascii_case(host))
        && url.port_or_known_default() == port.or_else(|| default_port(scheme))
}

fn default_port(scheme: &str) -> Option<u16> {
    match scheme {
        "http" => Some(80),
        "https" => Some(443),
        _ => None,
    }
}

/// Decide one navigation. `dev_url` is the dev server (debug builds only); `frames_reach_handler`
/// is true where the engine reports frame navigations too (macOS).
pub(crate) fn decide(url: &Url, dev_url: Option<&Url>, frames_reach_handler: bool) -> Navigation {
    let app_origin = same_origin(url, "tauri", "localhost", None)
        || same_origin(url, "http", "tauri.localhost", None)
        || same_origin(url, "https", "tauri.localhost", None)
        || dev_url.is_some_and(|d| {
            d.host_str()
                .is_some_and(|h| same_origin(url, d.scheme(), h, d.port_or_known_default()))
        });
    // `about:blank` / `about:srcdoc` frames and the app's own `blob:` / `data:` objects (the PDF
    // frame, a download) carry no remote origin of their own.
    let local_object = matches!(url.scheme(), "about" | "blob" | "data");
    let preview = same_origin(url, crate::session_artifacts::PREVIEW_SCHEME, "localhost", None)
        || same_origin(url, "http", "lcpreview.localhost", None)
        || same_origin(url, "https", "lcpreview.localhost", None);
    if preview {
        return if frames_reach_handler {
            Navigation::Allow
        } else {
            Navigation::Refuse
        };
    }
    if app_origin || local_object {
        return Navigation::Allow;
    }
    match url.scheme() {
        "http" | "https" | "mailto" => Navigation::OpenExternally,
        _ => Navigation::Refuse,
    }
}

/// The plugin that applies [`decide`] to every webview the app builds, config windows included.
pub(crate) fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("lc-navigation")
        .on_navigation(|webview, url| {
            let dev_url = if cfg!(debug_assertions) {
                webview.config().build.dev_url.clone()
            } else {
                None
            };
            match decide(url, dev_url.as_ref(), cfg!(target_os = "macos")) {
                Navigation::Allow => true,
                Navigation::OpenExternally => {
                    let now = chrono::Utc::now().timestamp_millis();
                    let last = LAST_EXTERNAL_OPEN_MS.swap(now, std::sync::atomic::Ordering::Relaxed);
                    if now - last >= EXTERNAL_OPEN_GAP_MS {
                        let target = url.to_string();
                        log::info!("navigation to a web link opened in the browser instead");
                        // Off the navigation callback (it runs on the UI thread).
                        tauri::async_runtime::spawn(async move {
                            if let Err(e) = crate::open_default::open_url(target).await {
                                log::warn!("could not open a web link externally: {e}");
                            }
                        });
                    }
                    false
                }
                Navigation::Refuse => {
                    log::warn!("refused a navigation to a {}: URL", url.scheme());
                    false
                }
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn a_window_stays_on_the_app_and_web_links_go_to_the_browser() {
        let dev = u("http://localhost:1435");
        for app in [
            "tauri://localhost/index.html?detached=abc",
            "http://tauri.localhost/index.html",
            "https://tauri.localhost/",
            "about:blank",
            "about:srcdoc",
            "blob:tauri://localhost/0b1c",
            "data:text/plain,x",
        ] {
            assert_eq!(decide(&u(app), None, false), Navigation::Allow, "{app}");
            assert_eq!(decide(&u(app), None, true), Navigation::Allow, "{app}");
        }
        // the dev server only when it is configured (debug builds), and only on its own port
        assert_eq!(
            decide(&u("http://localhost:1435/x"), Some(&dev), false),
            Navigation::Allow
        );
        assert_eq!(
            decide(&u("http://localhost:1435/x"), None, false),
            Navigation::OpenExternally
        );
        assert_eq!(
            decide(&u("http://localhost:9999/x"), Some(&dev), false),
            Navigation::OpenExternally
        );
        // look-alikes of the app origin are web pages, not the app
        assert_eq!(
            decide(&u("https://tauri.localhost.evil.example/"), None, false),
            Navigation::OpenExternally
        );
        assert_eq!(
            decide(&u("http://tauri.localhost:8080/"), None, false),
            Navigation::OpenExternally
        );
        for web in [
            "https://example.com/a",
            "http://example.com",
            "mailto:a@example.com",
        ] {
            assert_eq!(decide(&u(web), None, false), Navigation::OpenExternally, "{web}");
            assert_eq!(decide(&u(web), None, true), Navigation::OpenExternally, "{web}");
        }
        for other in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ms-settings:display",
            "ftp://example.com/",
        ] {
            assert_eq!(decide(&u(other), None, false), Navigation::Refuse, "{other}");
        }
    }

    #[test]
    fn the_preview_origin_is_a_frame_on_macos_and_never_a_window_on_windows() {
        let mac = u("lcpreview://localhost/tok123");
        let win = u("http://lcpreview.localhost/tok123");
        assert_eq!(decide(&mac, None, true), Navigation::Allow);
        assert_eq!(decide(&win, None, true), Navigation::Allow);
        // WebView2 reports top-level navigations only: there the preview would be the window itself
        assert_eq!(decide(&win, None, false), Navigation::Refuse);
        assert_eq!(decide(&mac, None, false), Navigation::Refuse);
    }
}
