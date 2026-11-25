//! R19 (O3): files dropped from Explorer into the window, on Windows.
//!
//! An HTML5 `drop` yields `File` objects without a path, and Windows has no named drag pasteboard.
//! Tauri's window-level drag-drop is not an option: `dragDropEnabled` must stay false or the
//! webview loses HTML5 drags (the pane swap and grid splitters run on them).
//!
//! WebView2's way: the page sends the files with `chrome.webview.postMessageWithAdditionalObjects`,
//! the host gets `ICoreWebView2File` (whose `Path` is on disk). This listens for the STRING message
//! `{"kind":"lc-drop","id":N}` and emits `lc-dropped-paths` `{ id, paths }` to that window; every
//! other web message is left alone. Off Windows: tests only.
//!
//! B393: the message must be a string, never an object. wry registers its own WebMessageReceived
//! handler first (Tauri's IPC shares the channel) and it does `TryGetWebMessageAsString(..)?`,
//! which fails for a non-string message - and WebView2 stops at the first handler that returns a
//! failing HRESULT, so an object message never reached this one (measured 2026-11-01: a plain
//! string arrived, `{kind:"lc-drop"}` as an object did not). The price of a string is one
//! `console.error("missing field cmd")` from Tauri's IPC parser per drop, in devtools only.
#![cfg_attr(not(windows), allow(dead_code))]

/// The web message the frontend sends with the dropped files attached.
pub(crate) const DROP_KIND: &str = "lc-drop";
/// The event the paths come back on.
pub(crate) const DROPPED_EVENT: &str = "lc-dropped-paths";

#[derive(Clone, serde::Serialize)]
pub(crate) struct DroppedPaths {
    pub id: u64,
    pub paths: Vec<String>,
}

/// The drop id inside a `{"kind":"lc-drop","id":N}` message, or None for any other message.
/// The message arrives as the string the page posted; a JSON-encoded string (what
/// `WebMessageAsJson` would hand over for it) is unwrapped once, so both readings agree.
pub(crate) fn parse_drop_message(json: &str) -> Option<u64> {
    let mut v: serde_json::Value = serde_json::from_str(json).ok()?;
    if let serde_json::Value::String(inner) = &v {
        v = serde_json::from_str(inner).ok()?;
    }
    if v.get("kind")?.as_str()? != DROP_KIND {
        return None;
    }
    v.get("id")?.as_u64()
}

#[cfg(windows)]
pub(crate) fn install(window: &tauri::WebviewWindow) {
    use tauri::Emitter;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows::core::{Interface, PWSTR};

    let app = window.clone();
    let result = window.with_webview(move |wv| unsafe {
        let Ok(core) = wv.controller().CoreWebView2() else {
            log::warn!("drop_paths: no CoreWebView2 - file drops from Explorer stay unsupported");
            return;
        };
        let emit_to = app.clone();
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_sender, args| {
            let Some(args) = args else { return Ok(()) };
            // A string, like the page sends (see the module note); any other message is not ours.
            let mut text = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut text).is_err() {
                return Ok(());
            }
            let Some(id) = parse_drop_message(&take_pwstr(text)) else {
                return Ok(());
            };
            let mut paths = Vec::new();
            match args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() {
                Err(e) => log::warn!("drop_paths: drop {id}: no AdditionalObjects on this WebView2 ({e})"),
                Ok(args2) => match args2.AdditionalObjects() {
                    Err(e) => log::warn!("drop_paths: drop {id}: AdditionalObjects failed: {e}"),
                    Ok(objects) => {
                        let mut count = 0u32;
                        let _ = objects.Count(&mut count);
                        for i in 0..count {
                            let Ok(obj) = objects.GetValueAtIndex(i) else {
                                continue;
                            };
                            let Ok(file) = obj.cast::<ICoreWebView2File>() else {
                                log::warn!("drop_paths: drop {id}: object {i} is not a file");
                                continue;
                            };
                            let mut p = PWSTR::null();
                            match file.Path(&mut p) {
                                Ok(()) => {
                                    let path = take_pwstr(p);
                                    if !path.is_empty() {
                                        paths.push(path);
                                    }
                                }
                                Err(e) => log::warn!("drop_paths: drop {id}: Path({i}) failed: {e}"),
                            }
                        }
                    }
                },
            }
            if let Err(e) = emit_to.emit_to(emit_to.label(), DROPPED_EVENT, DroppedPaths { id, paths }) {
                log::warn!("drop_paths: drop {id}: emit failed: {e}");
            }
            Ok(())
        }));
        let mut token = 0i64;
        if let Err(e) = core.add_WebMessageReceived(&handler, &mut token) {
            log::warn!("drop_paths: add_WebMessageReceived failed: {e}");
        }
    });
    if let Err(e) = result {
        log::warn!("drop_paths: with_webview failed: {e}");
    }
}

#[cfg(not(windows))]
pub(crate) fn install(_window: &tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_drop_message_is_taken() {
        assert_eq!(parse_drop_message(r#"{"kind":"lc-drop","id":7}"#), Some(7));
        assert_eq!(parse_drop_message(r#"{"kind":"other","id":7}"#), None);
        // Tauri's own IPC travels the same channel - never ours.
        assert_eq!(
            parse_drop_message(r#"{"cmd":"plugin:event|emit","callback":1}"#),
            None
        );
        assert_eq!(parse_drop_message("not json"), None);
        assert_eq!(parse_drop_message(r#"{"kind":"lc-drop"}"#), None);
    }

    #[test]
    fn the_string_message_reads_the_same_as_json_or_as_text() {
        // B393: the page posts a STRING (an object never gets past wry's handler). The handler reads
        // it as text; the JSON reading of the same message is a string literal - both give the id.
        let text = r#"{"kind":"lc-drop","id":12}"#;
        assert_eq!(parse_drop_message(text), Some(12));
        let as_json = serde_json::to_string(text).unwrap();
        assert_eq!(parse_drop_message(&as_json), Some(12));
        assert_eq!(parse_drop_message(r#""plain-string""#), None);
    }
}
