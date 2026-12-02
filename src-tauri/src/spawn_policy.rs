//! B419 (4) - what a spawn asked for from OUTSIDE the app may do, and what a spawned session may not
//! read.
//!
//! THE THREAT. The control token (`control_token.rs`) keeps web pages out, not local programs: any
//! process running as the desktop user can read the `0600` token file. A Claude Code session is such
//! a process, and a prompt-injected one could read the token and POST `/orchestrator/spawn` with
//! `permission: "bypassPermissions"` - a new session that runs every tool without asking.
//!
//! THE GATE, two layers:
//!   1. **No skipped permissions from outside, unless the user allows it.** A spawn that arrives
//!      over the localhost server or the `--spawn` argv channel and asks for `bypassPermissions`
//!      (or the launcher's own alias `on`) is refused with a reason, unless the setting "Let local
//!      tools start sessions that skip permissions" (Settings, New sessions) is on (off by default;
//!      stored per identity in the app-config folder as `allow-external-bypass.txt`). Sessions the
//!      user starts in the app are not affected: they never pass through here.
//!      The same holds for the other ways in from outside (B419 review): `/orchestrator/write` into
//!      a session that runs (or may run) with prompts skipped, and an outside resume that joins such
//!      a running process (`claude attach`, a session-host re-attach). An outside spawn gets
//!      `permissions.disableBypassPermissionsMode: "disable"` while the setting is off, so a
//!      `defaultMode: bypassPermissions` in the user's or the project's Claude Code settings cannot
//!      slip it in either.
//!   2. **A spawned session cannot read the token, or switch layer 1 on.** Every interactive spawn's
//!      per-spawn `--settings` (the statusline shim already rides it) denies Read and Edit of the
//!      whole app-config folder (tokens, the setting, the session-mode ledger) and of the session-host
//!      folder (its pipe token), and lists both in sandbox `filesystem.denyRead` / `denyWrite` (inert unless the user runs Claude Code's
//!      sandbox; merged with the user's own lists by Claude Code). The rules stop Claude Code's own
//!      file tools; only the sandbox list is a wall for a Bash command. Defence in depth, not a wall:
//!      an unsandboxed process the session starts can still do anything the user can, and that
//!      includes reading the token and writing layer 1's setting in the same folder (B476 review).
//!      Layer 1 stops a caller that holds no more than the port; it slows a same-user process, it
//!      does not stop one.

use std::path::{Path, PathBuf};

/// The setting's file in the app-config folder (`on` / `off`; absent = off).
pub const SETTING_FILE: &str = "allow-external-bypass.txt";

/// The setting's name in a refusal (`refusal_json`), for a client that wants to say what to turn on.
pub const SETTING_NAME: &str = "allowExternalBypass";

/// The prefix of a refusal that travels as a spawn error (`spawn_session` returns `String`), so the
/// HTTP route can answer it 403 instead of 500 (`refusal_reply`).
pub const REFUSAL_PREFIX: &str = "BYPASS_PERMISSIONS_REFUSED: ";

/// The permission values that start a session with every prompt skipped (`model::permission_args`).
pub fn is_bypass(permission: Option<&str>) -> bool {
    matches!(permission.map(str::trim), Some("bypassPermissions" | "on"))
}

const TURN_ON: &str = "turn on \"Let local tools start sessions that skip permissions\" in \
                       Settings, New sessions to allow it";

/// Why an outside spawn is refused, or `None` when it may go ahead. Pure.
pub fn external_spawn_refusal(permission: Option<&str>, allowed: bool) -> Option<String> {
    (is_bypass(permission) && !allowed).then(|| {
        format!(
            "a session that skips permission prompts cannot be started from outside the app; \
             {TURN_ON}, or ask for another permission mode"
        )
    })
}

/// B419 review 1: an outside resume that JOINS a running process (an attach, a host re-attach)
/// keeps that process's mode, which no flag of this launch changes. Refused unless the setting is
/// on or the launcher recorded that process as not skipping prompts (`recorded == Some(false)`).
pub fn outside_join_refusal(joins_running: bool, recorded: Option<bool>, allowed: bool) -> Option<String> {
    (joins_running && !allowed && recorded != Some(false)).then(|| {
        format!(
            "this resume joins a session that is already running and may skip permission prompts \
             (its mode is {}); {TURN_ON}",
            if recorded == Some(true) {
                "bypassPermissions"
            } else {
                "not on record"
            }
        )
    })
}

/// B419 review 1: `/orchestrator/write` types into a running session; into one that skips
/// permission prompts (or whose mode is not on record) only with the setting on.
pub fn outside_write_refusal(session_bypass: Option<bool>, allowed: bool) -> Option<String> {
    (session_bypass != Some(false) && !allowed).then(|| {
        format!(
            "this session {} permission prompts, so text from outside the app is not typed into \
             it; {TURN_ON}",
            if session_bypass == Some(true) {
                "skips"
            } else {
                "may skip"
            }
        )
    })
}

/// B476: the slash commands (with Claude Code's aliases, 2.1.319) that widen a session's reach: a remote
/// link, more folders, permission rules, hooks, plugins, MCP servers, settings, the login. Other
/// commands stay open: a relay tool may send `/compact`.
const OUTSIDE_REFUSED_COMMANDS: [&str; 14] = [
    "remote-control",
    "rc",
    "add-dir",
    "permissions",
    "allowed-tools",
    "hooks",
    "plugin",
    "plugins",
    "marketplace",
    "mcp",
    "config",
    "settings",
    "login",
    "logout",
];

/// The refused command a line starts with, if any.
fn refused_command(line: &str) -> Option<&str> {
    let word = line.trim_start().strip_prefix('/')?.split_whitespace().next()?;
    OUTSIDE_REFUSED_COMMANDS
        .iter()
        .find(|c| word.eq_ignore_ascii_case(c))
        .copied()
}

/// B477 (the maintainer's word 2026-11-07): trusting a folder is his: the trust card asks once per new folder, and
/// Claude Code remembers the answer. Answering for him ran a cloned repo's hooks with no question.
/// Only the audit instance answers, for its throwaway folders (e2e, qa-run), and never for a spawn
/// from outside the app, whose caller names the folder (B476).
pub fn answers_trust_dialog(outside: bool, audit: bool) -> bool {
    audit && !outside
}

/// B419 review 2: text `/orchestrator/write` refuses from outside, whatever the session's mode.
/// A first non-blank `!` is Claude Code's shell mode (the line runs as a command, no prompt); ESC and
/// the other C0 control characters (all but `\n`, `\r`, `\t`) are keys, not text (a Shift+Tab
/// sequence switches the permission mode). B476: a `\r` submits on the write path that does not
/// paste, so what follows one counts as a line of its own; and a command that changes what the
/// session may do (`OUTSIDE_REFUSED_COMMANDS`) stays his. Pure.
pub fn outside_write_text_refusal(text: &str) -> Option<String> {
    // B476 review: empty text is a bare Enter, which answers whatever prompt is on screen
    if text.trim().is_empty() {
        return Some("empty text is a bare Enter; it is not sent from outside the app".to_string());
    }
    if text.split('\r').any(|line| line.trim_start().starts_with('!')) {
        return Some(
            "text that starts with '!' runs as a shell command in Claude Code; it is not typed in \
             from outside the app"
                .to_string(),
        );
    }
    if let Some(word) = text.split('\r').find_map(refused_command) {
        return Some(format!(
            "/{word} changes what the session may do; it is not typed in from outside the app"
        ));
    }
    let control = text
        .chars()
        .find(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'));
    control.map(|c| {
        format!(
            "the text carries a control character (U+{:04X}); only plain text, newlines and tabs \
             are typed in from outside the app",
            c as u32
        )
    })
}

/// SEC F (security review 27.11, D0028): text typed in from outside while the session shows a
/// question or a permission prompt would answer it (its Enter picks the row under the caret), so it
/// is refused unless the user turned the outside setting on. Pure.
pub fn outside_write_asking_refusal(asking: bool, allowed: bool) -> Option<String> {
    (asking && !allowed).then(|| {
        format!(
            "this session shows a question or a permission prompt, and text from outside the app \
             would answer it; answer it in the app, or {TURN_ON}"
        )
    })
}

/// The 409 body for [`outside_write_asking_refusal`].
pub fn asking_refusal_json(reason: &str) -> String {
    serde_json::json!({ "error": "SESSION_ASKS", "reason": reason, "setting": SETTING_NAME }).to_string()
}

/// The 400 body for [`outside_write_text_refusal`].
pub fn text_refusal_json(reason: &str) -> String {
    serde_json::json!({ "error": "TEXT_REFUSED", "reason": reason }).to_string()
}

/// The one gate an outside spawn passes (`/orchestrator/spawn` and `--spawn` both call it): the
/// overrides to spawn with, marked as outside, or the prefixed refusal. Pure; the I/O wrapper is
/// [`admit_outside_spawn`].
pub fn outside_spawn_overrides(
    overrides: Option<crate::SessionOverrides>,
    allowed: bool,
) -> Result<crate::SessionOverrides, String> {
    let mut overrides = overrides.unwrap_or_default();
    if let Some(reason) = external_spawn_refusal(overrides.permission.as_deref(), allowed) {
        return Err(format!("{REFUSAL_PREFIX}{reason}"));
    }
    overrides.external = true;
    Ok(overrides)
}

/// [`outside_spawn_overrides`] with the setting read now (a change applies at once).
pub(crate) fn admit_outside_spawn(
    app: &tauri::AppHandle,
    overrides: Option<crate::SessionOverrides>,
) -> Result<crate::SessionOverrides, String> {
    outside_spawn_overrides(overrides, external_bypass_allowed(app))
}

/// The 403 body the localhost server answers a refusal with.
pub fn refusal_json(reason: &str) -> String {
    serde_json::json!({
        "error": "BYPASS_PERMISSIONS_REFUSED",
        "reason": reason,
        "setting": SETTING_NAME,
    })
    .to_string()
}

/// A spawn error that is one of these refusals, as the HTTP answer (403 + body); `None` for any
/// other error (the route answers those 500 as before).
pub fn refusal_reply(error: &str) -> Option<(u16, String)> {
    error
        .strip_prefix(REFUSAL_PREFIX)
        .map(|reason| (403, refusal_json(reason)))
}

/// The setting file's body: `on` (also `1`, `true`, `yes`) = on; absent, empty or anything else = off.
pub fn parse_setting(body: Option<&str>) -> bool {
    matches!(
        body.map(|b| b.trim().to_ascii_lowercase()).as_deref(),
        Some("on" | "1" | "true" | "yes")
    )
}

pub(crate) fn read_setting_at(path: &Path) -> bool {
    parse_setting(std::fs::read_to_string(path).ok().as_deref())
}

fn config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .map_err(|e| format!("app config dir: {e}"))
}

/// Read at every outside spawn and write, so a change applies at once. Fail-closed: no config
/// dir = off.
pub(crate) fn external_bypass_allowed(app: &tauri::AppHandle) -> bool {
    config_dir(app)
        .map(|d| read_setting_at(&d.join(SETTING_FILE)))
        .unwrap_or(false)
}

/// Is "Let local tools start sessions that skip permissions" on? Off when never written.
#[tauri::command]
pub async fn external_bypass_get(app: tauri::AppHandle) -> Result<bool, String> {
    Ok(external_bypass_allowed(&app))
}

/// Store the setting; it applies to the next outside spawn. Returns the stored value.
#[tauri::command]
pub async fn external_bypass_set(app: tauri::AppHandle, on: bool) -> Result<bool, String> {
    let dir = config_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    let path = dir.join(SETTING_FILE);
    crate::atomic_write::write_atomic(&path, if on { "on" } else { "off" })
        .map_err(|e| format!("write {}: {e}", path.display()))?;
    log::info!("B419: local tools may start sessions that skip permissions = {on}");
    Ok(read_setting_at(&path))
}

// ------------------------------------------------------------------ the session-mode ledger

/// B419 review: what the launcher knows of each session it started, kept across launches, so a
/// later attach or host re-attach (where no flag is passed) still knows its mode, and a resume from
/// inside the app (a restored tab) still knows it was started from outside. `[[uuid, bypass,
/// outside], ...]` (`bypass` null = not knowable at spawn), newest last, at most [`LEDGER_MAX`]
/// entries. In the config folder, which no session may write.
pub const MODES_FILE: &str = "session-permission-modes.json";
const LEDGER_MAX: usize = 2000;

/// One session's record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModeRecord {
    /// Does it skip permission prompts? `None` = could not be known when it started.
    pub bypass: Option<bool>,
    /// Was it started from outside the app (`/orchestrator/spawn`, `--spawn`)?
    pub outside: bool,
}

type LedgerRow = (String, Option<bool>, bool);

/// The record for one session in a ledger text. Pure.
pub fn mode_in(text: &str, uuid: &str) -> Option<ModeRecord> {
    let list: Vec<LedgerRow> = serde_json::from_str(text).ok()?;
    list.into_iter()
        .rev()
        .find(|(u, _, _)| u == uuid)
        .map(|(_, bypass, outside)| ModeRecord { bypass, outside })
}

/// The ledger text with one session's record set (moved to the end, oldest dropped past the cap).
pub fn ledger_with(text: Option<&str>, uuid: &str, record: ModeRecord) -> String {
    let mut list: Vec<LedgerRow> = text
        .and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or_default();
    list.retain(|(u, _, _)| u != uuid);
    list.push((uuid.to_string(), record.bypass, record.outside));
    let excess = list.len().saturating_sub(LEDGER_MAX);
    list.drain(..excess);
    serde_json::to_string(&list).unwrap_or_else(|_| "[]".into())
}

/// B419 review 5: one read-modify-write of the ledger at a time in this process (two spawns at
/// once must not drop each other's record).
static LEDGER_LOCK: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

/// The record the ledger holds for `uuid` (`None`: never recorded, or no ledger).
pub(crate) fn recorded_mode(app: &tauri::AppHandle, uuid: &str) -> Option<ModeRecord> {
    let path = config_dir(app).ok()?.join(MODES_FILE);
    let _guard = LEDGER_LOCK.lock();
    mode_in(&std::fs::read_to_string(path).ok()?, uuid)
}

/// Record how a session was started.
pub(crate) fn record_mode(app: &tauri::AppHandle, uuid: &str, record: ModeRecord) {
    let Ok(dir) = config_dir(app) else { return };
    let path = dir.join(MODES_FILE);
    let written = {
        let _guard = LEDGER_LOCK.lock();
        let text = ledger_with(std::fs::read_to_string(&path).ok().as_deref(), uuid, record);
        std::fs::create_dir_all(&dir).and_then(|_| crate::atomic_write::write_atomic(&path, &text))
    };
    if let Err(e) = written {
        log::warn!(
            "B419: the session-mode ledger could not be written ({e}); a later outside resume \
             of {uuid} that joins its running process will be refused"
        );
    }
}

// ------------------------------------------------------------------ layer 2: per-spawn settings

/// What a spawned session must not read or write (layer 2), native absolute paths: the app-config
/// folder (tokens, the setting, the mode ledger) and, B419 review, the session-host folder in the
/// app's local data (its `token` lets any process speak to every hosted session's pipe).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProtectedFiles {
    pub dirs: Vec<String>,
}

impl ProtectedFiles {
    pub fn is_empty(&self) -> bool {
        self.dirs.is_empty()
    }
}

/// B273: the per-spawn settings travel on `claude`'s command line, which cmd.exe parses when
/// `claude` is npm's `claude.cmd`. A path carrying a shell character is left out rather than quoted.
pub(crate) fn shell_safe(path: &str) -> bool {
    !path
        .chars()
        .any(|c| matches!(c, '&' | '|' | '<' | '>' | '^' | '%' | '"' | '!' | '\n' | '\r'))
}

/// What to protect, given the folders. Pure but for a warning for each folder it must leave out.
pub fn protected_files_in(dirs: &[&Path]) -> ProtectedFiles {
    let mut kept = Vec::new();
    for dir in dirs {
        let dir = dir.to_string_lossy().into_owned();
        if dir.is_empty() {
            continue;
        }
        if !shell_safe(&dir) {
            // B419 review 6: never silently.
            log::warn!(
                "B419: the folder {dir:?} holds a character the command line cannot carry safely; \
                 spawned sessions get NO deny rules for it"
            );
            continue;
        }
        kept.push(dir);
    }
    ProtectedFiles { dirs: kept }
}

/// [`protected_files_in`] for this app's config folder and session-host folder.
pub(crate) fn protected_files(app: &tauri::AppHandle) -> ProtectedFiles {
    let config = config_dir(app).ok();
    let host = crate::sessions::session_host_home(app);
    // B476: the file that opens the DevTools port lives in the state folder, outside these two
    let profiling = crate::cdp_switch::profiling_file();
    // B696 (security review 27.11): the mod folder holds the hook code every Mizar session loads; a
    // session that could edit it would run its code in all the others
    let mod_dir = crate::mizar_mod::mod_dir();
    let dirs: Vec<&Path> = config
        .iter()
        .chain(host.iter())
        .chain(profiling.iter())
        .chain(mod_dir.iter())
        .map(PathBuf::as_path)
        .collect();
    protected_files_in(&dirs)
}

/// A native absolute path as a Claude Code permission-rule path: `//` + the POSIX form (Claude Code
/// matches Windows paths in POSIX form, so `C:\mock\x` is `//c/mock/x`).
pub fn rule_path(native: &str) -> String {
    let bytes = native.as_bytes();
    let posix = if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        format!("/{drive}{}", native[2..].replace('\\', "/"))
    } else {
        native.replace('\\', "/")
    };
    format!("/{}", posix.trim_end_matches('/'))
}

/// The keys this module adds to a spawn's per-spawn `--settings` object, or `None` for nothing:
/// the deny rules for the config folder (B419 review 3: the whole folder), and - `lock_bypass`, an
/// outside spawn while the setting is off (review 2) - `permissions.disableBypassPermissionsMode:
/// "disable"` (Claude Code 2.1.316's schema; merged restrictively, so this value wins over the
/// user's and the project's settings).
pub fn spawn_settings(
    files: &ProtectedFiles,
    lock_bypass: bool,
    readable: Option<&str>,
) -> Option<serde_json::Value> {
    // B780: an absolute folder only (a relative one or a flag-like value is no rule of ours)
    let readable = readable.filter(|d| !d.starts_with('-') && Path::new(d).is_absolute());
    if files.is_empty() && !lock_bypass && readable.is_none() {
        return None;
    }
    let mut permissions = serde_json::Map::new();
    let mut settings = serde_json::Map::new();
    // B780: Mizar's own folder of dropped copies is read without a card (Read only, no Edit)
    if let Some(dir) = readable {
        permissions.insert(
            "allow".into(),
            serde_json::json!([format!("Read({}/**)", rule_path(dir))]),
        );
    }
    if !files.dirs.is_empty() {
        let deny: Vec<String> = files
            .dirs
            .iter()
            .flat_map(|dir| {
                let rule = rule_path(dir);
                [
                    format!("Read({rule})"),
                    format!("Read({rule}/**)"),
                    format!("Edit({rule})"),
                    format!("Edit({rule}/**)"),
                ]
            })
            .collect();
        permissions.insert("deny".into(), serde_json::json!(deny));
        settings.insert(
            "sandbox".into(),
            serde_json::json!({ "filesystem": { "denyRead": files.dirs, "denyWrite": files.dirs } }),
        );
    }
    if lock_bypass {
        permissions.insert("disableBypassPermissionsMode".into(), "disable".into());
    }
    settings.insert("permissions".into(), serde_json::Value::Object(permissions));
    Some(serde_json::Value::Object(settings))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// B433 review: Remote Control follows Settings > New sessions (or the config key) only - an
    /// outside caller's `remote_control` is not a field of the overrides, so it is dropped.
    #[test]
    fn b433_an_outside_callers_remote_control_is_ignored() {
        let parsed: crate::SessionOverrides =
            serde_json::from_str(r#"{"remote_control": true, "model": "opus"}"#).unwrap();
        let admitted = outside_spawn_overrides(Some(parsed), false).unwrap();
        assert_eq!(admitted.model.as_deref(), Some("opus"));
        let back = format!("{admitted:?}");
        assert!(!back.contains("remote_control"), "{back}");
    }

    #[test]
    fn only_the_skip_everything_modes_count_as_bypass() {
        assert!(is_bypass(Some("bypassPermissions")));
        assert!(is_bypass(Some("on")));
        for other in [
            None,
            Some(""),
            Some("off"),
            Some("plan"),
            Some("acceptEdits"),
            Some("auto"),
        ] {
            assert!(!is_bypass(other), "{other:?}");
        }
    }

    #[test]
    fn an_outside_bypass_spawn_is_refused_unless_the_setting_allows_it() {
        let why = external_spawn_refusal(Some("bypassPermissions"), false).expect("refused");
        assert!(why.contains("Let local tools start sessions that skip permissions"));
        assert!(external_spawn_refusal(Some("on"), false).is_some());
        assert_eq!(external_spawn_refusal(Some("bypassPermissions"), true), None);
        assert_eq!(external_spawn_refusal(Some("plan"), false), None);
        assert_eq!(external_spawn_refusal(None, false), None);
        let body: serde_json::Value = serde_json::from_str(&refusal_json(&why)).unwrap();
        assert_eq!(body["error"], "BYPASS_PERMISSIONS_REFUSED");
        assert_eq!(body["reason"], why);
        assert_eq!(body["setting"], "allowExternalBypass");
    }

    // B419 review 5: the one gate both outside doors call.
    #[test]
    fn the_outside_gate_marks_admits_and_refuses() {
        let ask = |p: &str| {
            Some(crate::SessionOverrides {
                permission: Some(p.into()),
                ..Default::default()
            })
        };
        let err = outside_spawn_overrides(ask("bypassPermissions"), false).unwrap_err();
        let (code, body) = refusal_reply(&err).expect("a refusal, not a 500");
        assert_eq!(code, 403);
        assert!(body.contains("BYPASS_PERMISSIONS_REFUSED"));
        assert!(outside_spawn_overrides(ask("on"), false).is_err());
        let ok = outside_spawn_overrides(ask("bypassPermissions"), true).unwrap();
        assert!(ok.external);
        let ok = outside_spawn_overrides(None, false).unwrap();
        assert!(
            ok.external,
            "an outside spawn is always marked, so it gets the bypass lock"
        );
        assert_eq!(refusal_reply("spawn_session: no such agent"), None);
    }

    #[test]
    fn a_caller_cannot_claim_to_be_inside_the_app() {
        let o: crate::SessionOverrides =
            serde_json::from_str(r#"{"permission":"plan","external":false}"#).unwrap();
        assert!(!o.external);
        let o = outside_spawn_overrides(Some(o), false).unwrap();
        assert!(o.external);
    }

    #[test]
    fn joining_a_running_session_from_outside_needs_its_mode_on_record() {
        assert_eq!(outside_join_refusal(false, None, false), None);
        assert_eq!(outside_join_refusal(true, Some(false), false), None);
        assert!(outside_join_refusal(true, Some(true), false).is_some());
        assert!(outside_join_refusal(true, None, false).is_some());
        assert_eq!(outside_join_refusal(true, Some(true), true), None);
    }

    #[test]
    fn writing_into_a_bypass_session_from_outside_needs_the_setting() {
        assert_eq!(outside_write_refusal(Some(false), false), None);
        assert!(outside_write_refusal(Some(true), false)
            .unwrap()
            .contains("skips permission"));
        assert!(outside_write_refusal(None, false).unwrap().contains("may skip"));
        assert_eq!(outside_write_refusal(Some(true), true), None);
        assert_eq!(outside_write_refusal(None, true), None);
    }

    #[test]
    fn the_ledger_remembers_the_newest_record_per_session() {
        let rec = |bypass: Option<bool>, outside: bool| ModeRecord { bypass, outside };
        let t = ledger_with(None, "a", rec(Some(true), false));
        let t = ledger_with(Some(&t), "b", rec(None, true));
        let t = ledger_with(Some(&t), "a", rec(Some(false), true));
        assert_eq!(mode_in(&t, "a"), Some(rec(Some(false), true)));
        assert_eq!(mode_in(&t, "b"), Some(rec(None, true)));
        assert_eq!(mode_in(&t, "c"), None);
        assert_eq!(mode_in("not json", "a"), None);
        let mut t = String::from("[]");
        for i in 0..(LEDGER_MAX + 5) {
            t = ledger_with(Some(&t), &format!("s{i}"), rec(Some(i % 2 == 0), false));
        }
        assert_eq!(mode_in(&t, "s0"), None, "the oldest are dropped past the cap");
        assert_eq!(
            mode_in(&t, &format!("s{}", LEDGER_MAX + 4)),
            Some(rec(Some(true), false))
        );
    }

    // B419 review 5: concurrent read-modify-writes of the ledger lose nothing.
    #[test]
    fn the_ledger_lock_keeps_concurrent_records() {
        let text = std::sync::Arc::new(parking_lot::Mutex::new(String::from("[]")));
        let threads: Vec<_> = (0..8)
            .map(|i| {
                let text = text.clone();
                std::thread::spawn(move || {
                    let _guard = LEDGER_LOCK.lock();
                    let cur = text.lock().clone();
                    std::thread::yield_now();
                    let next = ledger_with(
                        Some(&cur),
                        &format!("s{i}"),
                        ModeRecord {
                            bypass: Some(false),
                            outside: false,
                        },
                    );
                    *text.lock() = next;
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let t = text.lock().clone();
        assert!((0..8).all(|i| mode_in(&t, &format!("s{i}")).is_some()));
    }

    #[test]
    fn an_outside_write_carries_plain_text_only() {
        assert_eq!(
            outside_write_text_refusal("continue with step 2\nthen stop\t."),
            None
        );
        assert!(outside_write_text_refusal("!rm -rf /mock").is_some());
        assert!(outside_write_text_refusal("").is_some());
        assert!(outside_write_text_refusal(" \n").is_some());
        // B476: what a \r starts counts as its own line
        assert!(outside_write_text_refusal("ok\r!whoami").is_some());
        assert!(outside_write_text_refusal("ok\r\n !whoami").is_some());
        assert_eq!(outside_write_text_refusal("line one\r\nline two"), None);
        assert_eq!(outside_write_text_refusal("line one\n!not a first line"), None);
        // B476: commands that widen the session's reach stay his
        for text in [
            "/remote-control",
            " /RC",
            "/add-dir /mock/x",
            "/permissions",
            "/allowed-tools",
            "/hooks",
            "ok\r/mcp",
        ] {
            assert!(outside_write_text_refusal(text).is_some(), "{text:?}");
        }
        for text in [
            "/compact",
            "/clear",
            "see /hooks for details",
            "/remote-controlled",
        ] {
            assert_eq!(outside_write_text_refusal(text), None, "{text:?}");
        }
        assert!(!answers_trust_dialog(false, false));
        assert!(!answers_trust_dialog(true, false));
        assert!(answers_trust_dialog(false, true));
        assert!(!answers_trust_dialog(true, true));
        assert!(outside_write_text_refusal("  \n !whoami").is_some());
        assert_eq!(outside_write_text_refusal("say hi!"), None);
        let shift_tab = outside_write_text_refusal("go\u{1b}[Z").unwrap();
        assert!(shift_tab.contains("U+001B"), "{shift_tab}");
        assert!(outside_write_text_refusal("a\u{3}b").is_some());
        assert!(outside_write_text_refusal("a\u{7f}b").is_some());
        let body: serde_json::Value = serde_json::from_str(&text_refusal_json("why")).unwrap();
        assert_eq!(body["error"], "TEXT_REFUSED");
    }

    #[test]
    fn the_setting_is_off_unless_written_on() {
        assert!(!parse_setting(None));
        assert!(!parse_setting(Some("")));
        assert!(!parse_setting(Some("off")));
        assert!(!parse_setting(Some("maybe")));
        assert!(parse_setting(Some("on\n")));
        assert!(parse_setting(Some("TRUE")));
    }

    #[test]
    fn rule_paths_are_posix_with_a_double_slash() {
        assert_eq!(
            rule_path(r"C:\mock\AppData\Roaming\app.id"),
            "//c/mock/AppData/Roaming/app.id"
        );
        assert_eq!(
            rule_path("/mock/Library/Application Support/app.id/"),
            "//mock/Library/Application Support/app.id"
        );
    }

    #[test]
    fn the_config_and_session_host_folders_are_denied() {
        let files = protected_files_in(&[Path::new("/opt/cfg"), Path::new("/opt/local/session-host")]);
        let v = spawn_settings(&files, false, None).expect("something to protect");
        let deny: Vec<&str> = v["permissions"]["deny"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_str().unwrap())
            .collect();
        assert_eq!(
            deny,
            [
                "Read(//opt/cfg)",
                "Read(//opt/cfg/**)",
                "Edit(//opt/cfg)",
                "Edit(//opt/cfg/**)",
                "Read(//opt/local/session-host)",
                "Read(//opt/local/session-host/**)",
                "Edit(//opt/local/session-host)",
                "Edit(//opt/local/session-host/**)",
            ]
        );
        assert_eq!(
            v["sandbox"]["filesystem"]["denyRead"][1],
            "/opt/local/session-host"
        );
        assert_eq!(v["sandbox"]["filesystem"]["denyWrite"][0], "/opt/cfg");
        assert!(v["permissions"].get("disableBypassPermissionsMode").is_none());
    }

    #[test]
    fn an_outside_spawn_with_the_setting_off_cannot_reach_bypass_mode() {
        let v = spawn_settings(&ProtectedFiles::default(), true, None).expect("the lock alone");
        assert_eq!(v["permissions"]["disableBypassPermissionsMode"], "disable");
        let v = spawn_settings(&protected_files_in(&[Path::new("/opt/cfg")]), true, None).unwrap();
        assert_eq!(v["permissions"]["disableBypassPermissionsMode"], "disable");
        assert_eq!(v["permissions"]["deny"].as_array().unwrap().len(), 4);
        assert_eq!(spawn_settings(&ProtectedFiles::default(), false, None), None);
    }

    #[test]
    fn a_folder_with_a_shell_character_protects_nothing_rather_than_break_the_command_line() {
        assert!(protected_files_in(&[Path::new("/opt/a&b")]).is_empty());
        assert!(protected_files_in(&[Path::new("/opt/100%")]).is_empty());
        // One unsafe folder does not cost the safe one its rules.
        let kept = protected_files_in(&[Path::new("/opt/a&b"), Path::new("/opt/cfg")]);
        assert_eq!(kept.dirs, ["/opt/cfg"]);
        assert_eq!(spawn_settings(&ProtectedFiles::default(), false, None), None);
    }
}
