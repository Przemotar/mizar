//! B138 - a read-only status API for other local apps.
//!
//! WHAT IT IS. Any program on this machine can ask the launcher what its sessions are doing, and
//! bring the launcher forward on one of them, without knowing anything about its internals:
//!
//! - `GET /api/v1/sessions`          every session pane in grid order (slot 1 = the first pane);
//! - `GET /api/v1/sessions/<slot>`   one slot; an empty slot answers `level 0, state "empty"`;
//! - `GET /api/v1/summary`           counts per state, plus `attention` (sessions that need the user);
//! - `mizar://focus/<slot>` (or the older `coorbit://`) or `claude-launcher --focus <slot>` (argv channel, `control.rs`) brings the
//!   window forward on that slot; a non-numeric target is taken as a session id.
//!
//! `level` is the state as one number, ordered calm to urgent, so a client that only understands
//! thresholds (a widget, a status light) can colour it without parsing strings:
//! 0 empty / idle / ended, 1 working, 2 waiting on a subagent or background job, 3 waiting for the
//! user, 4 a question / permission prompt is open or the session failed.
//!
//! WHERE THE TRUTH LIVES. The frontend already decides every pane's state (the title's `● N`, the
//! attention chip); it pushes a snapshot here whenever it changes (`set_status_snapshot`), and the
//! HTTP routes only read that snapshot. One decision, no second model of the same thing in Rust.
//!
//! TRUST (owner 2026-10-12: "the deck may read the state without the token"). Reads need no token:
//! they say what the sessions are doing, never what is in them. They still ride the hook server's
//! browser-Origin refusal (`hooks.rs`), so a web page cannot read them. Nothing here mutates; focus
//! goes through the argv / URL channel, which needs no port at all.
//!
//! B419 (3): an answer without the token names no session. `sessionId` is `null` and `name` empty:
//! a session id is what a local attacker needs to address a session elsewhere (the session host's
//! pipe), and a title can carry what the session is about. With the control token
//! (`X-Launcher-Token` / `Authorization: Bearer`) both are there. `slot`, `state`, `level`, `agent`
//! (the project), `active` and `minimized` stay open; a deck focuses a pane by its slot.

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

/// One session pane as the frontend sees it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StatusSlot {
    /// 1-based position in the grid (minimized panes keep their place).
    pub slot: u32,
    pub level: u8,
    /// `idle`, `working`, `background`, `waiting`, `asking`, `error`, `ended`, `starting`.
    pub state: String,
    /// The pane's title (the session title, else the agent's label).
    pub name: String,
    pub agent: String,
    pub session_id: Option<String>,
    pub active: bool,
    pub minimized: bool,
}

static SNAPSHOT: Mutex<Vec<StatusSlot>> = Mutex::new(Vec::new());

#[tauri::command(async)]
pub fn set_status_snapshot(slots: Vec<StatusSlot>) {
    *SNAPSHOT.lock() = slots;
}

/// SEC F (security review 27.11, D0028): the sessions whose pane shows a question or a permission
/// prompt now, each with the panes (`<window label>/<tab id>`) that show it. Every pane reports its
/// own session from its screen state (a menu read from a fresh frame of Claude Code's screen, a
/// read-only report excluded; `use-tui-screen-state.ts`), in whichever window it is: the grid
/// snapshot above covers only the main window, and an outside spawn opens a detached one (MEASURED
/// 27.11 on the audit instance: `/api/v1/sessions` was empty while the detached pane asked).
pub type AskingPanes = std::collections::BTreeMap<String, std::collections::BTreeSet<String>>;
static ASKING: Mutex<AskingPanes> = Mutex::new(std::collections::BTreeMap::new());

/// A pane says whether its session shows a question or a permission prompt (false on unmount).
#[tauri::command(async)]
pub fn set_session_asking(window: tauri::Window, session_id: String, pane: String, asking: bool) {
    record_asking(
        &mut ASKING.lock(),
        &session_id,
        &format!("{}/{pane}", window.label()),
        asking,
    );
}

/// A closed window's panes ask nothing any more (its React cleanup may not run).
pub fn forget_window(label: &str) {
    let prefix = format!("{label}/");
    let mut map = ASKING.lock();
    for panes in map.values_mut() {
        panes.retain(|p| !p.starts_with(&prefix));
    }
    map.retain(|_, panes| !panes.is_empty());
}

/// [`set_session_asking`] on a given map. Pure.
pub fn record_asking(map: &mut AskingPanes, session_id: &str, pane: &str, asking: bool) {
    if asking {
        map.entry(session_id.to_string())
            .or_default()
            .insert(pane.to_string());
    } else if let Some(panes) = map.get_mut(session_id) {
        panes.remove(pane);
        if panes.is_empty() {
            map.remove(session_id);
        }
    }
}

/// Does any pane of this session show a question or a permission prompt now? A session with no pane
/// is not known to ask.
pub fn session_asks(session_id: &str) -> bool {
    asks_in(&ASKING.lock(), session_id)
}

/// [`session_asks`] on a given map. Pure.
pub fn asks_in(map: &AskingPanes, session_id: &str) -> bool {
    map.get(session_id).is_some_and(|panes| !panes.is_empty())
}

fn empty_slot(slot: u32) -> serde_json::Value {
    serde_json::json!({ "slot": slot, "level": 0, "state": "empty", "name": "", "agent": "", "sessionId": null, "active": false, "minimized": false })
}

fn summary(slots: &[StatusSlot]) -> serde_json::Value {
    let count = |s: &str| slots.iter().filter(|x| x.state == s).count();
    serde_json::json!({
        "sessions": slots.len(),
        "attention": slots.iter().filter(|x| x.level >= 3).count(),
        "working": count("working") + count("starting"),
        "background": count("background"),
        "waiting": count("waiting"),
        "asking": count("asking"),
        "error": count("error"),
        "idle": count("idle") + count("ended"),
        "maxLevel": slots.iter().map(|x| x.level).max().unwrap_or(0),
    })
}

/// B419 (3): one slot as an unauthenticated caller may see it - no session id, no title.
fn anonymous(slot: &StatusSlot) -> StatusSlot {
    StatusSlot {
        name: String::new(),
        session_id: None,
        ..slot.clone()
    }
}

/// Route one GET against a snapshot: `Some((status, json))`, or `None` when the path is not ours.
/// `authenticated` = the request carried the control token (B419 (3): only then are sessions named).
/// Pure, so every answer is unit-tested without a server.
pub fn route(path: &str, slots: &[StatusSlot], authenticated: bool) -> Option<(u16, String)> {
    let path = path.split('?').next().unwrap_or(path).trim_end_matches('/');
    let rest = path.strip_prefix("/api/v1")?;
    let shown: Vec<StatusSlot> = if authenticated {
        slots.to_vec()
    } else {
        slots.iter().map(anonymous).collect()
    };
    let slots = shown.as_slice();
    let body = match rest {
        "/sessions" => serde_json::to_value(slots).unwrap_or_default(),
        "/summary" => summary(slots),
        _ => {
            let n = rest.strip_prefix("/sessions/")?;
            let Ok(slot) = n.parse::<u32>() else {
                return Some((
                    400,
                    serde_json::json!({ "error": "slot must be a number from 1" }).to_string(),
                ));
            };
            if slot == 0 {
                return Some((
                    400,
                    serde_json::json!({ "error": "slot must be a number from 1" }).to_string(),
                ));
            }
            match slots.iter().find(|s| s.slot == slot) {
                Some(s) => serde_json::to_value(s).unwrap_or_default(),
                None => empty_slot(slot),
            }
        }
    };
    Some((200, body.to_string()))
}

/// One request's answer: [`route`] with `authenticated` decided from its headers against
/// `expected_token` (this launch's control token). B419 review 5: the decision lives here, tested,
/// not at the call site.
pub fn answer(
    path: &str,
    slots: &[StatusSlot],
    headers: &[(String, String)],
    expected_token: &str,
) -> Option<(u16, String)> {
    let authenticated = !crate::control_token::is_browser_origin(headers)
        && crate::control_token::token_matches(
            expected_token,
            crate::control_token::presented_token(headers),
        );
    route(path, slots, authenticated)
}

/// The HTTP side, called by the hook server for any `/api/` path (Origin already refused there).
pub(crate) fn handle(request: tiny_http::Request, headers: &[(String, String)]) {
    let reply = if request.method() != &tiny_http::Method::Get {
        Some((
            405,
            serde_json::json!({ "error": "read-only: GET only" }).to_string(),
        ))
    } else {
        let slots = SNAPSHOT.lock().clone();
        answer(
            request.url(),
            &slots,
            headers,
            crate::control_token::token().unwrap_or(""),
        )
    };
    let (code, body) = reply.unwrap_or((404, serde_json::json!({ "error": "not found" }).to_string()));
    let header =
        tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).expect("static header");
    let _ = request.respond(
        tiny_http::Response::from_string(body)
            .with_status_code(code)
            .with_header(header),
    );
}

/// Pull the focus target out of a `mizar://focus/<target>` link (or the older `coorbit://`; any
/// letter case of the scheme, a trailing slash and a query tolerated). `None` for anything else.
pub fn focus_target_from_url(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    if !is_app_scheme(scheme) {
        return None;
    }
    let rest = rest.split(['?', '#']).next().unwrap_or("");
    let target = rest.strip_prefix("focus/")?.trim_end_matches('/');
    (!target.is_empty() && !target.contains('/')).then(|| target.to_string())
}

/// The scheme registered for the app (also in `tauri.conf.json` > plugins > deep-link).
pub const URL_SCHEME: &str = "mizar";
/// B590: every scheme the app answers - `mizar` and the name before the rename, `coorbit`, so links
/// written for the old name keep working. Both get the same focus-only treatment (B419 8b).
pub const URL_SCHEMES: [&str; 2] = [URL_SCHEME, "coorbit"];

/// Is `scheme` (without the colon) one of the app's, in any letter case?
pub(crate) fn is_app_scheme(scheme: &str) -> bool {
    URL_SCHEMES.iter().any(|s| scheme.eq_ignore_ascii_case(s))
}

/// Bring the main window forward and tell its grid which pane to show. Runs on the main thread
/// (window work off it aborted the surviving instance, see `control.rs`).
pub(crate) fn focus(app: &tauri::AppHandle, target: String) {
    use tauri::Emitter;
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if crate::raise_main_window(&handle) {
            let _ = handle.emit_to("main", "status-api-focus", target);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slot(n: u32, level: u8, state: &str) -> StatusSlot {
        StatusSlot {
            slot: n,
            level,
            state: state.into(),
            name: format!("pane {n}"),
            agent: "alpha".into(),
            session_id: Some(format!("s{n}")),
            active: n == 1,
            minimized: false,
        }
    }

    fn json(r: Option<(u16, String)>) -> (u16, serde_json::Value) {
        let (c, b) = r.expect("routed");
        (c, serde_json::from_str(&b).unwrap())
    }

    #[test]
    fn one_slot_by_number_and_an_empty_one_beyond_the_grid() {
        let s = vec![slot(1, 1, "working"), slot(2, 3, "waiting")];
        let (c, v) = json(route("/api/v1/sessions/2", &s, true));
        assert_eq!(c, 200);
        assert_eq!(v["level"], 3);
        assert_eq!(v["state"], "waiting");
        assert_eq!(v["sessionId"], "s2");
        let (c, v) = json(route("/api/v1/sessions/6", &s, true));
        assert_eq!(c, 200);
        assert_eq!(v["level"], 0);
        assert_eq!(v["state"], "empty");
        assert_eq!(v["slot"], 6);
    }

    #[test]
    fn a_bad_slot_is_a_400_not_an_empty_slot() {
        assert_eq!(json(route("/api/v1/sessions/0", &[], false)).0, 400);
        assert_eq!(json(route("/api/v1/sessions/abc", &[], false)).0, 400);
    }

    #[test]
    fn summary_counts_what_needs_the_user() {
        let s = vec![
            slot(1, 1, "working"),
            slot(2, 3, "waiting"),
            slot(3, 4, "asking"),
            slot(4, 2, "background"),
        ];
        let (_, v) = json(route("/api/v1/summary/", &s, false));
        assert_eq!(v["sessions"], 4);
        assert_eq!(v["attention"], 2);
        assert_eq!(v["asking"], 1);
        assert_eq!(v["maxLevel"], 4);
    }

    #[test]
    fn the_list_and_a_query_string() {
        let s = vec![slot(1, 0, "idle")];
        let (_, v) = json(route("/api/v1/sessions?x=1", &s, false));
        assert_eq!(v.as_array().unwrap().len(), 1);
    }

    #[test]
    fn foreign_paths_are_not_ours() {
        assert!(route("/api/v2/sessions", &[], true).is_none());
        assert!(route("/orchestrator/health", &[], true).is_none());
        assert!(route("/api/v1/other", &[], true).is_none());
    }

    #[test]
    fn b419_without_the_token_no_session_is_named() {
        let s = vec![slot(1, 1, "working"), slot(2, 3, "waiting")];
        for path in ["/api/v1/sessions", "/api/v1/sessions/2"] {
            let (c, v) = json(route(path, &s, false));
            assert_eq!(c, 200);
            let text = v.to_string();
            assert!(
                !text.contains("\"s1\"") && !text.contains("\"s2\""),
                "{path}: {text}"
            );
            assert!(!text.contains("pane "), "{path}: {text}");
            // What a deck needs stays: the slot, its state and level, the project.
            let one = if v.is_array() { v[1].clone() } else { v };
            assert_eq!(one["slot"], 2);
            assert_eq!(one["state"], "waiting");
            assert_eq!(one["level"], 3);
            assert_eq!(one["agent"], "alpha");
            assert!(one["sessionId"].is_null());
            assert_eq!(one["name"], "");
        }
        // With the token, both are there.
        let (_, v) = json(route("/api/v1/sessions", &s, true));
        assert_eq!(v[0]["sessionId"], "s1");
        assert_eq!(v[0]["name"], "pane 1");
        // The summary counts only; the same either way.
        assert_eq!(
            route("/api/v1/summary", &s, false),
            route("/api/v1/summary", &s, true)
        );
    }

    // B419 review 5: the token decides from the request's own headers.
    #[test]
    fn b419_the_headers_decide_whether_sessions_are_named() {
        let s = vec![slot(1, 1, "working")];
        let h = |pairs: &[(&str, &str)]| -> Vec<(String, String)> {
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect()
        };
        let named = |headers: &[(String, String)], expected: &str| {
            let (_, v) = json(answer("/api/v1/sessions", &s, headers, expected));
            v[0]["sessionId"] == "s1"
        };
        assert!(!named(&h(&[]), "tok"));
        assert!(!named(&h(&[("X-Launcher-Token", "wrong")]), "tok"));
        assert!(named(&h(&[("X-Launcher-Token", "tok")]), "tok"));
        assert!(named(&h(&[("Authorization", "Bearer tok")]), "tok"));
        // No token minted this launch: nobody is named, whatever they send.
        assert!(!named(&h(&[("X-Launcher-Token", "")]), ""));
    }

    #[test]
    fn focus_links() {
        assert_eq!(focus_target_from_url("coorbit://focus/3"), Some("3".into()));
        assert_eq!(focus_target_from_url("Mizar://focus/3/"), Some("3".into()));
        assert_eq!(
            focus_target_from_url("coorbit://focus/abc-123?from=x"),
            Some("abc-123".into())
        );
        assert_eq!(focus_target_from_url("coorbit://focus/"), None);
        assert_eq!(focus_target_from_url("coorbit://other/3"), None);
        assert_eq!(focus_target_from_url("https://focus/3"), None);
        assert_eq!(focus_target_from_url("coorbit://focus/1/2"), None);
    }
}
