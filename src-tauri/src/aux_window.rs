//! B691 / B686: the app's auxiliary windows (the profiler, a subagent's window, the raw PTY
//! window) are built here, never by the page's `new WebviewWindow`. WebView2 runs one browser per
//! data folder and refuses a second webview whose browser arguments differ (Tauri's own docs: such
//! webviews "must have different data directories"); the page's API has no way to pass them, so
//! since the main window carries `cdp_switch::BROWSER_ARGS` (c6b392ce) a window made by the page
//! would come up with wry's defaults and fail. One opener, the main window's arguments, open or
//! focus.
//!
//! Async, as `detach_tab_to_window`: a sync command builds on the main thread, and a webview built
//! there waits on itself (s691).

/// The label prefix the capabilities allow (`capabilities/default.json`: `["main", "detached_*"]`).
pub const LABEL_PREFIX: &str = "detached_";

/// A window the page may ask for: a `detached_` label of letters, digits and `_`, and an app page
/// URL (`index.html?...`), so the command opens nothing outside the app.
pub fn valid_request(label: &str, url: &str) -> Result<(), String> {
    let rest = label
        .strip_prefix(LABEL_PREFIX)
        .ok_or_else(|| format!("window label must start with {LABEL_PREFIX}"))?;
    if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err("window label may hold letters, digits and _ only".into());
    }
    if !url.starts_with("index.html?") || url.contains("://") {
        return Err("window url must be an app page (index.html?...)".into());
    }
    Ok(())
}

/// Open the window, or focus it when it is already open. Resolves to its label.
#[tauri::command]
pub(crate) async fn open_aux_window(
    app: tauri::AppHandle,
    label: String,
    url: String,
    title: String,
    width: f64,
    height: f64,
) -> Result<String, String> {
    use tauri::Manager;
    valid_request(&label, &url)?;
    if let Some(existing) = app.get_webview_window(&label) {
        crate::raise_window(&existing);
        return Ok(label);
    }
    let win = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(url.into()))
        .title(title)
        .inner_size(width.clamp(480.0, 4000.0), height.clamp(360.0, 3000.0))
        .center()
        .additional_browser_args(crate::cdp_switch::BROWSER_ARGS)
        .build()
        .map_err(|e| format!("WebviewWindowBuilder: {e}"))?;
    crate::webview_recovery::install(&win);
    Ok(label)
}

#[cfg(test)]
mod tests {
    use super::*;

    // B691: the opener builds only the app's own pages, under the capabilities' prefix
    #[test]
    fn only_an_app_page_under_the_prefix_is_opened() {
        assert!(valid_request("detached_profiler_main", "index.html?profiler=1").is_ok());
        assert!(valid_request("profiler", "index.html?profiler=1").is_err());
        assert!(valid_request("detached_", "index.html?x=1").is_err());
        assert!(valid_request("detached_a-b", "index.html?x=1").is_err());
        assert!(valid_request("detached_ok", "https://example.com/").is_err());
        assert!(valid_request("detached_ok", "index.html?u=https://example.com").is_err());
    }
}
