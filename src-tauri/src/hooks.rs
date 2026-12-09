//! The launcher's local HTTP server (split out of lib.rs, s541): one loopback port that carries the
//! control surface (`/orchestrator/*`), the read-only status API (`/api/*`) and the UI driver
//! channel (`/ui/*`). B264: the Claude Code permission hook (`/hook/permission-request`, the hook
//! script and its settings.json registration, the decision log) is gone; an old installed script
//! that still posts here gets a 404 and falls back to Claude Code's own prompt.

use std::sync::Arc;
use tauri::Manager;

/// s836 point 16 / F18: the port this process's hook server actually listens on, written once the
/// bind succeeds, so the token file and the refusal hints name the port actually served.
pub static ACTIVE_HOOK_PORT: std::sync::atomic::AtomicU16 =
    std::sync::atomic::AtomicU16::new(crate::HOOK_PORT);

/// The port the CURRENT process serves hooks on.
pub fn active_hook_port() -> u16 {
    ACTIVE_HOOK_PORT.load(std::sync::atomic::Ordering::Relaxed)
}

/// s836 point 16 / F18: the ports to try, in order - the requested one first, then the next
/// [`crate::HOOK_PORT_SCAN`] above it. Pure, so the scan order is assertable.
pub fn hook_port_candidates(start: u16) -> Vec<u16> {
    (0..crate::HOOK_PORT_SCAN)
        .filter_map(|i| start.checked_add(i))
        .collect()
}

pub fn start_hook_server(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        // s836 point 16 / F18: a fixed port made a SECOND launcher lose its hook server and the
        // `/orchestrator/*` + `/ui/*` channels while looking alive. `LC_HOOK_PORT` names a port; if
        // taken, the next free one in a small range is used and the log says which.
        let requested = crate::hook_port_from_env(std::env::var("LC_HOOK_PORT").ok().as_deref());
        let mut bound: Option<(tiny_http::Server, u16)> = None;
        let mut last_err = String::new();
        for port in hook_port_candidates(requested) {
            let addr = format!("127.0.0.1:{port}");
            match tiny_http::Server::http(&addr) {
                Ok(s) => {
                    bound = Some((s, port));
                    break;
                }
                Err(e) => last_err = format!("{addr}: {e}"),
            }
        }
        let Some((server, port)) = bound else {
            // Every candidate taken: no control surface this launch; the log says how many ports
            // were tried.
            log::error!(
                "hook server bind failed on all {} ports from {requested} (last: {last_err})",
                crate::HOOK_PORT_SCAN
            );
            return;
        };
        ACTIVE_HOOK_PORT.store(port, std::sync::atomic::Ordering::Relaxed);
        let addr = format!("127.0.0.1:{port}");
        log::info!("hook server on port {port} (http://{addr})");
        // s839 gate item 13: mint this launch's control token BEFORE the first request, handed out
        // through an owner-only file. Fail-closed: if the file write fails, the token still exists in
        // memory, so every mutating verb refuses.
        let token = crate::control_token::generate_token();
        crate::control_token::set_token(token.clone());
        let config_dir = app.path().app_config_dir().map_err(|e| e.to_string());
        match config_dir.clone().and_then(|dir| {
            crate::control_token::write_token_file(&dir, port, &token).map_err(|e| e.to_string())
        }) {
            Ok(path) => log::info!("control token for /orchestrator/* + /ui/* written to {path:?}"),
            Err(e) => log::error!(
                "control token file could not be written ({e}) - every mutating control verb will \
                 refuse this launch; /orchestrator/health and /api/* are unaffected"
            ),
        }
        // B418 (6): the real port next to the token (clients no longer have to assume the default),
        // and both files are removed again on a clean exit (lib.rs, RunEvent::Exit).
        if let Ok(dir) = &config_dir {
            crate::control_token::remember_written(dir, port);
            if let Err(e) = crate::control_token::write_port_file(dir, port) {
                log::warn!("control port file could not be written ({e})");
            }
        }
        serve_bounded(&server, MAX_IN_FLIGHT, move |request| {
            handle_hook_request(request, app.clone())
        });
    });
}

/// B418 (5): the accept loop. At most `max` requests are handled at once, each on its own thread;
/// one over the bound is answered 503 without its body being read.
///
/// The 503 is never sent from this loop: tiny_http drains a request's declared body when the
/// request drops, so a refused request that declares a body and never sends it would stop the loop
/// (review finding). Refusals go to short threads (at most [`MAX_REFUSING`] at once); past that,
/// to one helper thread through a channel. Either may wait on a stalled client; this loop never does.
pub(crate) fn serve_bounded(
    server: &tiny_http::Server,
    max: usize,
    handle: impl Fn(tiny_http::Request) + Send + Sync + 'static,
) {
    let handle = Arc::new(handle);
    let gate = InFlight::new(max);
    let refusing = InFlight::new(MAX_REFUSING);
    let (overflow, overflow_rx) = std::sync::mpsc::channel::<tiny_http::Request>();
    std::thread::spawn(move || {
        for request in overflow_rx {
            refuse(request, 503, busy_json(max));
        }
    });
    for request in server.incoming_requests() {
        let Some(slot) = gate.try_acquire() else {
            log::warn!(
                "refused {} with 503: {max} requests already in flight",
                request.url()
            );
            match refusing.try_acquire() {
                Some(refusal) => {
                    std::thread::spawn(move || {
                        let _refusal = refusal;
                        refuse(request, 503, busy_json(max));
                    });
                }
                None => {
                    let _ = overflow.send(request);
                }
            }
            continue;
        };
        let handle = handle.clone();
        std::thread::spawn(move || {
            let _slot = slot;
            // B421: no client of ours sends a chunked body (fetch with a string, curl -d,
            // PowerShell and Python all send Content-Length), so one is refused unread; tiny_http
            // closes the connection after it (vendor/tiny_http, CloseAfter).
            if request
                .headers()
                .iter()
                .any(|h| h.field.equiv("Transfer-Encoding"))
            {
                refuse(request, 411, length_required_json());
                return;
            }
            handle(request);
        });
    }
}

fn length_required_json() -> String {
    serde_json::json!({
        "error": "LENGTH_REQUIRED",
        "hint": "send the body with a Content-Length header, not chunked",
    })
    .to_string()
}

fn busy_json(max: usize) -> String {
    serde_json::json!({
        "error": "BUSY",
        "hint": format!("{max} requests are already being handled; retry shortly"),
    })
    .to_string()
}

/// B418 (5): the largest request body any route reads. Our bodies are a spawn spec, a prompt or a
/// UI-driver verb; a larger one is answered 413 and not read further.
pub(crate) const MAX_BODY_BYTES: u64 = 1024 * 1024;

/// B418 (5): requests handled at once. Some verbs wait (a `/ui/*` answer up to its timeout, a
/// `write` until claude accepts input), so the bound leaves room for a busy launcher's own tools.
pub(crate) const MAX_IN_FLIGHT: usize = 32;

/// B418 (5): 503 refusals being sent at once on their own short threads; more queue on one helper.
pub(crate) const MAX_REFUSING: usize = 32;

/// A counting semaphore without blocking: a slot is taken or the caller is told no.
pub(crate) struct InFlight {
    count: Arc<std::sync::atomic::AtomicUsize>,
    max: usize,
}

/// One taken slot; dropping it frees the slot (also when the handler panics).
pub(crate) struct InFlightSlot(Arc<std::sync::atomic::AtomicUsize>);

impl InFlight {
    pub(crate) fn new(max: usize) -> Self {
        Self {
            count: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            max,
        }
    }

    pub(crate) fn try_acquire(&self) -> Option<InFlightSlot> {
        use std::sync::atomic::Ordering;
        // a compare-exchange loop: fetch_update is deprecated from Rust 1.100 and its successor
        // try_update is not on older toolchains (the Mac's), so neither is used
        let mut n = self.count.load(Ordering::Acquire);
        loop {
            if n >= self.max {
                return None;
            }
            match self
                .count
                .compare_exchange_weak(n, n + 1, Ordering::AcqRel, Ordering::Acquire)
            {
                Ok(_) => return Some(InFlightSlot(self.count.clone())),
                Err(now) => n = now,
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn in_flight(&self) -> usize {
        self.count.load(std::sync::atomic::Ordering::Acquire)
    }
}

impl Drop for InFlightSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum BodyError {
    /// Over [`MAX_BODY_BYTES`] (declared or read): 413.
    TooLarge,
    /// The socket failed or the bytes are not UTF-8: 400.
    Read,
}

/// B418 (5): read at most `limit` bytes of a body. A declared length over the limit is refused
/// before the reader is touched; an undeclared (chunked) one is cut at `limit + 1`. Pure over any
/// reader, so the cut is assertable.
pub(crate) fn read_body_limited(
    declared_len: Option<usize>,
    reader: &mut dyn std::io::Read,
    limit: u64,
) -> Result<String, BodyError> {
    use std::io::Read;
    if declared_len.is_some_and(|n| n as u64 > limit) {
        return Err(BodyError::TooLarge);
    }
    let mut bytes = Vec::new();
    reader
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| BodyError::Read)?;
    if bytes.len() as u64 > limit {
        return Err(BodyError::TooLarge);
    }
    String::from_utf8(bytes).map_err(|_| BodyError::Read)
}

/// The body of a live request through [`read_body_limited`] with [`MAX_BODY_BYTES`]. Callers run
/// their auth / Host / Origin gates first.
pub(crate) fn read_request_body(request: &mut tiny_http::Request) -> Result<String, BodyError> {
    let declared = request.body_length();
    read_body_limited(declared, request.as_reader(), MAX_BODY_BYTES)
}

pub(crate) fn body_error_status(e: &BodyError) -> u16 {
    match e {
        BodyError::TooLarge => 413,
        BodyError::Read => 400,
    }
}

pub(crate) fn body_error_json(e: &BodyError) -> String {
    match e {
        BodyError::TooLarge => serde_json::json!({
            "error": "BODY_TOO_LARGE",
            "limit": MAX_BODY_BYTES,
        })
        .to_string(),
        BodyError::Read => serde_json::json!({ "error": "read" }).to_string(),
    }
}

/// The headers of one request as plain pairs, so the gates in `control_token` stay pure and
/// testable without a live `tiny_http` request.
pub(crate) fn header_pairs(request: &tiny_http::Request) -> Vec<(String, String)> {
    request
        .headers()
        .iter()
        .map(|h| {
            (
                h.field.as_str().as_str().to_string(),
                h.value.as_str().to_string(),
            )
        })
        .collect()
}

/// B273 (audit 6): the `Host` header must name this server exactly - `127.0.0.1:<port>` or
/// `localhost:<port>` (any letter case). DNS rebinding points an attacker's domain at 127.0.0.1, so
/// the browser sends that domain as `Host` and no `Origin` on a same-origin GET; this refusal is
/// what keeps `/api/*` (pane states, projects) out of such a page. Our own clients
/// (curl, node fetch, PowerShell) always send the host they dialled. A missing `Host` is refused.
pub(crate) fn host_allowed(headers: &[(String, String)], port: u16) -> bool {
    let Some(host) = crate::control_token::header_value(headers, "Host") else {
        return false;
    };
    let host = host.trim();
    let suffix = format!(":{port}");
    let Some(name) = host
        .len()
        .checked_sub(suffix.len())
        .filter(|&cut| host.is_char_boundary(cut) && host[cut..] == suffix)
        .map(|cut| &host[..cut])
    else {
        return false;
    };
    name == "127.0.0.1" || name.eq_ignore_ascii_case("localhost")
}

/// Refuse and answer JSON. Used by both control surfaces so a refusal reads the same everywhere.
pub(crate) fn refuse(request: tiny_http::Request, code: u16, body: String) {
    let header =
        tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).expect("static header");
    let _ = request.respond(
        tiny_http::Response::from_string(body)
            .with_status_code(code)
            .with_header(header),
    );
}

/// T1371: orchestrator control surface on the EXISTING localhost server (one port; the bind doubles
/// as the "launcher already running" probe). Spawn opens a DETACHED window, not the grid (s668: the
/// user docks it himself). Relay-hop successors arrive via spawn_session.py's `launcher` transport.
fn handle_orchestrator_request(mut request: tiny_http::Request, app: tauri::AppHandle) {
    let url = request.url().to_string();
    // s839 gate item 13: `spawn`, `write` and `sessions` need the per-launch token. Only
    // `/orchestrator/health` answers without it, and only with the launcher's PRESENCE.
    let headers = header_pairs(&request);
    let authorized = crate::control_token::authorized(&headers);
    if !authorized && url != crate::control_token::OPEN_ROUTE {
        refuse(
            request,
            403,
            crate::control_token::refusal_json(active_hook_port()),
        );
        return;
    }
    let respond_json = |request: tiny_http::Request, code: u16, body: String| {
        let header = tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..])
            .expect("static header");
        let _ = request.respond(
            tiny_http::Response::from_string(body)
                .with_status_code(code)
                .with_header(header),
        );
    };
    match url.as_str() {
        "/orchestrator/health" => {
            let mut body = serde_json::json!({ "app": "claude-launcher", "ok": true });
            if authorized {
                let n = app.state::<crate::SessionRegistry>().sessions.lock().len();
                body["sessions"] = serde_json::json!(n);
            }
            respond_json(request, 200, body.to_string());
        }
        "/orchestrator/sessions" => {
            let registry = app.state::<crate::SessionRegistry>();
            let list = crate::sessions::active_sessions(&registry);
            respond_json(
                request,
                200,
                serde_json::to_string(&list).unwrap_or_else(|_| "[]".into()),
            );
        }
        "/orchestrator/spawn" => {
            #[derive(serde::Deserialize)]
            struct SpawnBody {
                agent_id: String,
                label: Option<String>,
                overrides: Option<crate::SessionOverrides>,
            }
            let body = match read_request_body(&mut request) {
                Ok(body) => body,
                Err(e) => {
                    respond_json(request, body_error_status(&e), body_error_json(&e));
                    return;
                }
            };
            let parsed: SpawnBody = match serde_json::from_str(&body) {
                Ok(v) => v,
                Err(e) => {
                    respond_json(
                        request,
                        400,
                        serde_json::json!({ "error": format!("bad json: {e}") }).to_string(),
                    );
                    return;
                }
            };
            // B264: every spawn is PTY; a `transport` in the body is ignored (the `-p` path is gone).
            // B419 (4): a token is no proof the caller is the user (any local process can read the
            // file), so skipping every permission prompt needs the user's own setting as well. The
            // one gate both outside doors pass (`spawn_policy::admit_outside_spawn`).
            let overrides = match crate::spawn_policy::admit_outside_spawn(&app, parsed.overrides) {
                Ok(o) => o,
                Err(e) => {
                    log::warn!("orchestrator spawn refused for {}: {e}", parsed.agent_id);
                    let (code, body) = spawn_error_reply(&e);
                    respond_json(request, code, body);
                    return;
                }
            };
            // The command fns stay directly callable; State comes from the AppHandle.
            let result = tauri::async_runtime::block_on(async {
                let registry = app.state::<crate::SessionRegistry>();
                crate::sessions::spawn_session(
                    app.clone(),
                    registry,
                    parsed.agent_id.clone(),
                    Some(overrides),
                )
                .await
            });
            match result {
                Ok(info) => {
                    // s668: detached window, not the grid (async since s691, the main-thread deadlock).
                    let label = parsed.label.unwrap_or_else(|| parsed.agent_id.clone());
                    if let Err(e) = tauri::async_runtime::block_on(crate::sessions::detach_tab_to_window(
                        app.clone(),
                        info.session_id.clone(),
                        label,
                    )) {
                        log::warn!("orchestrator spawn: detached window failed: {e}");
                    }
                    respond_json(
                        request,
                        200,
                        serde_json::to_string(&info).unwrap_or_else(|_| "{}".into()),
                    );
                }
                Err(e) => {
                    // B419 review 1: an outside resume refused inside the spawn is a 403 as well.
                    let (code, body) = spawn_error_reply(&e);
                    respond_json(request, code, body)
                }
            }
        }
        "/orchestrator/write" => {
            // T1371 step 5: prompt injection for relay-hop successors through write_session's
            // hardened submit path (no third write path). The caller waits until claude accepts input.
            #[derive(serde::Deserialize)]
            struct WriteBody {
                session_id: String,
                text: String,
            }
            let body = match read_request_body(&mut request) {
                Ok(body) => body,
                Err(e) => {
                    respond_json(request, body_error_status(&e), body_error_json(&e));
                    return;
                }
            };
            let parsed: WriteBody = match serde_json::from_str(&body) {
                Ok(v) => v,
                Err(e) => {
                    respond_json(
                        request,
                        400,
                        serde_json::json!({ "error": format!("bad json: {e}") }).to_string(),
                    );
                    return;
                }
            };
            // B419 review 1: typing into a session that skips permission prompts is the same power as
            // starting one, so it needs the same setting.
            let session_bypass = app
                .state::<crate::SessionRegistry>()
                .sessions
                .lock()
                .get(&parsed.session_id)
                .map(|h| h.lock().bypass);
            // SEC F: and a session that shows a question or a permission prompt, by its screen state.
            if let Some((code, body)) = outside_write_refusal_reply(
                &parsed.text,
                session_bypass,
                crate::status_api::session_asks(&parsed.session_id),
                crate::spawn_policy::external_bypass_allowed(&app),
            ) {
                log::warn!("orchestrator write into {} refused: {body}", parsed.session_id);
                respond_json(request, code, body);
                return;
            }
            let echo = (parsed.session_id.clone(), parsed.text.clone());
            let result = tauri::async_runtime::block_on(async {
                let registry = app.state::<crate::SessionRegistry>();
                // `None` = an operator submit (T1488). Text sent from outside is instruction-shaped,
                // so it keeps the boot guard.
                crate::sessions::write_session(app.clone(), registry, parsed.session_id, parsed.text, None)
                    .await
            });
            match result {
                Ok(()) => {
                    // T1419 #33 (s701): show the injected message - only pane-typed prompts are
                    // echoed by the frontend, so the agent seemed to answer a question shown nowhere.
                    use tauri::Emitter;
                    let _ = app.emit(
                        "claude:external-user-msg",
                        serde_json::json!({ "session_id": echo.0, "text": echo.1 }),
                    );
                    respond_json(request, 200, r#"{"ok":true}"#.into())
                }
                Err(e) => respond_json(request, 500, serde_json::json!({ "error": e }).to_string()),
            }
        }
        _ => {
            let _ = request.respond(tiny_http::Response::from_string("not found").with_status_code(404));
        }
    }
}

/// B419: a spawn error as the HTTP answer - one of `spawn_policy`'s refusals is a 403 with its
/// reason and the setting's name, anything else the 500 it always was.
pub(crate) fn spawn_error_reply(error: &str) -> (u16, String) {
    crate::spawn_policy::refusal_reply(error)
        .unwrap_or_else(|| (500, serde_json::json!({ "error": error }).to_string()))
}

/// B419: whether `/orchestrator/write` refuses, and its answer. The text first (round 2: a `!` shell
/// line or a control character, 400, whatever the session), then SEC F the screen (409 while the
/// setting is off and the session's pane shows a question or a permission prompt: `asking`, from
/// [`crate::status_api::session_asks`]), then the session's mode (403 while the setting is off and
/// it skips, or may skip, permission prompts). `session_bypass` is `None` for a session that is not
/// in the registry (the write then fails on its own, as before).
pub(crate) fn outside_write_refusal_reply(
    text: &str,
    session_bypass: Option<Option<bool>>,
    asking: bool,
    allowed: bool,
) -> Option<(u16, String)> {
    if let Some(reason) = crate::spawn_policy::outside_write_text_refusal(text) {
        return Some((400, crate::spawn_policy::text_refusal_json(&reason)));
    }
    if let Some(reason) = crate::spawn_policy::outside_write_asking_refusal(asking, allowed) {
        return Some((409, crate::spawn_policy::asking_refusal_json(&reason)));
    }
    let reason = crate::spawn_policy::outside_write_refusal(session_bypass?, allowed)?;
    Some((403, crate::spawn_policy::refusal_json(&reason)))
}

pub(crate) fn handle_hook_request(request: tiny_http::Request, app: tauri::AppHandle) {
    // s839 gate item 13, first gate: nothing we ship sends `Origin` or `Referer`; a browser always
    // does, and a cross-origin POST to 127.0.0.1 is damage even unread. Refused before parsing, on
    // every route.
    let headers = header_pairs(&request);
    // B273 (audit 6): DNS rebinding - a foreign `Host` is refused before anything else, on every route.
    if !host_allowed(&headers, active_hook_port()) {
        log::warn!(
            "refused a request whose Host header is not this server on {}",
            request.url()
        );
        refuse(
            request,
            403,
            serde_json::json!({
                "error": "HOST_REFUSED",
                "hint": "call this server as 127.0.0.1:<port> or localhost:<port>",
            })
            .to_string(),
        );
        return;
    }
    if crate::control_token::is_browser_origin(&headers) {
        log::warn!(
            "refused a request carrying a browser Origin/Referer on {} - the local control surface \
             is not reachable from a web page",
            request.url()
        );
        refuse(
            request,
            403,
            serde_json::json!({
                "error": "CROSS_ORIGIN_REFUSED",
                "hint": "this server answers local tooling, not web pages",
            })
            .to_string(),
        );
        return;
    }
    if request.url().starts_with("/orchestrator/") {
        handle_orchestrator_request(request, app);
        return;
    }
    // B138: the read-only status API needs no token, only the Origin refusal above. B419 (3): with
    // the token it also names the sessions (ids, titles); without it, it does not.
    if request.url().starts_with("/api/") {
        crate::status_api::handle(request, &headers);
        return;
    }
    // T1751 (s832): the UI driver channel rides the same server; it refuses itself without
    // `--audit-driver`.
    if request.url().starts_with("/ui/") {
        let driver = app
            .state::<Arc<crate::ui_driver::UiDriverRegistry>>()
            .inner()
            .clone();
        crate::ui_driver::handle_ui_request(request, app, driver);
        return;
    }
    // Every other route, `/hook/permission-request` included (B264), is not served.
    let _ = request.respond(tiny_http::Response::from_string("not found").with_status_code(404));
}

#[cfg(test)]
mod hook_port_tests {
    use super::*;

    // s836 point 16 / F18: a second launcher must not silently lose its hook server.

    #[test]
    fn lc_hook_port_overrides_the_constant() {
        assert_eq!(crate::hook_port_from_env(Some("1500")), 1500);
    }

    #[test]
    fn an_unusable_value_falls_back_instead_of_refusing_to_start() {
        assert_eq!(crate::hook_port_from_env(Some("not-a-port")), crate::HOOK_PORT);
        assert_eq!(crate::hook_port_from_env(Some("0")), crate::HOOK_PORT);
        assert_eq!(crate::hook_port_from_env(Some("  ")), crate::HOOK_PORT);
        assert_eq!(crate::hook_port_from_env(None), crate::HOOK_PORT);
    }

    #[test]
    fn the_scan_starts_at_the_requested_port_and_walks_up() {
        let c = hook_port_candidates(1436);
        assert_eq!(c.first(), Some(&1436));
        assert_eq!(c.len(), crate::HOOK_PORT_SCAN as usize);
        assert_eq!(c.last(), Some(&(1436 + crate::HOOK_PORT_SCAN - 1)));
    }

    #[test]
    fn two_instances_get_two_different_ports() {
        // The bind decides; this asserts its mechanism: the second instance's first FREE candidate
        // is not the first instance's port.
        let first = hook_port_candidates(1436)[0];
        let second = hook_port_candidates(1436)
            .into_iter()
            .find(|p| *p != first)
            .unwrap();
        assert_ne!(first, second);
    }

    fn hd(host: &str) -> Vec<(String, String)> {
        vec![
            ("Host".to_string(), host.to_string()),
            ("Accept".to_string(), "*/*".to_string()),
        ]
    }

    #[test]
    fn only_this_servers_own_host_is_served() {
        assert!(host_allowed(&hd("127.0.0.1:1436"), 1436));
        assert!(host_allowed(&hd("localhost:1436"), 1436));
        assert!(host_allowed(&hd("LocalHost:1436"), 1436));
        assert!(host_allowed(&[("host".into(), " 127.0.0.1:1440 ".into())], 1440));
        // DNS rebinding: an attacker's name resolving to 127.0.0.1
        assert!(!host_allowed(&hd("evil.example:1436"), 1436));
        assert!(!host_allowed(&hd("localhost.evil.example:1436"), 1436));
        assert!(!host_allowed(&hd("evil127.0.0.1:1436"), 1436));
        // the wrong port, no port, nothing at all
        assert!(!host_allowed(&hd("127.0.0.1:1437"), 1436));
        assert!(!host_allowed(&hd("127.0.0.1"), 1436));
        assert!(!host_allowed(&hd(""), 1436));
        assert!(!host_allowed(&[], 1436));
    }
}

#[cfg(test)]
mod request_limit_tests {
    use super::*;
    use std::io::Cursor;

    /// A reader that must never be touched: a declared oversize body is refused unread.
    struct Untouchable;
    impl std::io::Read for Untouchable {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            panic!("an oversize body was read");
        }
    }

    #[test]
    fn b418_a_body_up_to_the_limit_is_read_whole() {
        let body = "x".repeat(16);
        assert_eq!(
            read_body_limited(Some(16), &mut Cursor::new(body.clone()), 16),
            Ok(body)
        );
        assert_eq!(
            read_body_limited(None, &mut Cursor::new("{}"), 16),
            Ok("{}".to_string())
        );
        assert_eq!(
            read_body_limited(Some(0), &mut Cursor::new(""), 16),
            Ok(String::new())
        );
    }

    #[test]
    fn b418_one_byte_over_the_limit_is_too_large() {
        // Chunked (no Content-Length): the reader is cut at limit + 1, never drained.
        let mut reader = Cursor::new("x".repeat(64));
        assert_eq!(read_body_limited(None, &mut reader, 16), Err(BodyError::TooLarge));
        assert_eq!(reader.position(), 17, "read no further than limit + 1");
    }

    #[test]
    fn b418_a_declared_oversize_body_is_refused_unread() {
        assert_eq!(
            read_body_limited(
                Some(MAX_BODY_BYTES as usize + 1),
                &mut Untouchable,
                MAX_BODY_BYTES
            ),
            Err(BodyError::TooLarge)
        );
    }

    #[test]
    fn b418_a_non_utf8_body_is_a_read_error() {
        assert_eq!(
            read_body_limited(None, &mut Cursor::new(vec![0xff, 0xfe]), 16),
            Err(BodyError::Read)
        );
    }

    #[test]
    fn b418_the_body_refusals_answer_413_and_400() {
        assert_eq!(body_error_status(&BodyError::TooLarge), 413);
        assert_eq!(body_error_status(&BodyError::Read), 400);
        assert!(body_error_json(&BodyError::TooLarge).contains("BODY_TOO_LARGE"));
    }

    #[test]
    fn b418_in_flight_requests_are_bounded_and_a_finished_one_frees_its_slot() {
        let gate = InFlight::new(2);
        let a = gate.try_acquire().expect("first slot");
        let b = gate.try_acquire().expect("second slot");
        assert!(gate.try_acquire().is_none(), "a third request is over the limit");
        drop(a);
        let c = gate.try_acquire().expect("the freed slot");
        assert!(gate.try_acquire().is_none());
        drop(b);
        drop(c);
        assert_eq!(gate.in_flight(), 0);
    }

    /// Send one raw request on a fresh connection; the connection is returned unread.
    fn send_raw(port: u16, raw: &str) -> std::net::TcpStream {
        use std::io::Write;
        let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).expect("connect");
        s.write_all(raw.as_bytes()).expect("send");
        s
    }

    #[test]
    fn b418_a_busy_refusal_never_blocks_the_accept_loop() {
        // Review finding: the 503 was sent on the accept thread, and tiny_http's Request drop then
        // drained the declared body there - one request declaring a body it never sends stopped
        // the loop. Here: A holds the only slot, B is over the bound and declares 1 MB it never
        // sends, C must still be answered 503 promptly.
        use std::io::Read;
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").expect("bind"));
        let port = server.server_addr().to_ip().expect("ip").port();
        let hold = Arc::new(AtomicBool::new(true));
        let entered = Arc::new(AtomicUsize::new(0));
        let (h, e) = (hold.clone(), entered.clone());
        let loop_server = server.clone();
        std::thread::spawn(move || {
            serve_bounded(&loop_server, 1, move |request| {
                e.fetch_add(1, Ordering::SeqCst);
                while h.load(Ordering::SeqCst) {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                let _ = request.respond(tiny_http::Response::from_string("ok"));
            })
        });
        let _a = send_raw(port, "GET /a HTTP/1.1\r\nHost: x\r\n\r\n");
        let t0 = std::time::Instant::now();
        while entered.load(Ordering::SeqCst) == 0 {
            assert!(t0.elapsed().as_secs() < 5, "A never reached the handler");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let _b = send_raw(
            port,
            "POST /b HTTP/1.1\r\nHost: x\r\nContent-Length: 1000000\r\n\r\n",
        );
        std::thread::sleep(std::time::Duration::from_millis(200));
        let mut c = send_raw(port, "GET /c HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
        c.set_read_timeout(Some(std::time::Duration::from_secs(3)))
            .unwrap();
        let mut answer = String::new();
        let _ = c.read_to_string(&mut answer);
        hold.store(false, Ordering::SeqCst);
        server.unblock();
        assert!(
            answer.starts_with("HTTP/1.1 503"),
            "C was not answered while B stalled: {answer:?}"
        );
    }

    /// B421: a server on a free port whose handler answers like the real refusal paths: `/401` and
    /// `/403` refuse before the body is touched, `/413` and `/ok` read it through
    /// [`read_request_body`] (an oversize one is refused 413), `/ok` echoes its length. `max` is
    /// the in-flight bound (0: every request is the 503 refusal).
    fn refusing_server(max: usize) -> (Arc<tiny_http::Server>, u16) {
        server_with(max, tiny_http::IO_TIMEOUT, |_| false)
    }

    /// [`refusing_server`] with the sockets' read / write timeout and a hook that runs first and
    /// may take the request (returns true to have it answered `{"held":true}`).
    fn server_with(
        max: usize,
        io_timeout: std::time::Duration,
        first: impl Fn(&tiny_http::Request) -> bool + Send + Sync + 'static,
    ) -> (Arc<tiny_http::Server>, u16) {
        let server =
            Arc::new(tiny_http::Server::http_with_io_timeout("127.0.0.1:0", io_timeout).expect("bind"));
        let port = server.server_addr().to_ip().expect("ip").port();
        let loop_server = server.clone();
        std::thread::spawn(move || {
            serve_bounded(&loop_server, max, move |mut request| {
                if first(&request) {
                    refuse(request, 200, "{\"held\":true}".into());
                    return;
                }
                let url = request.url().to_string();
                match url.as_str() {
                    "/401" => refuse(request, 401, "{}".into()),
                    "/403" => refuse(request, 403, "{}".into()),
                    _ => match read_request_body(&mut request) {
                        Err(e) => refuse(request, body_error_status(&e), body_error_json(&e)),
                        Ok(body) => refuse(request, 200, format!("{{\"len\":{}}}", body.len())),
                    },
                }
            })
        });
        (server, port)
    }

    /// Everything the server sends on `s` until it closes the connection (or 5 s pass).
    fn read_until_closed(s: &mut std::net::TcpStream) -> String {
        use std::io::Read;
        // macOS refuses the option (EINVAL) on a socket the server has already closed - the very
        // answer this waits for; the read below then returns at once.
        let _ = s.set_read_timeout(Some(std::time::Duration::from_secs(5)));
        let mut bytes = Vec::new();
        let _ = s.read_to_end(&mut bytes);
        String::from_utf8_lossy(&bytes).into_owned()
    }

    #[test]
    fn b421_a_huge_declared_body_is_refused_without_draining_it() {
        // tiny_http drained an unread body on drop into ONE allocation of the declared size: a
        // client declaring 100 GB and sending nothing aborted the process on any refusal. Each
        // refusal path must answer and then close the connection (the body is never awaited).
        let (server, port) = refusing_server(4);
        for declared in ["100000000000", "18446744073709551615"] {
            for (path, status) in [("/401", "401"), ("/403", "403"), ("/413", "413")] {
                let mut s = send_raw(
                    port,
                    &format!("POST {path} HTTP/1.1\r\nHost: x\r\nContent-Length: {declared}\r\n\r\n"),
                );
                let t0 = std::time::Instant::now();
                let answer = read_until_closed(&mut s);
                assert!(
                    answer.starts_with(&format!("HTTP/1.1 {status}")),
                    "{path} with Content-Length {declared}: {answer:?}"
                );
                assert!(
                    t0.elapsed() < std::time::Duration::from_secs(4),
                    "{path}: the connection was held open for the declared body"
                );
            }
        }
        // the busy refusal (503 from the in-flight bound) the same way
        let (busy, busy_port) = refusing_server(0);
        let mut s = send_raw(
            busy_port,
            "POST /ok HTTP/1.1\r\nHost: x\r\nContent-Length: 100000000000\r\n\r\n",
        );
        assert!(read_until_closed(&mut s).starts_with("HTTP/1.1 503"));
        // and the process is still serving: a normal request is answered
        let mut ok = send_raw(
            port,
            "POST /ok HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
        );
        assert!(read_until_closed(&mut ok).contains("{\"len\":2}"));
        server.unblock();
        busy.unblock();
    }

    #[test]
    fn b421_a_body_read_whole_or_left_unread_keeps_the_connection() {
        let (server, port) = refusing_server(4);
        // 4 KiB (over tiny_http's 1 KiB pre-read, so through the reader that used to drain), read
        // whole: the same connection carries the next request.
        let body = "x".repeat(4096);
        let mut s = send_raw(
            port,
            &format!(
                "POST /ok HTTP/1.1\r\nHost: x\r\nContent-Length: 4096\r\n\r\n{body}\
                 GET /ok HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"
            ),
        );
        let answer = read_until_closed(&mut s);
        assert_eq!(answer.matches("HTTP/1.1 200").count(), 2, "{answer:?}");
        assert!(answer.contains("{\"len\":4096}") && answer.contains("{\"len\":0}"));
        // the same body refused unread: the connection's own thread skips it (a fixed buffer),
        // and the next request is parsed where it starts
        let mut s = send_raw(
            port,
            &format!(
                "POST /401 HTTP/1.1\r\nHost: x\r\nContent-Length: 4096\r\n\r\n{body}\
                 GET /ok HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"
            ),
        );
        let answer = read_until_closed(&mut s);
        assert!(answer.starts_with("HTTP/1.1 401"), "{answer:?}");
        assert!(
            answer.contains("HTTP/1.1 200") && answer.contains("{\"len\":0}"),
            "{answer:?}"
        );
        server.unblock();
    }

    #[test]
    fn b421_a_declared_body_never_sent_does_not_hold_the_handler() {
        // upstream drained it on the handler's thread, which then waited for good (holding its
        // in-flight slot); now the connection's own thread waits for it
        use std::io::Read;
        let (server, port) = refusing_server(1);
        let mut stalled = send_raw(
            port,
            "POST /401 HTTP/1.1\r\nHost: x\r\nContent-Length: 2000000\r\n\r\n",
        );
        stalled
            .set_read_timeout(Some(std::time::Duration::from_secs(5)))
            .unwrap();
        let mut head = [0u8; 12];
        stalled.read_exact(&mut head).expect("the refusal arrives");
        assert_eq!(&head, b"HTTP/1.1 401");
        // the only slot is free again: the next request is served, not refused 503
        let t0 = std::time::Instant::now();
        loop {
            let mut s = send_raw(port, "GET /ok HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
            let answer = read_until_closed(&mut s);
            if answer.contains("{\"len\":0}") {
                break;
            }
            assert!(
                t0.elapsed().as_secs() < 5,
                "the handler stayed blocked: {answer:?}"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        drop(stalled);
        server.unblock();
    }

    #[test]
    fn b421_an_endless_header_line_closes_the_connection() {
        use std::io::Write;
        let (server, port) = refusing_server(4);
        let mut s = send_raw(port, "GET /");
        s.set_write_timeout(Some(std::time::Duration::from_secs(5)))
            .unwrap();
        let chunk = vec![b'a'; 64 * 1024];
        // the server stops reading after its 16 KiB line cap; a write may then fail - fine
        for _ in 0..64 {
            if s.write_all(&chunk).is_err() {
                break;
            }
        }
        // closed by the server, not by the 5 s read timeout of `read_until_closed` (upstream
        // kept reading the line for as long as it came)
        let t0 = std::time::Instant::now();
        let _ = read_until_closed(&mut s);
        assert!(
            t0.elapsed() < std::time::Duration::from_secs(4),
            "the connection stayed open"
        );
        let mut ok = send_raw(port, "GET /ok HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
        assert!(read_until_closed(&mut ok).contains("{\"len\":0}"));
        server.unblock();
    }

    #[test]
    fn b421_too_many_header_lines_are_refused_and_close_the_connection() {
        let (server, port) = refusing_server(4);
        // 130 lines (the cap is 128), under 1 KiB in all so the server has read every byte when
        // it closes (closing on unread bytes resets the socket and could lose the answer)
        let headers = "a: b\r\n".repeat(130);
        let mut s = send_raw(port, &format!("GET /ok HTTP/1.1\r\nHost: x\r\n{headers}\r\n"));
        let t0 = std::time::Instant::now();
        let answer = read_until_closed(&mut s);
        assert!(answer.starts_with("HTTP/1.1 400"), "{answer:?}");
        assert!(t0.elapsed() < std::time::Duration::from_secs(4));
        // 100 headers are fine
        let headers = "a: b\r\n".repeat(100);
        let mut s = send_raw(
            port,
            &format!("GET /ok HTTP/1.1\r\nHost: x\r\n{headers}Connection: close\r\n\r\n"),
        );
        assert!(read_until_closed(&mut s).contains("{\"len\":0}"));
        server.unblock();
    }

    #[test]
    fn b421_one_connection_has_one_request_in_flight() {
        // upstream parsed and queued every pipelined request of a plain connection at once
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        let hold = Arc::new(AtomicBool::new(true));
        let entered = Arc::new(AtomicUsize::new(0));
        let (h, e) = (hold.clone(), entered.clone());
        let (server, port) = server_with(64, tiny_http::IO_TIMEOUT, move |request| {
            e.fetch_add(1, Ordering::SeqCst);
            if request.url() == "/hold" {
                while h.load(Ordering::SeqCst) {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                return true;
            }
            false
        });
        let mut raw = String::from("GET /hold HTTP/1.1\r\nHost: x\r\n\r\n");
        for _ in 0..49 {
            raw.push_str("GET /ok HTTP/1.1\r\nHost: x\r\n\r\n");
        }
        raw.push_str("GET /ok HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
        let mut s = send_raw(port, &raw);
        std::thread::sleep(std::time::Duration::from_millis(400));
        assert_eq!(
            entered.load(Ordering::SeqCst),
            1,
            "requests behind an unanswered one were parsed and handed out"
        );
        hold.store(false, Ordering::SeqCst);
        let answer = read_until_closed(&mut s);
        assert_eq!(answer.matches("HTTP/1.1 200").count(), 51, "{answer:?}");
        assert!(
            answer.find("\"held\"") < answer.find("\"len\""),
            "answered in order"
        );
        server.unblock();
    }

    #[test]
    fn b421_an_idle_connection_times_out_but_a_slow_handler_does_not() {
        let timeout = std::time::Duration::from_millis(300);
        let (server, port) = server_with(4, timeout, |request| {
            if request.url() == "/slow" {
                std::thread::sleep(std::time::Duration::from_millis(1000));
                return true;
            }
            false
        });
        // idle: closed by the server (Windows answers 408 first, Unix closes quietly)
        let mut idle = std::net::TcpStream::connect(("127.0.0.1", port)).expect("connect");
        let t0 = std::time::Instant::now();
        let answer = read_until_closed(&mut idle);
        assert!(
            t0.elapsed() < std::time::Duration::from_secs(3),
            "an idle connection stayed open"
        );
        assert!(
            answer.is_empty() || answer.starts_with("HTTP/1.1 408"),
            "{answer:?}"
        );
        // a handler that takes longer than the timeout still answers first
        let mut s = send_raw(port, "GET /slow HTTP/1.1\r\nHost: x\r\n\r\n");
        let answer = read_until_closed(&mut s);
        assert!(answer.starts_with("HTTP/1.1 200"), "{answer:?}");
        assert!(answer.contains("\"held\""), "{answer:?}");
        server.unblock();
    }

    #[test]
    fn b421_a_chunked_request_is_refused_411_and_closes_the_connection() {
        let (server, port) = refusing_server(4);
        let mut s = send_raw(
            port,
            "POST /ok HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n\
             5\r\nhello\r\n0\r\n\r\nGET /ok HTTP/1.1\r\nHost: x\r\n\r\n",
        );
        let t0 = std::time::Instant::now();
        let answer = read_until_closed(&mut s);
        assert!(answer.starts_with("HTTP/1.1 411"), "{answer:?}");
        assert!(answer.contains("LENGTH_REQUIRED"));
        assert_eq!(answer.matches("HTTP/1.1").count(), 1, "{answer:?}");
        assert!(t0.elapsed() < std::time::Duration::from_secs(4));
        server.unblock();
    }

    #[test]
    fn b421_connections_past_the_bound_get_503_and_a_closed_one_frees_its_place() {
        let (server, port) = refusing_server(4);
        use std::io::Read;
        let mut idle: Vec<_> = (0..tiny_http::MAX_CONNECTIONS)
            .map(|_| std::net::TcpStream::connect(("127.0.0.1", port)).expect("connect"))
            .collect();
        // One over the bound is answered 503 on accept, before it sends anything (a probe that
        // sent first could lose the answer to the reset of a socket closed with unread data).
        // A probe accepted before the idle ones were all counted gets nothing and stays idle.
        let t0 = std::time::Instant::now();
        loop {
            let mut probe = std::net::TcpStream::connect(("127.0.0.1", port)).expect("connect");
            probe
                .set_read_timeout(Some(std::time::Duration::from_millis(500)))
                .unwrap();
            let mut bytes = Vec::new();
            let _ = probe.read_to_end(&mut bytes);
            if bytes.starts_with(b"HTTP/1.1 503") {
                break;
            }
            assert!(t0.elapsed().as_secs() < 10, "never refused: {bytes:?}");
            idle.push(probe);
        }
        drop(idle);
        let t0 = std::time::Instant::now();
        loop {
            let mut s = send_raw(port, "GET /ok HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
            if read_until_closed(&mut s).contains("{\"len\":0}") {
                break;
            }
            assert!(
                t0.elapsed().as_secs() < 10,
                "closed connections never freed their places"
            );
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        server.unblock();
    }

    #[test]
    fn b418_the_server_bound_is_small_but_not_one() {
        assert!((8..=64).contains(&MAX_IN_FLIGHT));
        assert_eq!(MAX_BODY_BYTES, 1024 * 1024);
    }
}

#[cfg(test)]
mod b419_spawn_reply_tests {
    use super::{outside_write_refusal_reply, spawn_error_reply};

    // B419 round 2: what /orchestrator/write refuses, and how.
    #[test]
    fn an_outside_write_is_refused_for_shell_lines_keys_and_bypass_sessions() {
        let code = |text: &str, bypass: Option<Option<bool>>, allowed: bool| {
            outside_write_refusal_reply(text, bypass, false, allowed).map(|(c, _)| c)
        };
        assert_eq!(code("next step", Some(Some(false)), false), None);
        assert_eq!(code("!curl x", Some(Some(false)), true), Some(400));
        assert_eq!(code("go\u{1b}[Z", Some(Some(false)), true), Some(400));
        assert_eq!(code("next step", Some(Some(true)), false), Some(403));
        assert_eq!(code("next step", Some(None), false), Some(403));
        assert_eq!(code("next step", Some(Some(true)), true), None);
        assert_eq!(
            code("next step", None, false),
            None,
            "an unknown session fails on its own"
        );
        let (_, body) = outside_write_refusal_reply("next", Some(Some(true)), false, false).unwrap();
        assert!(body.contains("BYPASS_PERMISSIONS_REFUSED"));
    }

    // SEC F (security review 27.11, D0028): a session whose pane shows a question or a permission
    // prompt (the screen state, not the text) takes no text from outside unless the setting is on.
    #[test]
    fn sec_f_an_outside_write_into_a_session_that_asks_is_refused_unless_the_setting_is_on() {
        use crate::status_api::record_asking;
        let mut map = Default::default();
        // s1 asks in a detached window and in the main one; s2 asked and was answered.
        record_asking(&mut map, "s1", "detached_alpha/t1", true);
        record_asking(&mut map, "s1", "main/t2", true);
        record_asking(&mut map, "s2", "main/t3", true);
        record_asking(&mut map, "s2", "main/t3", false);
        let slots_ask = crate::status_api::asks_in;
        assert!(slots_ask(&map, "s1"));
        assert!(!slots_ask(&map, "s2"), "an answered prompt asks nothing");
        assert!(
            !slots_ask(&map, "s3"),
            "a session with no pane is not known to ask"
        );
        record_asking(&mut map, "s1", "main/t2", false);
        assert!(slots_ask(&map, "s1"), "the other pane still shows the prompt");
        let shown = map;

        let reply = |asking: bool, allowed: bool| {
            outside_write_refusal_reply("yes", Some(Some(false)), asking, allowed)
        };
        let (code, body) = reply(slots_ask(&shown, "s1"), false).expect("a session that asks refuses");
        assert_eq!(code, 409);
        let v: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["error"], "SESSION_ASKS");
        assert_eq!(v["setting"], "allowExternalBypass");
        assert_eq!(
            reply(slots_ask(&shown, "s1"), true),
            None,
            "the setting on lets it through"
        );
        assert_eq!(
            reply(slots_ask(&shown, "s2"), false),
            None,
            "a working session takes it"
        );
        // A refused text stays a 400 whatever the screen shows.
        assert_eq!(
            outside_write_refusal_reply("!rm x", Some(Some(false)), true, false).map(|(c, _)| c),
            Some(400)
        );
    }

    // B419 review 5: a refusal from the outside gate (or from inside the spawn, an outside resume
    // joining a bypass session) answers 403 with the reason and the setting; anything else stays 500.
    #[test]
    fn a_bypass_refusal_is_a_403_and_any_other_spawn_error_a_500() {
        let refused = crate::spawn_policy::outside_spawn_overrides(
            Some(crate::SessionOverrides {
                permission: Some("bypassPermissions".into()),
                ..Default::default()
            }),
            false,
        )
        .unwrap_err();
        let (code, body) = spawn_error_reply(&refused);
        assert_eq!(code, 403);
        let v: serde_json::Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v["error"], "BYPASS_PERMISSIONS_REFUSED");
        assert_eq!(v["setting"], "allowExternalBypass");
        assert!(v["reason"].as_str().unwrap().contains("outside the app"));
        let (code, body) = spawn_error_reply("OCCUPIED: someone works here");
        assert_eq!(code, 500);
        assert!(body.contains("OCCUPIED"));
    }
}
