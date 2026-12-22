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

/// B805: the switch as the user left it, kept in Mizar's own folder. "On" read from settings.json
/// alone is lost when another tool rewrites the statusLine without Mizar's step (2.12: another
/// tool's watchdog did); this file says the step belongs there and is put back.
fn wanted_path() -> Option<PathBuf> {
    crate::app_identity::state_dir().map(|d| d.join("statusline-global.on"))
}

fn wanted() -> bool {
    wanted_path().is_some_and(|p| p.exists())
}

fn set_wanted(on: bool) {
    let Some(path) = wanted_path() else { return };
    set_wanted_at(&path, on);
}

/// [`set_wanted`] on a given marker file.
fn set_wanted_at(path: &Path, on: bool) {
    let done = if on {
        crate::statusline_shim::write_atomically(path, "on\n").map_err(|e| e.to_string())
    } else {
        match std::fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    };
    if let Err(e) = done {
        log::warn!(
            "[statusline-global] could not keep the switch ({on}) in {}: {e}",
            path.display()
        );
    }
}

/// B805: what to do with the settings text when the user wants Mizar's step there: `None` = nothing
/// (it stands, or the user does not want it); `Some` = the text with the step put back in front of
/// whatever command stands now (or alone when there is none). Pure.
pub(crate) fn restore_text(
    text: &str,
    exe: &str,
    windows: bool,
    wanted: bool,
) -> Option<Result<String, String>> {
    if !wanted || is_installed(text) {
        return None;
    }
    Some(install_text(text, exe, windows))
}

/// B805: at most this many put-backs in a day; past it another tool keeps taking the step out, and
/// Mizar stops rewriting the user's file (a log line says so) rather than fight over it.
const RESTORES_PER_DAY: usize = 3;

/// B805: may Mizar put its step back now, given the times it already did? Records `now` when yes.
/// Pure over its arguments.
pub(crate) fn may_restore(done: &mut Vec<std::time::Instant>, now: std::time::Instant) -> bool {
    let day = std::time::Duration::from_secs(24 * 60 * 60);
    done.retain(|t| now.saturating_duration_since(*t) < day);
    if done.len() >= RESTORES_PER_DAY {
        return false;
    }
    done.push(now);
    true
}

static RESTORED: std::sync::Mutex<Vec<std::time::Instant>> = std::sync::Mutex::new(Vec::new());
static GAVE_UP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// B805: the user wants the step and settings.json has lost it: put it back (the file kept first),
/// and say in the log what stood there instead.
fn restore_if_stripped(path: &Path, exe: &Path) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    let Some(result) = restore_text(&text, &exe.to_string_lossy(), cfg!(windows), wanted()) else {
        return;
    };
    let after = match result {
        Ok(after) => after,
        Err(e) => return log::warn!("[statusline-global] the step is gone and cannot be put back: {e}"),
    };
    let allowed = RESTORED
        .lock()
        .map(|mut done| may_restore(&mut done, std::time::Instant::now()))
        .unwrap_or(false);
    if !allowed {
        if !GAVE_UP.swap(true, std::sync::atomic::Ordering::Relaxed) {
            if let Some(marker) = wanted_path() {
                give_up_at(&marker);
            }
        }
        return;
    }
    let stood = parse_root(&text)
        .ok()
        .and_then(|r| current_command(&r).ok().flatten())
        .unwrap_or_else(|| "(no statusLine)".into());
    match write_settings(path, &text, &after) {
        Ok(()) => log::warn!(
            "[statusline-global] settings.json was rewritten without Mizar's step (by another program); \
             put back in front of: {stood}"
        ),
        Err(e) => log::warn!("[statusline-global] could not put the step back: {e}"),
    }
}

/// B805 / B826: another program keeps taking the step out; Mizar leaves it as it is and forgets the
/// switch on disk too (the marker file), so the next start does not put it back up to three more
/// times. The switch in Settings (it reads settings.json: off now) turns it on again.
fn give_up_at(marker: &Path) {
    set_wanted_at(marker, false);
    log::warn!(
        "[statusline-global] another program keeps taking Mizar's step out of the status line \
         ({RESTORES_PER_DAY} put-backs today); left as it is, and the switch is off - Settings > \
         Interface turns it on again"
    );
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
    crate::statusline_shim::end_after(crate::statusline_shim::STEP_MAX);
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

/// A step older than this (s) hangs for good: one that runs ends itself after `STEP_MAX` (10 s).
#[cfg_attr(not(windows), allow(dead_code))]
const STUCK_AFTER_S: u64 = 60;

/// Is this the command line of a status line step (this one or the per-session one)? The flag must
/// be the first argument: a Mizar opened by a link may carry any text further on. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_step_command(cmd: &str) -> bool {
    let cmd = cmd.trim_start();
    let args = match cmd.strip_prefix('"') {
        Some(quoted) => quoted.split_once('"').map(|(_, rest)| rest),
        None => cmd.split_once(char::is_whitespace).map(|(_, rest)| rest),
    };
    args.and_then(|a| a.split_whitespace().next())
        .is_some_and(|first| first == GLOBAL_FLAG || first == crate::SHIM_FLAG)
}

/// B865: on Windows a shell ended in the middle of starting a pipe leaves the step created but never
/// resumed (its only thread suspended, 0 CPU, the parent gone): not one instruction of it runs, so no
/// limit of its own can end it - 42 of them in eleven days on the maintainer's machine. Mizar ends
/// them a minute after its start and once an hour.
#[cfg(windows)]
fn start_sweep() {
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(STUCK_AFTER_S));
        loop {
            let n = crate::perf::end_own(|cmd, age| age > STUCK_AFTER_S && is_step_command(cmd));
            if n > 0 {
                log::info!("[statusline-global] ended {n} status line step(s) that never ran");
            }
            std::thread::sleep(std::time::Duration::from_secs(3600));
        }
    });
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
    // B900: through a link (a settings.json kept in a dotfiles repository) and with its permissions
    crate::atomic_write::write_atomic(path, after)
        .map_err(|e| format!("Could not write {}: {e}", path.display()))
}

/// B900: the uninstaller runs `<exe> --before-uninstall`: a step left in Claude Code's settings would
/// name a program that is gone, and the user's own status line behind it would get no input. Only a step
/// that names THIS program goes (another build's stays), and the `mizar` command with it.
pub const UNINSTALL_FLAG: &str = "--before-uninstall";

pub fn before_uninstall() {
    let Ok(exe) = std::env::current_exe() else { return };
    // the switch itself stays kept (`wanted_path`): an uninstall before a newer version finds it on again
    let Some(path) = settings_path() else { return };
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    if names_this_program(&text, &exe) {
        if let Ok(after) = remove_text(&text) {
            let _ = write_settings(&path, &text, &after);
        }
    }
    crate::path_command::remove_if_mine(&exe);
}

/// Pure: does the status line in `text` run Mizar's step from `exe`?
fn names_this_program(text: &str, exe: &Path) -> bool {
    let norm = |p: &str| p.replace('\\', "/").to_lowercase();
    parse_root(text)
        .ok()
        .and_then(|r| current_command(&r).ok().flatten())
        .filter(|c| is_ours(c))
        .and_then(|c| named_exe(&c))
        .is_some_and(|named| norm(&named) == norm(&exe.to_string_lossy()))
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
    // B805: off is kept before the write, so the settings watch never puts back what the user took out
    if !on {
        set_wanted(false);
    }
    write_settings(&path, &before, &after)?;
    if on {
        set_wanted(true);
        GAVE_UP.store(false, std::sync::atomic::Ordering::Relaxed);
        if let Ok(mut done) = RESTORED.lock() {
            done.clear();
        }
    }
    Ok(())
}

/// At start: Mizar's step names a program that is gone (Mizar moved: an update, another build), so
/// Claude Code's line would lose its readings - point it at this Mizar. B805: the step the user wants
/// and another program took out is put back, and from then on a change of settings.json is watched
/// for the same. A test build leaves it all.
pub(crate) fn refresh() {
    #[cfg(windows)]
    start_sweep();
    let Some(path) = settings_path() else { return };
    let Ok(exe) = std::env::current_exe() else { return };
    if is_test_build(&exe) {
        return;
    }
    if let Ok(text) = std::fs::read_to_string(&path) {
        let command = parse_root(&text)
            .ok()
            .and_then(|r| current_command(&r).ok().flatten());
        match command {
            Some(c) if is_ours(&c) => {
                // B805: turned on before the switch was kept in Mizar's folder: keep it now
                if !wanted() {
                    set_wanted(true);
                }
                if !named_exe(&c).is_some_and(|p| Path::new(&p).exists()) {
                    match install_text(&text, &exe.to_string_lossy(), cfg!(windows)) {
                        Ok(after) => {
                            if let Err(e) = write_settings(&path, &text, &after) {
                                log::warn!(
                                    "[statusline-global] could not point the status line at this Mizar: {e}"
                                );
                            }
                        }
                        Err(e) => log::warn!("[statusline-global] {e}"),
                    }
                }
            }
            _ => restore_if_stripped(&path, &exe),
        }
    }
    watch_settings(path, exe);
}

/// B805: settings.json changed (another program, or the user by hand): put the step back if the
/// switch is on and the step is gone. Claude Code's folder is watched alone, not its subfolders.
fn watch_settings(path: PathBuf, exe: PathBuf) {
    let Some(dir) = path.parent().map(Path::to_path_buf) else {
        return;
    };
    let name = path.file_name().map(|n| n.to_os_string());
    let watched = crate::statusline_feed::watch_folder(
        "statusline-global-settings",
        &dir,
        notify::RecursiveMode::NonRecursive,
        std::time::Duration::from_secs(2),
        move |p| p.file_name().map(|n| n.to_os_string()) == name,
        move |_| {
            if wanted() {
                restore_if_stripped(&path, &exe);
            }
        },
    );
    if let Err(e) = watched {
        log::warn!(
            "[statusline-global] settings.json is not watched: {e}; the step is checked at each start"
        );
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
    /// B900: the uninstaller takes out only the step that names the program that goes.
    #[test]
    fn b900_only_this_programs_step_goes_at_the_uninstall() {
        let me = r"C:\mock\Mizar\mizar.exe";
        let text = super::install_text(
            r#"{"statusLine":{"type":"command","command":"my-line"}}"#,
            me,
            true,
        )
        .unwrap();
        let is = |t: &str, exe: &str| super::names_this_program(t, std::path::Path::new(exe));
        assert!(is(&text, r"c:\mock\mizar\mizar.exe"));
        assert!(!is(&text, r"C:\mock\other\mizar.exe"));
        assert!(!is(
            r#"{"statusLine":{"type":"command","command":"my-line"}}"#,
            me
        ));
        assert!(!is("", me));
    }

    use super::*;

    #[test]
    fn b865_a_step_is_known_by_its_first_argument() {
        assert!(is_step_command(r"D:\Mizar\mizar.exe --statusline-global --echo"));
        assert!(is_step_command(r#""D:\My Apps\mizar.exe" --statusline-shim abc"#));
        assert!(!is_step_command(r#""D:\My Apps\mizar.exe""#));
        assert!(!is_step_command(r"D:\Mizar\mizar.exe"));
        assert!(!is_step_command(
            r#""D:\Mizar\mizar.exe" "mizar://open" --statusline-global"#
        ));
        assert!(!is_step_command(r"D:\Mizar\mizar.exe --statusline-globally"));
        assert!(!is_step_command(""));
    }

    /// The real case: a process of this program created suspended and never resumed is ended, and
    /// one whose command line is not a step's is left alone.
    #[cfg(windows)]
    #[test]
    fn b865_a_step_that_never_ran_is_ended() {
        use std::os::windows::process::CommandExt;
        const CREATE_SUSPENDED: u32 = 0x4;
        let start = |args: &[&str]| {
            crate::silent_command(&std::env::current_exe().unwrap().to_string_lossy())
                .args(args)
                .creation_flags(CREATE_SUSPENDED)
                .spawn()
                .unwrap()
        };
        let tag = format!("b865-{}", std::process::id());
        let (mut step, mut other) = (start(&[GLOBAL_FLAG, &tag]), start(&["--list", &tag]));
        // too young: left; then picked by the flag alone (the tag keeps a parallel run's out)
        let young = crate::perf::end_own(|cmd, age| age > 60 && cmd.contains(&tag));
        let ended = crate::perf::end_own(|cmd, _| cmd.contains(&tag) && is_step_command(cmd));
        let left = other.try_wait().unwrap().is_none();
        other.kill().unwrap();
        other.wait().unwrap();
        let _ = step.kill();
        step.wait().unwrap();
        assert_eq!((young, ended, left), (0, 1, true));
    }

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

    // B805: another program rewrote the statusLine with its own command alone (2.12: a watchdog's
    // fresh wrap): with the switch on, Mizar's step goes back in front of what stands now, the
    // other program's new command kept whole; with the switch off nothing is touched
    #[test]
    fn b805_a_stripped_step_is_put_back_in_front_when_the_switch_is_on() {
        let wrapped = install_text(HIS, EXE_WIN, true).unwrap();
        let theirs = r#""C:/Python/pythonw.exe" -I -S "C:/vd/notice.py" "C:/vd/data""#;
        let stripped = replace_command_in_text(&wrapped, &command_of(&wrapped).unwrap(), theirs).unwrap();
        assert!(!is_installed(&stripped));

        let back = restore_text(&stripped, EXE_WIN, true, true).unwrap().unwrap();
        assert_eq!(
            command_of(&back).unwrap(),
            format!(r#""D:\Apps\Mizar\mizar.exe" --statusline-global --echo | {theirs}"#)
        );
        assert_eq!(parse_root(&back).unwrap()["statusLine"]["refreshInterval"], 30);
        assert_eq!(parse_root(&back).unwrap()["theme"], "dark");

        assert!(
            restore_text(&stripped, EXE_WIN, true, false).is_none(),
            "off: left alone"
        );
        assert!(
            restore_text(&back, EXE_WIN, true, true).is_none(),
            "standing: nothing to do"
        );
        // the statusLine removed altogether: the step stands alone again
        let none = restore_text("{\n  \"theme\": \"dark\"\n}\n", "/opt/mizar", false, true)
            .unwrap()
            .unwrap();
        assert_eq!(
            command_of(&none).as_deref(),
            Some("'/opt/mizar' --statusline-global")
        );
        // a file Mizar cannot read is refused, never rewritten
        assert!(restore_text("{ not json", EXE_WIN, true, true).unwrap().is_err());
    }

    // B805: a program that keeps taking the step out is not fought: three put-backs a day, then
    // none until the day has passed
    #[test]
    fn b805_put_backs_stop_after_three_in_a_day() {
        let t0 = std::time::Instant::now();
        let mut done = Vec::new();
        let min = std::time::Duration::from_secs(60);
        assert!(may_restore(&mut done, t0));
        assert!(may_restore(&mut done, t0 + min));
        assert!(may_restore(&mut done, t0 + 2 * min));
        assert!(!may_restore(&mut done, t0 + 3 * min));
        assert!(!may_restore(&mut done, t0 + 60 * min));
        let next_day = t0 + std::time::Duration::from_secs(24 * 60 * 60) + 3 * min;
        assert!(may_restore(&mut done, next_day));
    }

    // B826: the give-up was kept in memory only; the marker stayed, and every new start rewrote
    // settings.json up to three more times. Now the marker goes with the give-up.
    #[test]
    fn b826_a_give_up_survives_a_restart() {
        let dir = std::env::temp_dir().join(format!("lc-b826-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let marker = dir.join("statusline-global.on");
        set_wanted_at(&marker, true);
        assert!(marker.exists());
        give_up_at(&marker);
        assert!(!marker.exists(), "the switch is forgotten on disk");
        // the next start reads the marker: not wanted, so the stripped file is left as it is
        assert!(restore_text(HIS, EXE_WIN, true, marker.exists()).is_none());
        // and Settings' on writes it again
        set_wanted_at(&marker, true);
        assert!(restore_text(HIS, EXE_WIN, true, marker.exists()).is_some());
        let _ = std::fs::remove_dir_all(&dir);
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
