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

/// Anthropic's installer lines (claude.ai/install.*), as the screen shows them.
pub(crate) const WINDOWS_INSTALL: &str = "irm https://claude.ai/install.ps1 | iex";
pub(crate) const UNIX_INSTALL: &str = "curl -fsSL https://claude.ai/install.sh | bash";

/// The PowerShell the terminal runs: install, then say whether the binary is in `~/.local/bin`
/// (this window's PATH predates it).
pub(crate) fn windows_script() -> String {
    format!(
        "{WINDOWS_INSTALL}; $c = Join-Path $env:USERPROFILE '.local\\bin\\claude.exe'; \
         if (Test-Path $c) {{ Write-Host ''; Write-Host 'Done. You can close this window; Mizar asks you to sign in next.' }} \
         else {{ Write-Host ''; Write-Host 'Claude Code was not installed - see the messages above.' }}"
    )
}

/// The bash the terminal runs on macOS and Linux; it waits for Enter so the window keeps the result.
pub(crate) fn unix_script() -> String {
    format!(
        "{UNIX_INSTALL} && echo && \
         echo 'Done. You can close this window; Mizar asks you to sign in next.'; read -r -p 'Press Enter to close. ' _"
    )
}

/// B599: open a visible terminal that installs Claude Code with Anthropic's installer and signs in.
#[tauri::command]
pub(crate) async fn install_claude_code() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        log::info!("B599: opening a terminal with Claude Code's installer");
        crate::system_terminal::open(&crate::system_terminal::TerminalJob {
            windows: windows_script(),
            unix: unix_script(),
            file: "mizar-install-claude-code".into(),
            cwd: None,
        })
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
    }
}
