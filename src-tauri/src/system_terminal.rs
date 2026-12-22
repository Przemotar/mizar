//! The user's own terminal, opened by Mizar with one command in it: Claude Code's installer (B599) and
//! a session of a pane (B909). A VISIBLE window, one per click, nothing elevated.
//!
//! B909: the pane menu's Terminal opens the session as Claude Code itself, in a real terminal. The
//! terminal runs `claude attach <job>`, so Claude Code lets the pane go exactly as it does for a phone
//! or `claude agents` (B610): the pane follows the session live, and a message sent there takes it back.

use std::path::{Path, PathBuf};

/// What a terminal runs: PowerShell's words on Windows, bash's on macOS and Linux.
pub(crate) struct TerminalJob {
    #[cfg_attr(not(windows), allow(dead_code))]
    pub windows: String,
    #[cfg_attr(windows, allow(dead_code))]
    pub unix: String,
    /// macOS: the name of the `.command` file the script is written to (plain characters only).
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub file: String,
    pub cwd: Option<PathBuf>,
}

/// Linux terminals, in the order tried, with the flag that runs a command after it.
#[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))] // Linux only; tested everywhere
const LINUX_TERMINALS: [(&str, &[&str]); 7] = [
    ("x-terminal-emulator", &["-e"]),
    ("gnome-terminal", &["--"]),
    ("konsole", &["-e"]),
    ("xfce4-terminal", &["-x"]),
    ("kitty", &[]),
    ("alacritty", &["-e"]),
    ("xterm", &["-e"]),
];

/// The first known Linux terminal `exists` finds, as the argv that runs `bash -c <script>` in it.
#[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))] // Linux only; tested everywhere
pub(crate) fn linux_argv(
    exists: &dyn Fn(&str) -> Option<PathBuf>,
    script: &str,
) -> Option<(PathBuf, Vec<String>)> {
    LINUX_TERMINALS.iter().find_map(|(name, flags)| {
        let program = exists(name)?;
        let mut args: Vec<String> = flags.iter().map(|f| f.to_string()).collect();
        args.extend(["bash".to_string(), "-c".to_string(), script.to_string()]);
        Some((program, args))
    })
}

/// `name` on PATH, if it is there.
#[cfg(all(unix, not(target_os = "macos")))]
fn on_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

#[cfg(windows)]
pub(crate) fn open(job: &TerminalJob) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    let run = |flags: u32| {
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args(["-NoExit", "-NoProfile", "-Command", &job.windows]);
        if let Some(dir) = &job.cwd {
            cmd.current_dir(dir);
        }
        crate::sessions::spawn_plan::scrub_child_env(&mut cmd);
        cmd.creation_flags(flags).spawn()
    };
    // Out of the app's job (it would close with the app) when the job allows it, else inside it.
    let free = CREATE_NEW_CONSOLE
        | crate::host_client::CREATE_NEW_PROCESS_GROUP
        | crate::host_client::CREATE_BREAKAWAY_FROM_JOB;
    run(free)
        .or_else(|_| run(CREATE_NEW_CONSOLE | crate::host_client::CREATE_NEW_PROCESS_GROUP))
        .map(|_| ())
        .map_err(|e| format!("could not open PowerShell: {e}"))
}

#[cfg(target_os = "macos")]
pub(crate) fn open(job: &TerminalJob) -> Result<(), String> {
    // A `.command` file opened in Terminal: no Apple Events permission is asked, unlike osascript.
    let file = std::env::temp_dir().join(format!("{}.command", job.file));
    let cd = job.cwd.as_deref().map(cd_line).unwrap_or_default();
    write_script(&file, &format!("#!/bin/bash\n{cd}{}\n", job.unix))?;
    let mut cmd = std::process::Command::new("open");
    cmd.args(["-a", "Terminal"]).arg(&file);
    crate::sessions::spawn_plan::scrub_child_env(&mut cmd);
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("could not open Terminal: {e}"))
}

#[cfg(all(unix, not(target_os = "macos")))]
pub(crate) fn open(job: &TerminalJob) -> Result<(), String> {
    let cd = job.cwd.as_deref().map(cd_line).unwrap_or_default();
    let (program, args) = linux_argv(&on_path, &format!("{cd}{}", job.unix))
        .ok_or_else(|| "no terminal found (tried x-terminal-emulator, gnome-terminal, konsole, xfce4-terminal, kitty, alacritty, xterm)".to_string())?;
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    crate::sessions::spawn_plan::scrub_child_env(&mut cmd);
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("could not open a terminal: {e}"))
}

#[cfg(target_os = "macos")]
fn write_script(file: &Path, body: &str) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(file, body).map_err(|e| format!("could not write {}: {e}", file.display()))?;
    std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755))
        .map_err(|e| format!("could not make {} runnable: {e}", file.display()))
}

/// A word in single quotes for a POSIX shell.
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// A word in single quotes for PowerShell, which also ends one at a typographic quote.
fn ps_quote(s: &str) -> String {
    let mut doubled = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}') {
            doubled.push(c);
        }
        doubled.push(c);
    }
    format!("'{doubled}'")
}

#[cfg_attr(windows, allow(dead_code))] // macOS and Linux; tested everywhere
fn cd_line(dir: &Path) -> String {
    format!("cd {} || exit 1\n", sh_quote(&dir.to_string_lossy()))
}

/// The terminal of a session Claude Code runs in its background. The shell stays after the attach
/// ends (Mizar took the session back, or the user left it), so the window never closes on them.
fn session_job(claude: &Path, job: &str, cwd: Option<PathBuf>) -> TerminalJob {
    let claude = claude.to_string_lossy();
    TerminalJob {
        windows: format!("& {} attach {job}", ps_quote(&claude)),
        unix: format!(
            "{} attach {job}\nexec \"${{SHELL:-/bin/bash}}\" -i",
            sh_quote(&claude)
        ),
        file: format!("mizar-session-{job}"),
        cwd,
    }
}

/// B909: open the session in the user's terminal. `false`: Claude Code does not run it in its
/// background, so nothing can attach to it and the caller shows Mizar's own window of its terminal.
#[tauri::command]
pub(crate) async fn open_session_in_terminal(uuid: String, working_dir: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // the id is checked there: letters, digits and dashes only
        let Some(job) = crate::occupancy::cc_background_job(&uuid) else {
            return Ok(false);
        };
        let claude = crate::path::resolve_claude_path()?;
        let cwd = Some(PathBuf::from(working_dir)).filter(|d| d.is_dir());
        log::info!("B909: opening session {uuid} in the user's terminal (claude attach {job})");
        open(&session_job(&claude, &job, cwd)).map(|()| true)
    })
    .await
    .map_err(|e| format!("open_session_in_terminal: task join failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_takes_the_first_terminal_found() {
        let only_konsole = |n: &str| (n == "konsole").then(|| PathBuf::from("/usr/bin/konsole"));
        let (p, args) = linux_argv(&only_konsole, "x").expect("konsole");
        assert_eq!(p, PathBuf::from("/usr/bin/konsole"));
        assert_eq!(args, vec!["-e", "bash", "-c", "x"]);
        assert!(linux_argv(&|_: &str| None, "x").is_none());
    }

    // B909 (D0091): the terminal attaches - never `--resume`, a second writer on the session.
    #[test]
    fn b909_the_terminal_attaches_to_the_session_and_stays_open_after_it() {
        let j = session_job(Path::new("/opt/o'neil/claude"), "9ef94d9e", None);
        assert_eq!(j.windows, "& '/opt/o''neil/claude' attach 9ef94d9e");
        assert_eq!(
            j.unix,
            "'/opt/o'\\''neil/claude' attach 9ef94d9e\nexec \"${SHELL:-/bin/bash}\" -i"
        );
        assert_eq!(j.file, "mizar-session-9ef94d9e");
        assert_eq!(ps_quote("a\u{2019}b"), "'a\u{2019}\u{2019}b'");
        assert_eq!(cd_line(Path::new("/a b/$x")), "cd '/a b/$x' || exit 1\n");
    }
}
