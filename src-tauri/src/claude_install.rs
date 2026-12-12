//! B599 (owner 2026-11-23: "when someone has no Claude Code, can't we run a script that installs it?
//! An Install button that opens a terminal, per platform, and installs it by itself").
//!
//! The "Claude Code not found" screen's Install button. It opens a VISIBLE terminal window that runs
//! Anthropic's official installer - the same line the screen offers to copy. One click, never on its own:
//! it runs a script from the internet, so the person sees every line of it. Nothing is hidden and
//! nothing is elevated. The screen re-checks on its own and closes once the binary answers
//! (`path.rs` finds the native installer's `~/.local/bin` without a PATH change).
//!
//! A Linux with no terminal this knows gets an error; the screen keeps its Copy button.
//!
//! B848 (the Windows Sandbox walk 12.12): the window used to go on into `claude auth login`. Mizar's
//! own sign-in window (its Sign in button) opens the moment Claude Code answers, so two sign-ins ran
//! at once and the terminal covered Mizar's. The window now only installs; the sign-in is Mizar's.

use std::path::PathBuf;

/// Anthropic's installer lines (claude.ai/install.*), as the screen shows them.
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
pub(crate) const WINDOWS_INSTALL: &str = "irm https://claude.ai/install.ps1 | iex";
#[cfg_attr(windows, allow(dead_code))] // used on macOS and Linux; its test runs everywhere
pub(crate) const UNIX_INSTALL: &str = "curl -fsSL https://claude.ai/install.sh | bash";

/// The PowerShell the terminal runs: install, then say whether the binary is in `~/.local/bin`
/// (this window's PATH predates it).
#[cfg_attr(not(windows), allow(dead_code))] // used on Windows only
pub(crate) fn windows_script() -> String {
    format!(
        "{WINDOWS_INSTALL}; $c = Join-Path $env:USERPROFILE '.local\\bin\\claude.exe'; \
         if (Test-Path $c) {{ Write-Host ''; Write-Host 'Done. You can close this window; Mizar asks you to sign in next.' }} \
         else {{ Write-Host ''; Write-Host 'Claude Code was not installed - see the messages above.' }}"
    )
}

/// The bash the terminal runs on macOS and Linux; it waits for Enter so the window keeps the result.
#[cfg_attr(windows, allow(dead_code))] // used on macOS and Linux; its test runs everywhere
pub(crate) fn unix_script() -> String {
    format!(
        "{UNIX_INSTALL} && echo && \
         echo 'Done. You can close this window; Mizar asks you to sign in next.'; read -r -p 'Press Enter to close. ' _"
    )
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
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn on_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

#[cfg(windows)]
fn open_terminal() -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    let script = windows_script();
    let run = |flags: u32| {
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args(["-NoExit", "-NoProfile", "-Command", &script]);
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
fn open_terminal() -> Result<(), String> {
    // A `.command` file opened in Terminal: no Apple Events permission is asked, unlike osascript.
    let file = std::env::temp_dir().join("mizar-install-claude-code.command");
    write_script(&file, &format!("#!/bin/bash\n{}\n", unix_script()))?;
    let mut cmd = std::process::Command::new("open");
    cmd.args(["-a", "Terminal"]).arg(&file);
    crate::sessions::spawn_plan::scrub_child_env(&mut cmd);
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("could not open Terminal: {e}"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_terminal() -> Result<(), String> {
    let (program, args) = linux_argv(&on_path, &unix_script())
        .ok_or_else(|| "no terminal found (tried x-terminal-emulator, gnome-terminal, konsole, xfce4-terminal, kitty, alacritty, xterm)".to_string())?;
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    crate::sessions::spawn_plan::scrub_child_env(&mut cmd);
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("could not open a terminal: {e}"))
}

#[cfg(target_os = "macos")]
fn write_script(file: &std::path::Path, body: &str) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(file, body).map_err(|e| format!("could not write {}: {e}", file.display()))?;
    std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755))
        .map_err(|e| format!("could not make {} runnable: {e}", file.display()))
}

/// B599: open a visible terminal that installs Claude Code with Anthropic's installer and signs in.
#[tauri::command]
pub(crate) async fn install_claude_code() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        log::info!("B599: opening a terminal with Claude Code's installer");
        open_terminal()
    })
    .await
    .map_err(|e| format!("install_claude_code: task join failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    // B599: the window runs exactly the installer line the screen shows. B848: and no sign-in of its
    // own - Mizar's sign-in window takes over once Claude Code answers.
    #[test]
    fn b599_each_platform_runs_the_official_installer_and_leaves_the_sign_in_to_mizar() {
        let w = windows_script();
        assert!(w.starts_with("irm https://claude.ai/install.ps1 | iex;"));
        assert!(!w.contains("auth login"));
        assert!(w.contains("Mizar asks you to sign in next"));
        let u = unix_script();
        assert!(u.starts_with("curl -fsSL https://claude.ai/install.sh | bash &&"));
        assert!(!u.contains("auth login"));
        // Linux: the first terminal found, the script after its run flag; none found -> None.
        let only_konsole = |n: &str| (n == "konsole").then(|| PathBuf::from("/usr/bin/konsole"));
        let (p, args) = linux_argv(&only_konsole, "x").expect("konsole");
        assert_eq!(p, PathBuf::from("/usr/bin/konsole"));
        assert_eq!(args, vec!["-e", "bash", "-c", "x"]);
        assert!(linux_argv(&|_: &str| None, "x").is_none());
    }
}
