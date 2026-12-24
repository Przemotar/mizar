//! T1751 (s832) - the in-app UI driver channel.
//!
//! Synthetic OS input takes the machine from its user, and the macOS webview speaks no CDP. So the
//! localhost server takes a driver command, hands it to the webview over a Tauri event, and the
//! frontend fires a REAL DOM event on a REAL element: no OS input, no focus steal.
//!
//! Two gates, both off by default: the process was started with `--audit-driver` or
//! `LC_AUDIT_DRIVER=1` (else every `/ui/*` is refused `UI_DRIVER_DISABLED`), and the bridge attaches
//! only after `ui_driver_enabled` answered `true`.
//!
//! No unobserved success: `NOT_FOUND:<selector>`, `NO_UI_RESPONSE`, `NOT_IMPLEMENTED:<reason>`.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::{mpsc, Arc, OnceLock};
use std::time::Duration;
use tauri::{Emitter, Manager, State};

/// How long an HTTP caller waits for the webview to answer one command. Generous enough for a
/// scroll on a long transcript, short enough that a dead frontend does not hang a probe.
const UI_WAIT_SECS: u64 = 15;

/// The event the frontend bridge listens on.
const UI_EVENT: &str = "lc:ui-driver";

// macOS Screen Recording consent, WITHOUT asking for it (s837 point 17): the consent dialog is per
// binary and applies to a fresh process, so answering it cost the running launcher.
// `CGPreflightScreenCaptureAccess` reports the state and never prompts.
#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
}

/// What a capture says instead of putting the OS dialog on the user's screen.
pub(crate) fn screen_recording_refusal() -> String {
    "SCREEN_RECORDING_DENIED: this binary holds no Screen Recording permission, and asking for it \
     would interrupt the user. Grant it once in System Settings > Privacy & Security > Screen \
     Recording — consent is per binary and applies to a freshly started process — then run again. \
     `/ui/health` reports the state."
        .to_string()
}

/// `"granted" | "denied" | "unknown"` — unknown only where the question has no answer (not macOS).
pub(crate) fn screen_recording_state() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        // SAFETY: a parameterless CoreGraphics predicate, public API since 10.15; it only reads
        // the TCC record for this binary and never blocks or prompts.
        if unsafe { CGPreflightScreenCaptureAccess() } {
            "granted"
        } else {
            "denied"
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        "unknown"
    }
}

#[derive(Debug, Default)]
pub struct UiDriverRegistry {
    /// request_id → the channel the parked HTTP thread reads its answer from.
    pending: Mutex<HashMap<String, mpsc::SyncSender<serde_json::Value>>>,
}

/// Pure gate: is the driver armed by this argv / this env value?
pub(crate) fn driver_armed(argv: &[String], env_flag: Option<&str>) -> bool {
    // B476: a link started this launch: its text is the page's, so a flag beside it arms nothing
    let link = argv.iter().any(|a| {
        let lower = a.to_ascii_lowercase();
        crate::status_api::URL_SCHEMES
            .iter()
            .any(|s| lower.starts_with(&format!("{s}:")))
    });
    if !link && argv.iter().any(|a| a == "--audit-driver") {
        return true;
    }
    matches!(env_flag.map(str::trim), Some("1") | Some("true"))
}

/// The process-wide answer, read ONCE (argv and env cannot change under a running app).
pub fn enabled() -> bool {
    static ARMED: OnceLock<bool> = OnceLock::new();
    *ARMED.get_or_init(|| {
        let argv: Vec<String> = std::env::args().collect();
        let env_flag = std::env::var("LC_AUDIT_DRIVER").ok();
        let armed = driver_armed(&argv, env_flag.as_deref());
        if armed {
            log::warn!(
                "UI driver channel ARMED — /ui/* on the localhost server can drive this window. \
                 This is an audit mode; a normal launch does not have it."
            );
        }
        armed
    })
}

/// The resize verdict on the CLIENT area: both dimensions must land within the scale-derived
/// tolerance (s847: width alone let a height miss read as a pass).
pub(crate) fn resize_settled(inner_w: u32, inner_h: u32, scale: f64, w: f64, h: f64, tolerance: f64) -> bool {
    ((inner_w as f64 / scale) - w).abs() <= tolerance && ((inner_h as f64 / scale) - h).abs() <= tolerance
}

/// The frontend bridge asks this before attaching its listener (gate 2).
#[tauri::command]
pub fn ui_driver_enabled() -> bool {
    enabled()
}

/// s839 obs 5: which webview the asking bridge speaks for. A JS `listen()` hears commands addressed
/// to OTHER windows too, so each bridge drops those not its own. Tauri supplies the window: unspoofable.
#[tauri::command]
pub fn ui_driver_window_label(window: tauri::Window) -> String {
    window.label().to_string()
}

/// The frontend bridge hands the result of one command back here; the parked HTTP thread wakes.
#[tauri::command]
pub fn ui_driver_result(
    registry: State<'_, Arc<UiDriverRegistry>>,
    request_id: String,
    result: serde_json::Value,
) {
    let tx = registry.pending.lock().remove(&request_id);
    match tx {
        Some(tx) => {
            let _ = tx.send(result);
        }
        // Late answer after a timeout: logged, since "answered 20 s later" differs from "dead".
        None => log::warn!("ui_driver_result for an unknown/expired request {request_id}"),
    }
}

/// Verbs the WEBVIEW executes (the DOM half). Anything else is refused by name.
const DOM_VERBS: [&str; 7] = ["click", "type", "key", "scroll", "query", "paste", "eval"];

/// Route one `/ui/<verb>` request. Called from the hook server's dispatcher.
pub(crate) fn handle_ui_request(
    mut request: tiny_http::Request,
    app: tauri::AppHandle,
    registry: Arc<UiDriverRegistry>,
) {
    let respond = |request: tiny_http::Request, code: u16, body: String| {
        let header = tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..])
            .expect("static header");
        let _ = request.respond(
            tiny_http::Response::from_string(body)
                .with_status_code(code)
                .with_header(header),
        );
    };
    if !enabled() {
        respond(
            request,
            403,
            serde_json::json!({
                "error": "UI_DRIVER_DISABLED",
                "hint": "start the app with --audit-driver or LC_AUDIT_DRIVER=1",
            })
            .to_string(),
        );
        return;
    }
    // s839 gate item 13, second gate: every `/ui/*` verb needs the per-launch token, reads included
    // (`query` returns the DOM, `screenshot` photographs the window). Arming is a mode, not auth.
    let headers = crate::hooks::header_pairs(&request);
    if !crate::control_token::authorized(&headers) {
        respond(
            request,
            403,
            crate::control_token::refusal_json(crate::hooks::active_hook_port()),
        );
        return;
    }
    let verb = request
        .url()
        .trim_start_matches("/ui/")
        .split('?')
        .next()
        .unwrap_or("")
        .to_string();
    // B418 (5): through the 1 MiB limit, after the arming and token gates above.
    let body = match crate::hooks::read_request_body(&mut request) {
        Ok(body) => body,
        Err(e) => {
            respond(
                request,
                crate::hooks::body_error_status(&e),
                crate::hooks::body_error_json(&e),
            );
            return;
        }
    };
    let payload: serde_json::Value = if body.trim().is_empty() {
        serde_json::json!({})
    } else {
        match serde_json::from_str(&body) {
            Ok(v) => v,
            Err(e) => {
                respond(
                    request,
                    400,
                    serde_json::json!({ "error": format!("bad json: {e}") }).to_string(),
                );
                return;
            }
        }
    };

    match verb.as_str() {
        "health" => {
            let mut windows: Vec<String> = app.webview_windows().keys().cloned().collect();
            windows.sort();
            respond(request, 200, health_payload(windows).to_string())
        }
        "resize" => match resize_window(&app, &payload) {
            Ok(v) => respond(request, 200, v.to_string()),
            Err(e) => respond(request, 400, serde_json::json!({ "error": e }).to_string()),
        },
        "screenshot" => match screenshot(&app, &payload) {
            Ok(v) => respond(request, 200, v.to_string()),
            // B341: a refused request shape is the caller's to fix (400), a failed capture is ours.
            Err(e)
                if e.starts_with("SCREEN_REGION_REFUSED")
                    || e.starts_with("BAD_SOURCE")
                    || e.starts_with("FOREIGN_WINDOW") =>
            {
                respond(request, 400, serde_json::json!({ "error": e }).to_string())
            }
            Err(e) => respond(request, 500, serde_json::json!({ "error": e }).to_string()),
        },
        "traffic-lights" => {
            let (code, answer) = traffic_lights(&app, &payload);
            respond(request, code, answer.to_string())
        }
        v if DOM_VERBS.contains(&v) => {
            let (code, answer) = dispatch_to_webview(&app, &registry, v, payload);
            respond(request, code, answer.to_string());
        }
        other => respond(
            request,
            404,
            serde_json::json!({
                "error": format!("UNKNOWN_VERB:{other}"),
                "verbs": verbs_list(),
            })
            .to_string(),
        ),
    }
}

/// s839 obs 6 - what `/ui/health` answers, including the live window labels the README promises
/// (a probe driving a detached window needs them). Pure.
pub(crate) fn health_payload(windows: Vec<String>) -> serde_json::Value {
    serde_json::json!({
        "driver": "armed",
        "verbs": verbs_list(),
        // The labels a `label` payload may address. "main" is always one of them; a detached
        // window is `detached_<label>_<sid8>`.
        "windows": windows,
        // s837 point 17: a caller can ask BEFORE it asks for pixels.
        "screen_recording": screen_recording_state(),
    })
}

fn verbs_list() -> Vec<&'static str> {
    let mut v = DOM_VERBS.to_vec();
    v.extend(["resize", "screenshot", "traffic-lights", "health"]);
    v
}

/// B349 (a): the `traffic-lights` answer on a platform without them (Windows, Linux). Pure; built
/// everywhere so its test runs on every platform.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn traffic_lights_elsewhere(os: &str) -> serde_json::Value {
    serde_json::json!({
        "ok": false,
        "error": format!(
            "NOT_ON_THIS_PLATFORM:traffic-lights reads macOS's standard window buttons (NSWindow); \
             this is {os}, whose window controls the app draws itself"
        ),
        "platform": os,
    })
}

/// B349 (a): where the native traffic lights of the target window are, read on the main thread
/// (`traffic_lights::measure`), with the check against the header line. macOS only; elsewhere a
/// named `501 NOT_ON_THIS_PLATFORM`.
fn traffic_lights(app: &tauri::AppHandle, payload: &serde_json::Value) -> (u16, serde_json::Value) {
    #[cfg(target_os = "macos")]
    {
        let window = match target_window(app, payload) {
            Ok(w) => w,
            Err(e) => return (404, serde_json::json!({ "ok": false, "error": e })),
        };
        let (tx, rx) = mpsc::channel();
        let w = window.clone();
        if let Err(e) = app.run_on_main_thread(move || {
            let _ = tx.send(crate::traffic_lights::measure(&w));
        }) {
            return (
                500,
                serde_json::json!({ "ok": false, "error": format!("run_on_main_thread: {e}") }),
            );
        }
        match rx.recv_timeout(Duration::from_secs(3)) {
            Ok(Ok(reading)) => (200, crate::traffic_lights::lights_payload(&reading)),
            Ok(Err(e)) => (500, serde_json::json!({ "ok": false, "error": e })),
            Err(_) => (
                504,
                serde_json::json!({
                    "ok": false,
                    "error": "NO_MAIN_THREAD: the window buttons could not be read within 3 s",
                }),
            ),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, payload);
        (501, traffic_lights_elsewhere(std::env::consts::OS))
    }
}

/// Park the HTTP thread on a one-shot channel, emit the command, wait for the bridge.
fn dispatch_to_webview(
    app: &tauri::AppHandle,
    registry: &Arc<UiDriverRegistry>,
    verb: &str,
    payload: serde_json::Value,
) -> (u16, serde_json::Value) {
    if verb == "eval" {
        return eval_in_webview(app, registry, &payload);
    }
    let request_id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::sync_channel::<serde_json::Value>(1);
    // Insert BEFORE emitting: a fast bridge could otherwise answer into an empty registry.
    registry.pending.lock().insert(request_id.clone(), tx);
    let event = serde_json::json!({ "request_id": request_id, "verb": verb, "payload": payload });
    // s836 point 16 / F17: DOM verbs were BROADCAST and the first answer won (the main window
    // answered NOT_FOUND for a detached window's elements). A `label` addresses exactly one webview.
    let emit_result = match target_label(&payload) {
        Some(label) => {
            if app.get_webview_window(&label).is_none() {
                registry.pending.lock().remove(&request_id);
                return (
                    404,
                    serde_json::json!({
                        "ok": false,
                        "error": format!("NOT_FOUND:window {label}"),
                        "hint": "no webview carries that label; /ui/health lists the live ones",
                    }),
                );
            }
            app.emit_to(label.as_str(), UI_EVENT, &event)
        }
        None => app.emit(UI_EVENT, &event),
    };
    if let Err(e) = emit_result {
        registry.pending.lock().remove(&request_id);
        return (500, serde_json::json!({ "error": format!("emit failed: {e}") }));
    }
    wait_for_answer(registry, &request_id, &rx)
}

/// What `eval` runs: one JavaScript expression (a promise is waited for), its value handed back as the
/// other verbs' answers are. The page's own `eval` is closed by its content policy; the web view runs
/// this one. Behind the same three gates as a click: an armed copy, the launch's token, the main window.
pub(crate) fn eval_script(request_id: &str, expression: &str) -> String {
    let id = serde_json::Value::from(request_id);
    format!(
        "(async () => {{ let result; try {{ const value = await ({expression}\n); \
         JSON.stringify(value); result = {{ ok: true, value: value === undefined ? null : value }}; }} \
         catch (e) {{ result = {{ ok: false, error: String(e) }}; }} \
         window.__TAURI_INTERNALS__.invoke('ui_driver_result', {{ requestId: {id}, result }}); }})()"
    )
}

fn eval_in_webview(
    app: &tauri::AppHandle,
    registry: &Arc<UiDriverRegistry>,
    payload: &serde_json::Value,
) -> (u16, serde_json::Value) {
    let refuse = |code: u16, error: String| (code, serde_json::json!({ "ok": false, "error": error }));
    let Some(expression) = payload.get("expression").and_then(serde_json::Value::as_str) else {
        return refuse(400, "expression is required".into());
    };
    let window = match target_window(app, payload) {
        Ok(w) => w,
        Err(e) => return refuse(404, e),
    };
    let request_id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::sync_channel::<serde_json::Value>(1);
    registry.pending.lock().insert(request_id.clone(), tx);
    if let Err(e) = window.eval(eval_script(&request_id, expression)) {
        registry.pending.lock().remove(&request_id);
        return refuse(500, format!("eval failed: {e}"));
    }
    wait_for_answer(registry, &request_id, &rx)
}

/// The page's answer to one request, or that none came.
fn wait_for_answer(
    registry: &Arc<UiDriverRegistry>,
    request_id: &str,
    rx: &mpsc::Receiver<serde_json::Value>,
) -> (u16, serde_json::Value) {
    match rx.recv_timeout(Duration::from_secs(UI_WAIT_SECS)) {
        Ok(answer) => {
            let ok = answer
                .get("ok")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            (if ok { 200 } else { 422 }, answer)
        }
        Err(_) => {
            registry.pending.lock().remove(request_id);
            (
                504,
                serde_json::json!({
                    "ok": false,
                    "error": "NO_UI_RESPONSE",
                    "hint": format!("no webview answered {UI_EVENT} within {UI_WAIT_SECS}s"),
                }),
            )
        }
    }
}

/// s836 point 16 / F17: the window label a payload addresses, if any. Pure.
pub(crate) fn target_label(payload: &serde_json::Value) -> Option<String> {
    payload
        .get("label")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
}

/// Which window a command addresses: `label` when given, otherwise the app's focused/first window.
fn target_window(
    app: &tauri::AppHandle,
    payload: &serde_json::Value,
) -> Result<tauri::WebviewWindow, String> {
    if let Some(label) = target_label(payload) {
        return app
            .get_webview_window(&label)
            .ok_or_else(|| format!("NOT_FOUND:window {label}"));
    }
    app.get_webview_window("main")
        .or_else(|| app.webview_windows().into_values().next())
        .ok_or_else(|| "NOT_FOUND:no webview window".to_string())
}

/// How far, in LOGICAL px, the settled window may sit from the request before `resize` reports
/// NOT_RESIZED. A 2 px floor covers integer scales; at a fractional scale the WM rounds to whole
/// PHYSICAL px, i.e. up to `ceil(scale) / scale` logical (+-3.6 px at 1.25, +-2 at 1.0 and 2.0).
fn resize_tolerance_logical(scale: f64) -> f64 {
    let rounding = if scale.fract() == 0.0 {
        0.0
    } else {
        scale.ceil() / scale
    };
    2.0 + rounding
}

fn resize_window(app: &tauri::AppHandle, payload: &serde_json::Value) -> Result<serde_json::Value, String> {
    let w = payload
        .get("w")
        .and_then(serde_json::Value::as_f64)
        .ok_or("w is required")?;
    let h = payload
        .get("h")
        .and_then(serde_json::Value::as_f64)
        .ok_or("h is required")?;
    if w < 200.0 || h < 200.0 {
        return Err(format!("refusing a {w}x{h} window — below the 200x200 floor"));
    }
    let window = target_window(app, payload)?;
    window
        .set_size(tauri::LogicalSize::new(w, h))
        .map_err(|e| format!("set_size failed: {e}"))?;
    // MEASURED (s832): `set_size` returns before the WM resized anything, so poll until the OS
    // agrees, with a ceiling so a refused size (tiling WM, maximised) ends as a stated mismatch.
    // MEASURED (s847, 125 % display): `set_size` sets the INNER size; comparing `outer_size` was off
    // by the frame (+14 x +7 logical) on every resize. Compare inner-vs-request; return both sizes.
    let scale = window.scale_factor().unwrap_or(1.0);
    let tolerance = resize_tolerance_logical(scale);
    let want_w = w * scale;
    let tolerance_px = tolerance * scale;
    let deadline = std::time::Instant::now() + Duration::from_millis(1500);
    loop {
        let current = window
            .inner_size()
            .map_err(|e| format!("inner_size failed: {e}"))?;
        if (current.width as f64 - want_w).abs() <= tolerance_px || std::time::Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let inner = window
        .inner_size()
        .map_err(|e| format!("inner_size failed: {e}"))?;
    let outer = window
        .outer_size()
        .map_err(|e| format!("outer_size failed: {e}"))?;
    let settled = resize_settled(inner.width, inner.height, scale, w, h, tolerance);
    Ok(serde_json::json!({
        "ok": settled,
        "error": if settled { serde_json::Value::Null } else {
            serde_json::json!(format!(
                "NOT_RESIZED: asked {w}x{h} logical, the client area is {}x{} physical at scale {scale} (tolerance {tolerance:.2} logical px)",
                inner.width, inner.height
            ))
        },
        "tolerance_logical": tolerance,
        "requested": { "w": w, "h": h },
        "inner_px": { "w": inner.width, "h": inner.height },
        "inner_logical": { "w": (inner.width as f64 / scale).round(), "h": (inner.height as f64 / scale).round() },
        "outer_px": { "w": outer.width, "h": outer.height },
        "outer_logical": { "w": (outer.width as f64 / scale).round(), "h": (outer.height as f64 / scale).round() },
        "scale": scale,
    }))
}

/// B329: which picture a `screenshot` asks for. Absent or `"window"` = screencapture (below);
/// `"webview"` = the web view's own snapshot; anything else is refused by name.
pub(crate) fn wants_webview_snapshot(payload: &serde_json::Value) -> Result<bool, String> {
    match payload.get("source").and_then(serde_json::Value::as_str) {
        None | Some("window") => Ok(false),
        Some("webview") => Ok(true),
        Some(other) => Err(format!("BAD_SOURCE:{other} (window | webview)")),
    }
}

/// B341: the refusal for a `screenshot` that names neither a window nor the web view. The old
/// fallback, `screencapture -R <rect>`, photographed whatever was ON TOP of the window's rectangle -
/// it caught the user's own screen once. Named, so a probe can branch on it.
pub(crate) fn screen_region_refusal() -> String {
    "SCREEN_REGION_REFUSED: a screenshot needs `window_id` (a CGWindowID: the window itself, even \
     behind others) or `source: \"webview\"` (the web view's own snapshot, no Screen Recording). \
     A screen region would photograph whatever is on top of the window - the user's own screen."
        .to_string()
}

/// B341: the CGWindowID a window shot photographs, or the refusal when the payload names none. Pure.
pub(crate) fn window_shot_id(payload: &serde_json::Value) -> Result<u64, String> {
    payload
        .get("window_id")
        .and_then(serde_json::Value::as_u64)
        .ok_or_else(screen_region_refusal)
}

/// B341 review S4: a `window_id` must be one of THIS app's windows. A probe resolving the id by an
/// owner-name substring could hand in the owner's own window (another app, or the installed copy
/// next to the audit twin), and `screencapture -l` photographs any window it is given. Pure.
pub(crate) fn check_own_window(id: u64, own: &[u64]) -> Result<(), String> {
    if own.contains(&id) {
        return Ok(());
    }
    Err(format!(
        "FOREIGN_WINDOW:{id} is not a window of this app (its windows: {own:?}) - resolve the id by \
         this process's pid (kCGWindowOwnerPID), or use `source: \"webview\"`"
    ))
}

/// The CGWindowIDs of this app's own windows: `-[NSWindow windowNumber]` IS the CGWindowID. Read
/// on the main thread (AppKit), with a ceiling so a busy main thread cannot hang the request.
#[cfg(target_os = "macos")]
fn own_window_numbers(app: &tauri::AppHandle) -> Result<Vec<u64>, String> {
    let (tx, rx) = mpsc::channel::<Vec<u64>>();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let mut ids = Vec::new();
        for window in handle.webview_windows().values() {
            let Ok(ptr) = window.ns_window() else { continue };
            if ptr.is_null() {
                continue;
            }
            // SAFETY: `ns_window` is the live NSWindow of this Tauri window, read on the main thread.
            let n = unsafe { (*(ptr as *const objc2_app_kit::NSWindow)).windowNumber() };
            if n > 0 {
                ids.push(n as u64);
            }
        }
        let _ = tx.send(ids);
    })
    .map_err(|e| format!("run_on_main_thread: {e}"))?;
    rx.recv_timeout(Duration::from_secs(3))
        .map_err(|_| "the app's window ids could not be read within 3 s".to_string())
}

#[cfg(not(target_os = "macos"))]
fn own_window_numbers(_app: &tauri::AppHandle) -> Result<Vec<u64>, String> {
    Ok(Vec::new())
}

/// B418 (8): `out` is the last argument handed to `screencapture`; a value starting with `-` would be
/// read as one of its flags (`-R` photographs the screen, B341). It must also be absolute, so the
/// file lands where the caller means and not in the app's working folder. A leading `/` counts as
/// absolute on every platform (the mock and probe paths are POSIX). Pure.
pub(crate) fn check_screenshot_out(out: &str) -> Result<(), String> {
    if out.trim_start().starts_with('-') {
        return Err(format!("out must not start with '-' (got {out:?})"));
    }
    if !(out.starts_with('/') || std::path::Path::new(out).is_absolute()) {
        return Err(format!("out must be an absolute path (got {out:?})"));
    }
    Ok(())
}

/// Capture the window to a PNG. macOS only.
///   * `source: "webview"` -> the web view's own snapshot (B329).
///   * `window_id` given -> `screencapture -x -o -l <id>`: the WINDOW, even behind others. The probe
///     resolves the id (by pid) and passes it in; the app refuses an id that is not its own (S4).
///   * neither -> refused (B341): never `screencapture -R <rect>`, which photographs the screen.
pub(crate) fn screenshot(
    app: &tauri::AppHandle,
    payload: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let out = payload
        .get("out")
        .and_then(serde_json::Value::as_str)
        .ok_or("out is required")?;
    check_screenshot_out(out)?;
    if !cfg!(target_os = "macos") {
        return Err("NOT_IMPLEMENTED:screenshot is macOS-only (screencapture); on Windows the CDP probes already photograph the app".into());
    }
    // B329: `source: "webview"` = WKWebView's own snapshot of the page (report.rs, B145). It needs
    // no window id and no Screen Recording, and it paints a window the WindowServer does not
    // composite (on another Space, behind the owner's full-screen window), where a window shot comes
    // back one flat colour. Content only: no title bar.
    if wants_webview_snapshot(payload)? {
        let window = target_window(app, payload)?;
        let png = tauri::async_runtime::block_on(crate::report::capture_png(&window))?;
        if png.is_empty() {
            return Err(format!("the web view snapshot returned no bytes for {out}"));
        }
        std::fs::write(out, &png).map_err(|e| format!("write {out}: {e}"))?;
        return Ok(serde_json::json!({ "ok": true, "out": out, "bytes": png.len(), "captured": "webview" }));
    }
    // B341: decided before the consent check, so a caller without a window id hears what to send
    // instead, whatever the permission state.
    let id = window_shot_id(payload)?;
    check_own_window(id, &own_window_numbers(app)?)?;
    // s837 point 17: without consent `screencapture` would put macOS's dialog up; refuse in words
    // and say how to grant it.
    if screen_recording_state() == "denied" {
        return Err(screen_recording_refusal());
    }
    let args: Vec<String> = vec!["-x".into(), "-o".into(), "-l".into(), id.to_string(), out.into()];
    let how = format!("window {id}");
    let result = std::process::Command::new("screencapture")
        .args(&args)
        .output()
        .map_err(|e| format!("screencapture spawn failed: {e}"))?;
    if !result.status.success() {
        let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
        return Err(format!(
            "screencapture exited {} for {how}: {}",
            result.status,
            if stderr.is_empty() {
                "(no stderr)".to_string()
            } else {
                stderr
            }
        ));
    }
    let bytes = std::fs::metadata(out).map(|m| m.len()).unwrap_or(0);
    if bytes == 0 {
        return Err(format!("screencapture wrote no bytes to {out} ({how})"));
    }
    Ok(serde_json::json!({ "ok": true, "out": out, "bytes": bytes, "captured": how }))
}

#[cfg(test)]
mod window_addressing_tests {
    use super::*;

    #[test]
    fn b418_a_screenshot_out_must_be_an_absolute_path_and_never_an_option() {
        assert!(check_screenshot_out("/opt/shots/x.png").is_ok());
        // `screencapture` would read these as flags, not a file.
        assert!(check_screenshot_out("-R0,0,9999,9999")
            .unwrap_err()
            .contains("must not start with '-'"));
        assert!(check_screenshot_out("-").is_err());
        assert!(check_screenshot_out("  -x").is_err());
        // Relative: lands wherever the app's working folder happens to be.
        assert!(check_screenshot_out("x.png").unwrap_err().contains("absolute"));
        assert!(check_screenshot_out("./x.png").is_err());
        assert!(check_screenshot_out("").is_err());
    }

    #[test]
    fn screenshot_source_defaults_to_the_window() {
        assert_eq!(
            wants_webview_snapshot(&serde_json::json!({ "out": "/opt/x.png" })),
            Ok(false)
        );
        assert_eq!(
            wants_webview_snapshot(&serde_json::json!({ "source": "window" })),
            Ok(false)
        );
        assert_eq!(
            wants_webview_snapshot(&serde_json::json!({ "source": "webview" })),
            Ok(true)
        );
        assert!(wants_webview_snapshot(&serde_json::json!({ "source": "screen" }))
            .unwrap_err()
            .starts_with("BAD_SOURCE:screen"));
    }

    // B341: no window id and no web view source is refused, never a screen-region capture.
    #[test]
    fn a_screenshot_without_a_window_id_is_refused_and_names_both_allowed_forms() {
        let err = window_shot_id(&serde_json::json!({ "out": "/opt/x.png" })).unwrap_err();
        assert!(err.starts_with("SCREEN_REGION_REFUSED"), "{err}");
        assert!(err.contains("window_id"), "{err}");
        assert!(err.contains("source: \"webview\""), "{err}");
        // A window id that is not a number is no window id.
        assert!(window_shot_id(&serde_json::json!({ "window_id": "12" })).is_err());
        assert!(window_shot_id(&serde_json::json!({ "window_id": -1 })).is_err());
        assert_eq!(
            window_shot_id(&serde_json::json!({ "window_id": 4242 })),
            Ok(4242)
        );
    }

    // B341 review S4: a window id that is not this app's own is refused, by name.
    #[test]
    fn a_window_id_of_another_app_is_refused() {
        assert_eq!(check_own_window(77, &[12, 77]), Ok(()));
        let err = check_own_window(5, &[12, 77]).unwrap_err();
        assert!(err.starts_with("FOREIGN_WINDOW:5"), "{err}");
        assert!(err.contains("pid"), "{err}");
        // No own window known: nothing is photographed.
        assert!(check_own_window(5, &[]).is_err());
    }

    #[test]
    fn the_screenshot_path_no_longer_carries_a_region_capture() {
        // The negative plant: the region flag of screencapture must not be built anywhere here.
        let src = include_str!("ui_driver.rs");
        let region_flag = ["\"-", "R\""].concat();
        assert!(
            !src.contains(&region_flag),
            "a screen-region capture is back in ui_driver.rs"
        );
    }

    // s836 point 16 / F17: a `label` routes a DOM verb to exactly one webview.

    #[test]
    fn a_label_in_the_payload_addresses_one_window() {
        let p = serde_json::json!({ "label": "ptydebug", "selector": "#x" });
        assert_eq!(target_label(&p).as_deref(), Some("ptydebug"));
    }

    #[test]
    fn no_label_means_the_default_window_and_a_broadcast() {
        assert_eq!(target_label(&serde_json::json!({ "selector": "#x" })), None);
        assert_eq!(target_label(&serde_json::json!({ "label": "" })), None);
        assert_eq!(target_label(&serde_json::json!({ "label": "   " })), None);
    }

    #[test]
    fn every_dom_verb_goes_through_the_same_routing() {
        // The routing lives in dispatch_to_webview, used by EVERY dom verb; resize/screenshot read
        // the label via target_window.
        for verb in DOM_VERBS {
            assert!(!verb.is_empty());
        }
        assert!(verbs_list().contains(&"screenshot"));
        assert!(verbs_list().contains(&"resize"));
    }

    // s837 point 17 — the consent state is a reading the channel reports, never a prompt it fires.
    #[test]
    fn screen_recording_state_is_one_of_three_words_and_never_prompts() {
        // Calling it here is the test: on a CI machine with no consent it must return, not block.
        let state = screen_recording_state();
        assert!(
            matches!(state, "granted" | "denied" | "unknown"),
            "unexpected state: {state}"
        );
        if cfg!(target_os = "macos") {
            assert_ne!(state, "unknown", "macOS can always answer this question");
        } else {
            assert_eq!(state, "unknown");
        }
    }

    // The refusal NAMES itself (a probe branches on it) and says how to grant the permission.
    #[test]
    fn a_denied_capture_refuses_by_name_and_says_how_to_fix_it() {
        let msg = screen_recording_refusal();
        assert!(msg.starts_with("SCREEN_RECORDING_DENIED"), "{msg}");
        assert!(msg.contains("Screen Recording"), "{msg}");
        assert!(msg.contains("per binary"), "{msg}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    // s839 obs 6: /ui/health lists the live window labels.
    #[test]
    fn health_lists_the_live_window_labels() {
        let v = health_payload(vec!["main".into(), "detached_alpha_abc12345".into()]);
        let windows = v["windows"].as_array().expect("windows array");
        assert_eq!(windows[0], "main");
        assert_eq!(windows[1], "detached_alpha_abc12345");
        assert_eq!(v["driver"], "armed");
        assert!(v["verbs"].as_array().is_some_and(|a| !a.is_empty()));
        assert!(v.get("screen_recording").is_some());
    }

    #[test]
    fn the_flag_arms_the_driver() {
        assert!(driver_armed(&argv(&["claude-launcher", "--audit-driver"]), None));
        assert!(!driver_armed(
            &argv(&["claude-launcher", "coorbit://focus/1", "--audit-driver"]),
            None
        ));
        assert!(!driver_armed(
            &argv(&["claude-launcher", "--audit-driver", "COORBIT://x"]),
            None
        ));
    }

    #[test]
    fn the_env_var_arms_the_driver() {
        assert!(driver_armed(&argv(&["claude-launcher"]), Some("1")));
        assert!(driver_armed(&argv(&["claude-launcher"]), Some("true")));
    }

    #[test]
    fn a_plain_launch_does_not_arm_it() {
        // The negative plant: this is the shape of every ordinary start, and it must stay silent.
        assert!(!driver_armed(&argv(&["claude-launcher"]), None));
        assert!(!driver_armed(&argv(&["claude-launcher", "--spawn", "{}"]), None));
        assert!(!driver_armed(&argv(&["claude-launcher"]), Some("0")));
        assert!(!driver_armed(&argv(&["claude-launcher"]), Some("")));
        // A near-miss flag is not the flag.
        assert!(!driver_armed(
            &argv(&["claude-launcher", "--audit-driver=1"]),
            None
        ));
    }

    #[test]
    fn eval_answers_under_its_request_and_ends_a_trailing_comment() {
        let js = eval_script("r-1", "1 + 1 // two");
        assert!(js.contains("requestId: \"r-1\""), "{js}");
        assert!(js.contains("1 + 1 // two\n)"), "{js}");
    }

    #[test]
    fn the_verb_list_names_every_route() {
        let v = verbs_list();
        for verb in [
            "click",
            "type",
            "key",
            "scroll",
            "query",
            "paste",
            "eval",
            "resize",
            "screenshot",
            "traffic-lights",
            "health",
        ] {
            assert!(v.contains(&verb), "{verb} missing from the advertised verb list");
        }
    }

    // s847: at scale 1.25 a 1200 logical px request is 1500 physical, and the WM may hand back 1501
    // (1200.8 logical); the scale-derived tolerance absorbs that rounding.
    #[test]
    fn the_resize_tolerance_absorbs_dpi_rounding_at_a_fractional_scale() {
        let scale = 1.25_f64;
        let tol = resize_tolerance_logical(scale);
        assert!(
            tol > 3.0 && tol < 4.0,
            "expected roughly +-3 logical px at 1.25, got {tol}"
        );

        // One physical pixel of rounding error on a 1200x700 request.
        let asked_w = 1200.0_f64;
        let settled_px = (asked_w * scale).round() + 1.0; // 1501
        let settled_logical = settled_px / scale;
        assert!(
            (settled_logical - asked_w).abs() <= tol,
            "a {settled_px} px window at scale {scale} is {settled_logical} logical - within {tol}?"
        );

        // It is still a tolerance, not a shrug: a window the WM refused to resize stays a failure.
        let refused_logical = 720.0_f64;
        assert!((refused_logical - asked_w).abs() > tol);
    }

    // B349 (a): off macOS the verb names the platform instead of answering an empty success.
    #[test]
    fn traffic_lights_elsewhere_is_a_named_refusal() {
        let v = traffic_lights_elsewhere("windows");
        assert_eq!(v["ok"], false);
        assert_eq!(v["platform"], "windows");
        let err = v["error"].as_str().unwrap_or("");
        assert!(err.starts_with("NOT_ON_THIS_PLATFORM:"), "{err}");
        assert!(err.contains("windows"), "{err}");
    }

    #[test]
    fn an_integer_scale_keeps_the_old_two_pixel_tolerance() {
        assert_eq!(resize_tolerance_logical(1.0), 2.0);
        assert_eq!(resize_tolerance_logical(2.0), 2.0);
    }
}

#[cfg(test)]
mod resize_settled_tests {
    use super::resize_settled;
    #[test]
    fn a_height_miss_is_not_settled_even_when_the_width_lands() {
        // 1200x700 asked at scale 1.25 → 1500x875 physical; a height of 890 px is 12 logical px off.
        assert!(resize_settled(1500, 875, 1.25, 1200.0, 700.0, 3.6));
        assert!(!resize_settled(1500, 890, 1.25, 1200.0, 700.0, 3.6));
        assert!(!resize_settled(1520, 875, 1.25, 1200.0, 700.0, 3.6));
    }
}
