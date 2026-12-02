//! B767 / D0081 (the owner's pick 2.12: "usage for every session through a shim in his own
//! statusLine"): Claude Code gives the 5h / 7d limits only to a statusLine command. Sessions Mizar
//! spawns carry its own (`statusline_shim.rs`, a per-spawn `--settings`), but sessions Claude Code
//! runs in its background, or any terminal's, use the user's statusLine from `settings.json` - so with
//! the token request gone (D0078) nothing reported their usage.
//!
//! Settings > Interface "Usage from every session" (off by default) puts Mizar IN FRONT of the user's
//! own statusLine command, in Claude Code's user `settings.json`:
//!
//! `"<mizar exe>" --statusline-global --echo | <the user's command>`
//!
//! Mizar stores the reading (the same file the per-spawn shim writes, named by the session Claude
//! Code reports) and prints its stdin unchanged, so the user's command gets the same JSON and draws
//! the same line. The shell Claude Code runs the line in joins the two: Mizar starts no process
//! (B293 / B294). With no statusLine of the user's, the line is Mizar alone (it prints nothing).
//! Everything to undo it is in the command itself; off puts the user's command back, byte for byte.
//! Every write keeps a copy of the file as it was first (`claude-settings.backup.json` in Mizar's
//! state folder), edits only the command's string when it can, and checks the result parses.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

/// The flag that turns this binary into the global statusline step.
pub(crate) const GLOBAL_FLAG: &str = "--statusline-global";
/// With it, the step prints its stdin unchanged for the user's command after the pipe.
pub(crate) const ECHO_FLAG: &str = "--echo";
const PIPE: &str = " | ";

/// Claude Code's user settings file (`CLAUDE_CONFIG_DIR` when set).
fn settings_path() -> Option<PathBuf> {
    crate::model::cc_user_dir().map(|d| d.join("settings.json"))
}

/// The copy of the settings file taken before Mizar's write.
fn backup_path() -> Option<PathBuf> {
    crate::app_identity::state_dir().map(|d| d.join("claude-settings.backup.json"))
}

/// The statusLine command for this exe, in front of the user's `original` command (or alone). A
/// command with its own `&`, `;`, `|` or a line break goes in parentheses, so the pipe feeds all of
/// it, as Claude Code's stdin did. Pure.
pub(crate) fn wrap_command(exe: &str, original: Option<&str>, windows: bool) -> String {
    let me = format!(
        "{} {}",
        crate::statusline_shim::quote_for_shell(exe, windows),
        GLOBAL_FLAG
    );
    match original.map(str::trim).filter(|c| !c.is_empty()) {
        Some(orig) if needs_group(orig) => format!("{me} {ECHO_FLAG}{PIPE}( {orig} )"),
        Some(orig) => format!("{me} {ECHO_FLAG}{PIPE}{orig}"),
        None => me,
    }
}

fn needs_group(command: &str) -> bool {
    command.contains(['&', ';', '|', '\n'])
}

/// Is this statusLine command Mizar's step?
pub(crate) fn is_ours(command: &str) -> bool {
    command.contains(GLOBAL_FLAG)
}

/// The user's command inside Mizar's (None: Mizar's step stood alone). Pure.
pub(crate) fn unwrap_command(command: &str) -> Option<String> {
    let marker = format!("{GLOBAL_FLAG} {ECHO_FLAG}{PIPE}");
    let at = command.find(&marker)?;
    let orig = &command[at + marker.len()..];
    if let Some(inner) = orig.strip_prefix("( ").and_then(|s| s.strip_suffix(" )")) {
        if needs_group(inner) {
            return Some(inner.to_string());
        }
    }
    Some(orig.to_string())
}

/// The exe named at the front of Mizar's command, unquoted. Pure.
pub(crate) fn named_exe(command: &str) -> Option<String> {
    let at = command.find(&format!(" {GLOBAL_FLAG}"))?;
    let quoted = command[..at].trim();
    if let Some(s) = quoted.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
        return Some(s.to_string());
    }
    if let Some(s) = quoted.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
        return Some(s.replace("'\\''", "'"));
    }
    Some(quoted.to_string())
}

fn parse_root(text: &str) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    if text.trim().is_empty() {
        return Ok(serde_json::Map::new());
    }
    match serde_json::from_str::<serde_json::Value>(text) {
        Ok(serde_json::Value::Object(m)) => Ok(m),
        _ => Err("Claude Code's settings.json is not a JSON object; nothing was changed.".into()),
    }
}

/// The statusLine's command, if it has one.
fn current_command(root: &serde_json::Map<String, serde_json::Value>) -> Result<Option<String>, String> {
    match root.get("statusLine") {
        None | Some(serde_json::Value::Null) => Ok(None),
        Some(v) => match v.get("command").and_then(|c| c.as_str()) {
            Some(c) => Ok(Some(c.to_string())),
            None => Err(
                "Your statusLine in Claude Code's settings.json is not a command; nothing was changed."
                    .into(),
            ),
        },
    }
}

/// Is Mizar's step in this settings text? Pure.
pub(crate) fn is_installed(text: &str) -> bool {
    parse_root(text)
        .ok()
        .and_then(|r| current_command(&r).ok().flatten())
        .is_some_and(|c| is_ours(&c))
}

/// The pretty form, the fallback when the command's string cannot be edited in place (key order may
/// change; the backup holds the file as it was).
fn pretty(root: serde_json::Map<String, serde_json::Value>) -> String {
    let mut s = serde_json::to_string_pretty(&serde_json::Value::Object(root)).unwrap_or_default();
    s.push('\n');
    s
}

/// Replace one command string in the file's text, touching nothing else, when it occurs exactly once.
fn replace_command_in_text(text: &str, old: &str, new: &str) -> Option<String> {
    let old_tok = serde_json::to_string(old).ok()?;
    let new_tok = serde_json::to_string(new).ok()?;
    (text.matches(&old_tok).count() == 1).then(|| text.replacen(&old_tok, &new_tok, 1))
}

/// The statusLine Mizar adds when the user has none, as one line of the file.
fn added_entry(command: &str) -> String {
    let v = serde_json::json!({ "type": "command", "command": command });
    format!("\"statusLine\": {v}")
}

/// Append the added statusLine as the object's last key, keeping the rest of the text.
fn append_entry(text: &str, command: &str) -> Option<String> {
    let body = text.trim_end();
    let close = body.strip_suffix('}')?;
    let before = close.trim_end();
    let sep = if before.ends_with('{') { "" } else { "," };
    Some(format!("{before}{sep}\n  {}\n}}\n", added_entry(command)))
}

/// Take back exactly what `append_entry` added, when it is still there as added.
fn remove_appended(text: &str, command: &str) -> Option<String> {
    let entry = added_entry(command);
    for sep in [",", ""] {
        let piece = format!("{sep}\n  {entry}\n}}");
        if let Some(at) = text.rfind(&piece) {
            let tail = text[at + piece.len()..].to_string();
            return Some(format!("{}\n}}{tail}", &text[..at]));
        }
    }
    None
}

fn check(text: &str, expect: Option<&str>) -> Result<String, String> {
    let root = parse_root(text)?;
    let now = current_command(&root)?;
    if now.as_deref() == expect {
        Ok(text.to_string())
    } else {
        Err("The edited settings.json did not read back as written; nothing was changed.".into())
    }
}

/// The settings text with Mizar's step in front of the user's statusLine (or alone when there is
/// none). Already there: it is pointed at this exe, the user's command kept. Pure.
pub(crate) fn install_text(text: &str, exe: &str, windows: bool) -> Result<String, String> {
    let mut root = parse_root(text)?;
    let current = current_command(&root)?;
    let original = match current.as_deref() {
        Some(c) if is_ours(c) => unwrap_command(c),
        other => other.map(str::to_string),
    };
    let next = wrap_command(exe, original.as_deref(), windows);
    if current.as_deref() == Some(next.as_str()) {
        return Ok(text.to_string());
    }
    let edited = match current.as_deref() {
        Some(old) => replace_command_in_text(text, old, &next),
        None if text.trim().is_empty() => Some(format!("{{\n  {}\n}}\n", added_entry(&next))),
        None => append_entry(text, &next),
    };
    let edited = edited.unwrap_or_else(|| {
        match root.get_mut("statusLine").and_then(|v| v.as_object_mut()) {
            Some(obj) => {
                obj.insert("command".into(), serde_json::Value::String(next.clone()));
            }
            None => {
                root.insert(
                    "statusLine".into(),
                    serde_json::json!({ "type": "command", "command": next.clone() }),
                );
            }
        }
        pretty(root)
    });
    check(&edited, Some(&next))
}

/// The settings text with Mizar's step taken out: the user's command back as it was, or no statusLine
/// when Mizar's stood alone. Not there: the text unchanged. Pure.
pub(crate) fn remove_text(text: &str) -> Result<String, String> {
    let mut root = parse_root(text)?;
    let Some(current) = current_command(&root)? else {
        return Ok(text.to_string());
    };
    if !is_ours(&current) {
        return Ok(text.to_string());
    }
    match unwrap_command(&current) {
        Some(orig) => {
            let edited = replace_command_in_text(text, &current, &orig).unwrap_or_else(|| {
                if let Some(obj) = root.get_mut("statusLine").and_then(|v| v.as_object_mut()) {
                    obj.insert("command".into(), serde_json::Value::String(orig.clone()));
                }
                pretty(root.clone())
            });
            check(&edited, Some(&orig))
        }
        None => {
            let edited = remove_appended(text, &current).unwrap_or_else(|| {
                root.remove("statusLine");
                pretty(root.clone())
            });
            check(&edited, None)
        }
    }
}

/// `main`, before Tauri boots: with the flag, run the step and say so (the process then exits).
pub fn run_from_args(args: &[String]) -> bool {
    if !args.iter().any(|a| a == GLOBAL_FLAG) {
        return false;
    }
    run_global(args.iter().any(|a| a == ECHO_FLAG));
    true
}

/// STATUSLINE STEP, run by Claude Code's shell as the front of the user's statusLine: print stdin
/// unchanged (with `--echo`) for the user's command, then store the reading for the session Claude
/// Code names. No child process, no other output; a failure loses one reading, never the line.
pub(crate) fn run_global(echo: bool) {
    let mut stdin_text = String::new();
    let _ = std::io::stdin().read_to_string(&mut stdin_text);
    if echo {
        let mut out = std::io::stdout();
        let _ = out.write_all(stdin_text.as_bytes());
        let _ = out.flush();
    }
    let Some(id) = crate::statusline_shim::payload_session_id(&stdin_text) else {
        return;
    };
    let at = chrono::Utc::now().to_rfc3339();
    let (Some(path), Some(text)) = (
        crate::statusline_shim::reading_path(&id),
        crate::statusline_shim::reading_file_text(&stdin_text, &id, &at),
    ) else {
        return;
    };
    let _ = crate::statusline_shim::write_atomically(&path, &text);
}

/// A build Mizar's own checks run (the audit twin): it never points the user's real Claude Code at
/// itself, unless Claude Code's folder is an isolated one.
fn is_test_build(exe: &Path) -> bool {
    let me = exe.to_string_lossy().replace('\\', "/").to_lowercase();
    me.contains("/target/audit/") && !std::env::var_os("CLAUDE_CONFIG_DIR").is_some_and(|v| !v.is_empty())
}

fn read_settings(path: &Path) -> Result<String, String> {
    match std::fs::read_to_string(path) {
        Ok(t) => Ok(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("Could not read {}: {e}", path.display())),
    }
}

fn write_settings(path: &Path, before: &str, after: &str) -> Result<(), String> {
    if before == after {
        return Ok(());
    }
    if let (Some(backup), false) = (backup_path(), before.is_empty()) {
        crate::statusline_shim::write_atomically(&backup, before).map_err(|e| {
            format!("Could not keep a copy of settings.json first: {e}; nothing was changed.")
        })?;
    }
    crate::statusline_shim::write_atomically(path, after)
        .map_err(|e| format!("Could not write {}: {e}", path.display()))
}

fn set(on: bool) -> Result<(), String> {
    let path = settings_path().ok_or("Claude Code's folder was not found.")?;
    let before = read_settings(&path)?;
    let after = if on {
        let exe =
            std::env::current_exe().map_err(|e| format!("Mizar could not find its own program: {e}"))?;
        if is_test_build(&exe) {
            return Err("A test build does not change your Claude Code settings.".into());
        }
        install_text(&before, &exe.to_string_lossy(), cfg!(windows))?
    } else {
        remove_text(&before)?
    };
    write_settings(&path, &before, &after)
}

/// At start: Mizar's step names a program that is gone (Mizar moved: an update, another build), so
/// Claude Code's line would lose its readings - point it at this Mizar. A test build leaves it.
pub(crate) fn refresh() {
    let Some(path) = settings_path() else { return };
    let Ok(text) = std::fs::read_to_string(&path) else {
        return;
    };
    let Some(command) = parse_root(&text)
        .ok()
        .and_then(|r| current_command(&r).ok().flatten())
    else {
        return;
    };
    if !is_ours(&command) || named_exe(&command).is_some_and(|p| Path::new(&p).exists()) {
        return;
    }
    let Ok(exe) = std::env::current_exe() else { return };
    if is_test_build(&exe) {
        return;
    }
    match install_text(&text, &exe.to_string_lossy(), cfg!(windows)) {
        Ok(after) => {
            if let Err(e) = write_settings(&path, &text, &after) {
                log::warn!("[statusline-global] could not point the status line at this Mizar: {e}");
            }
        }
        Err(e) => log::warn!("[statusline-global] {e}"),
    }
}

/// Settings: is "Usage from every session" on?
#[tauri::command]
pub(crate) async fn statusline_global_get() -> bool {
    settings_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .is_some_and(|t| is_installed(&t))
}

/// Settings: turn "Usage from every session" on or off. Rejects with a readable reason.
#[tauri::command]
pub(crate) async fn statusline_global_set(on: bool) -> Result<(), String> {
    set(on)
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE_WIN: &str = r"D:\Apps\Mizar\mizar.exe";
    /// A statusLine of a real one's shape: a quoted program, flags, a quoted script and folder.
    const HIS: &str = r#"{
  "model": "opus",
  "statusLine": {
    "type": "command",
    "command": "\"C:/Tools/pythonw.exe\" -I -S \"C:/tools/line.py\" \"C:/tools/data\"",
    "refreshInterval": 30
  },
  "theme": "dark"
}
"#;

    fn command_of(text: &str) -> Option<String> {
        current_command(&parse_root(text).unwrap()).unwrap()
    }

    // B767: on puts Mizar in front of the user's command; only the command's string changes, the
    // other keys and the line's other fields stay as they were
    #[test]
    fn b767_on_wraps_the_users_command_and_changes_nothing_else() {
        let after = install_text(HIS, EXE_WIN, true).unwrap();
        let cmd = command_of(&after).unwrap();
        assert_eq!(
            cmd,
            r#""D:\Apps\Mizar\mizar.exe" --statusline-global --echo | "C:/Tools/pythonw.exe" -I -S "C:/tools/line.py" "C:/tools/data""#
        );
        let before_lines: Vec<&str> = HIS.lines().collect();
        let after_lines: Vec<&str> = after.lines().collect();
        assert_eq!(before_lines.len(), after_lines.len());
        let changed: Vec<usize> = (0..before_lines.len())
            .filter(|&i| before_lines[i] != after_lines[i])
            .collect();
        assert_eq!(changed, vec![4], "only the command line changes");
        assert!(is_installed(&after));
        assert!(!is_installed(HIS));
    }

    // B767: off gives the user's file back byte for byte
    #[test]
    fn b767_off_gives_the_file_back_byte_for_byte() {
        let after = install_text(HIS, EXE_WIN, true).unwrap();
        assert_eq!(remove_text(&after).unwrap(), HIS);
        // off when it is not on: nothing changes
        assert_eq!(remove_text(HIS).unwrap(), HIS);
    }

    // B767: on twice keeps the user's command once (no Mizar in front of Mizar); a moved Mizar is
    // pointed at the new program with the user's command kept
    #[test]
    fn b767_on_twice_and_a_moved_mizar_keep_the_users_command_once() {
        let once = install_text(HIS, EXE_WIN, true).unwrap();
        assert_eq!(install_text(&once, EXE_WIN, true).unwrap(), once);
        let moved = install_text(&once, r"D:\Mizar\mizar.exe", true).unwrap();
        let cmd = command_of(&moved).unwrap();
        assert_eq!(cmd.matches(GLOBAL_FLAG).count(), 1);
        assert!(cmd.starts_with(r#""D:\Mizar\mizar.exe" --statusline-global"#));
        assert_eq!(remove_text(&moved).unwrap(), HIS);
    }

    // B767: with no statusLine of the user's, Mizar's step stands alone (no echo: nothing printed)
    // and off removes it again, the file as it was
    #[test]
    fn b767_no_statusline_of_the_users_mizar_alone_and_off_removes_it() {
        let plain = "{\n  \"model\": \"opus\"\n}\n";
        let after = install_text(plain, "/Applications/Mizar.app/Contents/MacOS/Mizar", false).unwrap();
        assert_eq!(
            command_of(&after).unwrap(),
            "'/Applications/Mizar.app/Contents/MacOS/Mizar' --statusline-global"
        );
        assert!(parse_root(&after).unwrap()["model"] == "opus");
        assert_eq!(remove_text(&after).unwrap(), plain);
        // no file at all, and an empty object
        let fresh = install_text("", "/opt/mizar", false).unwrap();
        assert_eq!(
            command_of(&fresh).as_deref(),
            Some("'/opt/mizar' --statusline-global")
        );
        let empty = install_text("{}", "/opt/mizar", false).unwrap();
        assert_eq!(
            command_of(&empty).as_deref(),
            Some("'/opt/mizar' --statusline-global")
        );
        assert_eq!(command_of(&remove_text(&empty).unwrap()), None);
    }

    // B767: a command with its own pipe or list is fed whole (in parentheses), and comes back whole
    #[test]
    fn b767_a_compound_command_is_grouped_and_restored() {
        let orig = "jq -r .model.id | head -c 20 && echo ok";
        let cmd = wrap_command("/opt/mizar", Some(orig), false);
        assert_eq!(
            cmd,
            format!("'/opt/mizar' --statusline-global --echo | ( {orig} )")
        );
        assert_eq!(unwrap_command(&cmd).as_deref(), Some(orig));
        // a command that is itself in parentheses, with no list inside, keeps them
        let own = "( my-line )";
        assert_eq!(
            unwrap_command(&wrap_command("/opt/mizar", Some(own), false)).as_deref(),
            Some(own)
        );
        assert_eq!(
            named_exe(&wrap_command("/opt/it's/mizar", Some(orig), false)).as_deref(),
            Some("/opt/it's/mizar")
        );
        assert_eq!(
            named_exe(&wrap_command(EXE_WIN, None, true)).as_deref(),
            Some(EXE_WIN)
        );
    }

    // B767: a file that is not a settings object, or a statusLine that is not a command, is refused
    // with a reason and never rewritten
    #[test]
    fn b767_a_file_it_cannot_read_is_refused_untouched() {
        assert!(install_text("{ not json", EXE_WIN, true).is_err());
        assert!(install_text("[1]", EXE_WIN, true).is_err());
        assert!(install_text(r#"{"statusLine": {"type": "static"}}"#, EXE_WIN, true).is_err());
        assert!(remove_text("{ not json").is_err());
    }

    // B767: a file whose command's string occurs twice (the same text as another key) is still
    // edited right, through the whole-object form
    #[test]
    fn b767_a_command_text_that_occurs_twice_falls_back_to_a_full_write() {
        let text = r#"{"note":"my-line","statusLine":{"type":"command","command":"my-line"}}"#;
        let after = install_text(text, "/opt/mizar", false).unwrap();
        let root = parse_root(&after).unwrap();
        assert_eq!(root["note"], "my-line");
        assert_eq!(
            root["statusLine"]["command"],
            "'/opt/mizar' --statusline-global --echo | my-line"
        );
        let back = parse_root(&remove_text(&after).unwrap()).unwrap();
        assert_eq!(back["statusLine"]["command"], "my-line");
        assert_eq!(back["note"], "my-line");
    }

    // B767: the step stores the reading under the session Claude Code names, which is where the
    // per-spawn shim's reader looks
    #[test]
    fn b767_the_step_names_the_reading_by_claude_codes_session() {
        assert_eq!(
            crate::statusline_shim::payload_session_id(r#"{"session_id":"36c8bf03-aa","rate_limits":{}}"#)
                .as_deref(),
            Some("36c8bf03-aa")
        );
        assert_eq!(
            crate::statusline_shim::payload_session_id(r#"{"session_id":"../x"}"#),
            None
        );
        assert_eq!(crate::statusline_shim::payload_session_id("not json"), None);
    }

    // B767: a test build (the audit twin) never points the user's real Claude Code at itself
    #[test]
    fn b767_a_test_build_is_not_a_users_mizar() {
        if std::env::var_os("CLAUDE_CONFIG_DIR").is_some() {
            return;
        }
        assert!(is_test_build(Path::new(
            r"C:\src\mizar\src-tauri\target\audit\claude-launcher.exe"
        )));
        assert!(!is_test_build(Path::new(r"D:\Apps\Mizar\mizar.exe")));
    }
}
