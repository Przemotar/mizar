//! T1775: the 5h / 7d figures come from CLAUDE CODE, not the OAuth endpoint. MEASURED in the same
//! minute: the top bar (endpoint) said `5h 69% · 7d 11%/71%`, the terminal statusline (CC's
//! `rate_limits` on its statusline STDIN) `5h: 46% · 7d: 17%/71%`; the endpoint also dropped 55 -> 0
//! between two polls and answered `rate_limit_error`.
//!
//! Every interactive spawn carries a per-spawn `--settings` override (the user's settings file is
//! never written) whose `statusLine` command is THIS binary in shim mode. B297
//! (docs/statusline-feed/SPEC.md): the shim stores Claude Code's statusline JSON WHOLE, per
//! session, in `<state dir>/statusline/<session-uuid>.json` (`~/.claude-launcher` for the shipped
//! identity, the audit twin's own folder for it: `app_identity`), atomically, and does nothing
//! else: no child process (B293 flashed a console window per refresh, B294 ran the user's own
//! statusLine for an output no launcher surface shows). `statusline_feed.rs` reads and watches
//! those files. The endpoint stays the FALLBACK for the limits, and the bar marks its figures.

use std::io::Read;
use std::path::PathBuf;

/// The flag that turns this binary into the statusline shim: `<exe> --statusline-shim <uuid>`.
pub(crate) const SHIM_FLAG: &str = "--statusline-shim";

/// Launcher state, next to the quota cache - outside `~/.claude`, which belongs to Claude Code.
/// Before B297 the tee files (`rate-limits-<uuid>.json`) lived here; `prune_old_readings` sweeps
/// them. B340: the identity's own folder (`app_identity`), so the audit twin's shim writes where
/// the twin reads; the shim learns the identity from the build, as it runs before Tauri boots.
pub(crate) fn legacy_dir() -> Option<PathBuf> {
    crate::app_identity::state_dir()
}

/// Where the shim stores the readings (B297): one file per session, Claude Code's JSON whole.
pub(crate) fn feed_dir() -> Option<PathBuf> {
    legacy_dir().map(|d| d.join("statusline"))
}

/// One session's reading file. The session uuid is in the NAME so a pane's reading can be
/// attributed, and so two live sessions cannot overwrite each other's numbers.
pub(crate) fn reading_path(session_uuid: &str) -> Option<PathBuf> {
    feed_dir().map(|d| d.join(format!("{}.json", sanitize_uuid(session_uuid))))
}

/// The marker of a file in the middle of being written (`<name>.json.tmp-<pid>`); the reader and
/// the watcher skip it.
pub(crate) const TMP_SUFFIX: &str = ".tmp";

/// B299 (9): the temp file one shim process writes before its rename. The pid keeps two shims of
/// the same session (a refresh tick racing an API response) from writing into one temp file.
pub(crate) fn tmp_path_for(path: &std::path::Path) -> PathBuf {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(format!("{TMP_SUFFIX}-{}", std::process::id()));
    PathBuf::from(tmp)
}

/// A temp file name, with or without the pid (`.tmp` from before B299).
pub(crate) fn is_tmp_name(name: &str) -> bool {
    name.ends_with(TMP_SUFFIX) || name.contains(&format!("{TMP_SUFFIX}-"))
}

/// A session uuid reaches this through a CLI arg, so it names a FILE only after this: hex, dashes
/// and underscores survive, everything else becomes `_`. A traversal cannot be spelled.
fn sanitize_uuid(uuid: &str) -> String {
    uuid.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(64)
        .collect()
}

/// The `--settings` value for one spawn: CC's statusLine pointed at this binary. Tested: it goes on
/// every interactive command line, and a typo starts a session with no statusline.
pub(crate) fn settings_json(shim_exe: &str, session_uuid: &str) -> String {
    let command = format!(
        "{} {} {}",
        json_escape(&quote_shim_exe(shim_exe)),
        SHIM_FLAG,
        json_escape(&sanitize_uuid(session_uuid))
    );
    format!(
        "{{\"statusLine\":{{\"type\":\"command\",\"command\":\"{}\"}}}}",
        command
    )
}

/// B273: the shim exe quoted for the shell Claude Code runs the statusLine command in, so a path
/// with a space (or a shell character) stays one word. Windows: double quotes (a Windows path
/// cannot hold `"`); Unix: single quotes, an inner `'` written as `'\''`.
pub(crate) fn quote_for_shell(path: &str, windows: bool) -> String {
    if windows {
        format!("\"{}\"", path.replace('"', ""))
    } else {
        format!("'{}'", path.replace('\'', "'\\''"))
    }
}

/// [`quote_for_shell`] for this OS.
pub(crate) fn quote_shim_exe(path: &str) -> String {
    quote_for_shell(path, cfg!(windows))
}

/// The two args the spawn appends. Without a binary to name the statusLine is left out (the user's
/// statusLine stays; the bar falls back to the endpoint - a missing figure, never a wrong one).
/// B419 (4): `extra` (the config-folder deny rules and the bypass lock,
/// `spawn_policy::spawn_settings`) is merged into the same object; with neither there is no flag.
pub(crate) fn settings_args(
    shim_exe: Option<&str>,
    session_uuid: &str,
    extra: Option<&serde_json::Value>,
) -> Vec<String> {
    let mut settings = serde_json::Map::new();
    if let Some(exe) = shim_exe.filter(|e| !e.trim().is_empty()) {
        if let Ok(serde_json::Value::Object(m)) = serde_json::from_str(&settings_json(exe, session_uuid)) {
            settings.extend(m);
        }
    }
    if let Some(serde_json::Value::Object(m)) = extra {
        settings.extend(m.clone());
    }
    if settings.is_empty() {
        return Vec::new();
    }
    vec![
        "--settings".into(),
        serde_json::Value::Object(settings).to_string(),
    ]
}

/// Escape a path for a JSON string INSIDE the command line (Windows paths carry backslashes).
fn json_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

/// The envelope one reading file holds: when, which session, and Claude Code's JSON verbatim.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub(crate) struct ReadingFile {
    /// RFC-3339 instant the shim wrote this reading.
    pub at: String,
    /// The session whose statusline produced it.
    pub session_uuid: String,
    /// Claude Code's statusline JSON, untouched (`statusline_feed::parse_payload` reads it).
    pub payload: serde_json::Value,
}

/// The file's text for one stdin payload, or None when stdin was not a JSON object (a reading
/// that is not Claude Code's JSON is no reading; the previous file stays).
pub(crate) fn reading_file_text(stdin_text: &str, session_uuid: &str, at: &str) -> Option<String> {
    let payload: serde_json::Value = serde_json::from_str(stdin_text).ok()?;
    if !payload.is_object() {
        return None;
    }
    let file = ReadingFile {
        at: at.to_string(),
        session_uuid: session_uuid.to_string(),
        payload,
    };
    serde_json::to_string(&file).ok()
}

/// Write `text` to `path` atomically: the bytes go to `<path>.tmp-<pid>`, then a rename replaces the
/// previous file in one step, so a reader (the feed, the watcher) never sees half a file.
pub(crate) fn write_atomically(path: &std::path::Path, text: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = tmp_path_for(path);
    std::fs::write(&tmp, text)?;
    match std::fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// A reading file older than this is deleted at the next spawn: it describes a session that ended
/// a week ago and can never become current again (a resume rewrites the file at once anyway).
pub(crate) const READING_PRUNE_SECS: i64 = 7 * 24 * 60 * 60;

/// How old a file is, in seconds, from its mtime. `None` = the filesystem did not say, and an
/// unknown age must not be read as "fresh" - the caller treats it as stale.
pub(crate) fn file_age_seconds(meta: &std::fs::Metadata) -> Option<i64> {
    let modified = meta.modified().ok()?;
    let elapsed = std::time::SystemTime::now().duration_since(modified).ok()?;
    Some(elapsed.as_secs() as i64)
}

/// Delete the readings of sessions that ended long ago, every pre-B297 tee file
/// (`rate-limits-*.json` in the parent folder) and any `.tmp` a killed shim left behind. Called at
/// spawn, where a file is created anyway - no timer, no background task.
pub(crate) fn prune_old_readings() {
    if let Some(dir) = legacy_dir() {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with("rate-limits-") && name.ends_with(".json") {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }
    let Some(dir) = feed_dir() else { return };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let age = entry.metadata().ok().and_then(|m| file_age_seconds(&m));
        let stale_tmp = is_tmp_name(&name) && age.is_some_and(|a| a > 60);
        let old = name.ends_with(".json") && age.is_some_and(|a| a > READING_PRUNE_SECS);
        if stale_tmp || old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// SHIM MODE, run instead of the GUI as the statusLine command: read Claude Code's JSON from stdin
/// and store it whole for this session. Nothing else: no child process (B293, B294), no output (a
/// configured statusLine makes Claude Code draw an empty row, which no launcher surface shows). A
/// failure leaves the previous reading at worst, never a crashed session.
pub(crate) fn run_shim(session_uuid: &str) {
    end_after(STEP_MAX);
    let mut stdin_text = String::new();
    let _ = std::io::stdin().read_to_string(&mut stdin_text);
    let at = chrono::Utc::now().to_rfc3339();
    // B709: the reading is named by the session Claude Code says it is; the id the shim was started
    // with keeps its own copy when it differs (a pane that still knows the session by it)
    for id in reading_ids(&stdin_text, session_uuid) {
        let (Some(path), Some(text)) = (reading_path(&id), reading_file_text(&stdin_text, &id, &at)) else {
            continue;
        };
        let _ = write_atomically(&path, &text);
    }
}

/// B709 (1.12, the user's machine: five live sessions' readings sat under the id their shim was
/// started with - `7c33e36c...` held session `4bcf966e...` - so their panes found no reading and no
/// context gauge): the ids a reading is written under - Claude Code's own `session_id` from the
/// payload first, then the shim's id when it differs. A payload with no usable `session_id` keeps the
/// shim's id alone. Pure.
pub(crate) fn reading_ids(stdin_text: &str, shim_uuid: &str) -> Vec<String> {
    match payload_session_id(stdin_text) {
        Some(id) if id != shim_uuid => vec![id, shim_uuid.to_string()],
        _ => vec![shim_uuid.to_string()],
    }
}

/// The session id Claude Code puts in its statusline JSON, when it is one a file may be named by
/// (letters, digits, dashes; at most 64). Pure.
pub(crate) fn payload_session_id(stdin_text: &str) -> Option<String> {
    serde_json::from_str::<serde_json::Value>(stdin_text)
        .ok()
        .and_then(|v| v.get("session_id").and_then(|s| s.as_str()).map(str::to_string))
        .filter(|s| {
            !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
}

/// The longest a status line step may live.
pub(crate) const STEP_MAX: std::time::Duration = std::time::Duration::from_secs(10);

/// B846: end this process after `max`, whatever it waits for. Claude Code ends a status line call by
/// ending its shell, and on Windows another child can hold the pipe's end open: the step then waited
/// on stdin for good (14 of them in three days on the maintainer's machine).
pub(crate) fn end_after(max: std::time::Duration) {
    std::thread::spawn(move || {
        std::thread::sleep(max);
        std::process::exit(0);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// B293 / B294: the shim is spawned by a GUI exe, so a console child of it gets a console of its
    /// own (a cmd.exe window flashed at every statusline refresh); since B297 it starts no child at
    /// all. A `Command` in this module is a defect.
    #[test]
    fn b293_the_shim_starts_no_child_process() {
        let src = include_str!("statusline_shim.rs");
        let body = src.split("#[cfg(test)]").next().unwrap();
        assert!(
            !body.contains("process::Command"),
            "the shim must not spawn anything"
        );
        assert!(!body.contains("silent_command("));
    }

    /// B709: a reading is named by Claude Code's own session id, the shim's id kept beside it.
    #[test]
    fn b709_the_reading_is_named_by_the_session_claude_code_says() {
        let p =
            r#"{"session_id":"4bcf966e-11c1-4da6-9281-bf8d1e556956","context_window":{"used_percentage":8}}"#;
        assert_eq!(
            reading_ids(p, "7c33e36c-64f2-4fc8-ba6e-413767deeb57"),
            vec![
                "4bcf966e-11c1-4da6-9281-bf8d1e556956",
                "7c33e36c-64f2-4fc8-ba6e-413767deeb57"
            ]
        );
        assert_eq!(
            reading_ids(p, "4bcf966e-11c1-4da6-9281-bf8d1e556956"),
            vec!["4bcf966e-11c1-4da6-9281-bf8d1e556956"]
        );
        // no session id, a hostile one, or no JSON: the shim's id alone
        assert_eq!(reading_ids(r#"{"model":{}}"#, "abc"), vec!["abc"]);
        assert_eq!(reading_ids(r#"{"session_id":"../../x"}"#, "abc"), vec!["abc"]);
        assert_eq!(reading_ids("not json", "abc"), vec!["abc"]);
    }

    /// B297: the file is the envelope around Claude Code's JSON, verbatim; non-JSON stdin is no
    /// reading.
    #[test]
    fn b297_the_reading_file_wraps_the_payload_whole() {
        let text = reading_file_text(
            r#"{"model":{"id":"claude-opus-5"},"context_window":{"used_percentage":8}}"#,
            "abc-123",
            "2026-10-23T08:00:00+00:00",
        )
        .unwrap();
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["at"], "2026-10-23T08:00:00+00:00");
        assert_eq!(v["session_uuid"], "abc-123");
        assert_eq!(v["payload"]["context_window"]["used_percentage"], 8);
        assert!(reading_file_text("not json", "abc", "t").is_none());
        assert!(reading_file_text("[1,2]", "abc", "t").is_none());
        assert!(reading_file_text("", "abc", "t").is_none());
    }

    /// B297: the write goes through a `.tmp` and a rename, so the final name never holds a partial
    /// file, and the tmp is gone afterwards.
    #[test]
    fn b297_the_write_is_atomic_and_leaves_no_tmp() {
        let dir = std::env::temp_dir().join(format!("lc-shim-test-{}", std::process::id()));
        let path = dir.join("abc.json");
        write_atomically(&path, "{\"a\":1}").unwrap();
        write_atomically(&path, "{\"a\":2}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"a\":2}");
        assert!(!tmp_path_for(&path).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// B299 (9): each shim process writes its own temp file; both forms are recognised as temp.
    #[test]
    fn b299_the_tmp_name_carries_the_pid_and_is_recognised() {
        let tmp = tmp_path_for(std::path::Path::new("/opt/x/abc.json"));
        let name = tmp.file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(name, format!("abc.json.tmp-{}", std::process::id()));
        assert!(is_tmp_name(&name));
        assert!(is_tmp_name("abc.json.tmp"));
        assert!(!is_tmp_name("abc.json"));
    }

    #[test]
    fn settings_json_is_valid_json_with_a_windows_path() {
        let json = settings_json(r"C:\Program Files\launcher.exe", "abc-123");
        let v: serde_json::Value = serde_json::from_str(&json).expect("valid JSON");
        let cmd = v["statusLine"]["command"].as_str().unwrap();
        // B273: quoted, so the space in "Program Files" does not split the command.
        assert!(cmd.starts_with(&quote_shim_exe(r"C:\Program Files\launcher.exe")));
        assert!(cmd.ends_with("--statusline-shim abc-123"));
        assert_eq!(v["statusLine"]["type"], "command");
    }

    #[test]
    fn b273_the_shim_path_is_quoted_for_the_shell() {
        assert_eq!(
            quote_for_shell(r"C:\Program Files\Mizar\launcher.exe", true),
            r#""C:\Program Files\Mizar\launcher.exe""#
        );
        assert_eq!(
            quote_for_shell("/Applications/My App.app/Contents/MacOS/launcher", false),
            "'/Applications/My App.app/Contents/MacOS/launcher'"
        );
        assert_eq!(
            quote_for_shell("/opt/it's/launcher", false),
            r"'/opt/it'\''s/launcher'"
        );
    }

    #[test]
    fn a_uuid_can_never_name_a_file_outside_the_dir() {
        let p = reading_path("../../etc/passwd").unwrap();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(name, "______etc_passwd.json");
        assert_eq!(
            p.parent().unwrap().file_name().unwrap().to_string_lossy(),
            "statusline"
        );
    }

    #[test]
    fn the_shim_writes_into_its_own_identitys_folder() {
        // B340: the shim runs before Tauri boots; its folder follows the identity the binary was
        // built with, the same one the app's reader and watcher use. The shipped identity (what
        // `cargo test` builds) keeps today's `~/.claude-launcher/statusline`.
        let Some(home) = dirs::home_dir() else { return };
        let ours = crate::app_identity::state_dir_in(&home, crate::app_identity::IDENTIFIER);
        assert_eq!(legacy_dir(), Some(ours.clone()));
        assert_eq!(feed_dir(), Some(ours.join("statusline")));
        assert_eq!(
            reading_path("abc").unwrap(),
            ours.join("statusline").join("abc.json")
        );
        assert_eq!(ours, home.join(".claude-launcher"));
        // The audit twin's shim would write elsewhere, so the main copy never reads its readings.
        let twin = format!(
            "{}{}",
            crate::identifier_migration::NEW_IDENTIFIER,
            crate::identifier_migration::AUDIT_SUFFIX
        );
        assert_eq!(
            crate::app_identity::state_dir_in(&home, &twin).join("statusline"),
            home.join(".claude-launcher-audit").join("statusline")
        );
    }

    #[test]
    fn no_exe_means_no_settings_flag_rather_than_a_broken_one() {
        assert!(settings_args(None, "abc", None).is_empty());
        assert!(settings_args(Some("  "), "abc", None).is_empty());
        assert_eq!(settings_args(Some("/bin/launcher"), "abc", None).len(), 2);
    }

    #[test]
    fn b419_the_deny_rules_ride_the_same_settings_flag() {
        let extra = serde_json::json!({ "permissions": { "deny": ["Read(//opt/cfg/control-token-*)"] } });
        let args = settings_args(Some("/bin/launcher"), "abc", Some(&extra));
        assert_eq!(args.len(), 2);
        let v: serde_json::Value = serde_json::from_str(&args[1]).unwrap();
        assert_eq!(v["statusLine"]["type"], "command");
        assert_eq!(v["permissions"]["deny"][0], "Read(//opt/cfg/control-token-*)");
        // No binary to name: the deny rules still go on the command line, alone.
        let args = settings_args(None, "abc", Some(&extra));
        let v: serde_json::Value = serde_json::from_str(&args[1]).unwrap();
        assert!(v.get("statusLine").is_none());
        assert_eq!(v["permissions"]["deny"][0], "Read(//opt/cfg/control-token-*)");
    }
}
