//! B627 (T3 plan, his word 2026-11-24): Settings > Updates says "Claude Code x.y available" and runs
//! Claude Code's own `claude update` on a click (DESIGN 3b: Claude Code's own commands, never an
//! installer of Mizar's).
//!
//! The newest version comes from the file Claude Code's native updater reads: its release bucket's
//! `latest` / `stable` (the channel is `autoUpdatesChannel` in Claude Code's settings, `latest` by
//! default). One request, only when the section is opened or Check is pressed; the host and its
//! one path are on net_allow.rs's list.

use std::time::Duration;

const RELEASES: &str = "https://storage.googleapis.com/claude-code-dist-86c565f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases";

/// How long `claude update` may run (it downloads the whole binary) before it is given up on.
const UPDATE_TIME_LIMIT: Duration = Duration::from_secs(600);

/// The release file of a channel.
pub(crate) fn release_url(channel: &str) -> String {
    format!("{RELEASES}/{channel}")
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
pub struct CcUpdateInfo {
    /// The installed version (`claude --version`), None when it could not be read.
    pub installed: Option<String>,
    /// `latest` or `stable`, as Claude Code's settings pick it.
    pub channel: String,
    /// The channel's newest version, None when it could not be read.
    pub available: Option<String>,
    /// Why `installed` or `available` is missing, in a few words.
    pub error: Option<String>,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
pub struct CcUpdateRun {
    pub ok: bool,
    /// The last lines `claude update` printed (colour codes removed).
    pub summary: String,
    /// `claude --version` after the run.
    pub installed: Option<String>,
}

/// The channel named in Claude Code's settings text; anything but `stable` is `latest`.
pub(crate) fn channel_from_settings(text: Option<&str>) -> String {
    let v: Option<serde_json::Value> = text.and_then(|t| serde_json::from_str(t).ok());
    match v
        .as_ref()
        .and_then(|v| v.get("autoUpdatesChannel"))
        .and_then(|c| c.as_str())
    {
        Some("stable") => "stable".into(),
        _ => "latest".into(),
    }
}

/// A version number as the release file or `claude --version` gives it ("2.1.332", "2.1.332 (Claude
/// Code)"); None for anything that is not dotted digits.
pub(crate) fn parse_version(text: &str) -> Option<String> {
    let first = text.split_whitespace().next()?;
    let ok = first.split('.').count() >= 2
        && first
            .split('.')
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()));
    ok.then(|| first.to_string())
}

/// The last few non-empty lines of `claude update`'s output, colour codes removed.
pub(crate) fn summary_of(output: &str) -> String {
    let clean = crate::pty_transcript::strip_ansi(output).replace('\r', "");
    let lines: Vec<&str> = clean.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    lines[lines.len().saturating_sub(3)..].join("\n")
}

fn read_channel() -> String {
    let text =
        crate::model::cc_user_dir().and_then(|d| std::fs::read_to_string(d.join("settings.json")).ok());
    channel_from_settings(text.as_deref())
}

fn installed_version() -> Result<String, String> {
    let raw = crate::diagnostics::claude_version_blocking()?;
    parse_version(&raw).ok_or_else(|| format!("claude --version said {raw:?}"))
}

fn check_blocking() -> CcUpdateInfo {
    let channel = read_channel();
    let mut errors = Vec::new();
    let installed = installed_version().map_err(|e| errors.push(e)).ok();
    let available = crate::net_allow::get_text(&release_url(&channel))
        .and_then(|t| parse_version(t.trim()).ok_or_else(|| "the release file held no version".to_string()))
        .map_err(|e| errors.push(format!("the newest version could not be read: {e}")))
        .ok();
    CcUpdateInfo {
        installed,
        channel,
        available,
        error: (!errors.is_empty()).then(|| errors.join("; ")),
    }
}

/// The installed and the newest Claude Code version. A subprocess and the network: off the main thread.
#[tauri::command]
pub async fn cc_update_check() -> CcUpdateInfo {
    tauri::async_runtime::spawn_blocking(check_blocking)
        .await
        .unwrap_or_else(|e| CcUpdateInfo {
            installed: None,
            channel: "latest".into(),
            available: None,
            error: Some(format!("the check did not finish: {e}")),
        })
}

fn run_blocking() -> Result<CcUpdateRun, String> {
    let path = crate::path::resolve_claude_path()?;
    let mut cmd = crate::silent_command(&path.to_string_lossy());
    cmd.arg("update");
    crate::sessions::spawn_plan::scrub_child_env(&mut cmd);
    let out = crate::diagnostics::output_within(cmd, UPDATE_TIME_LIMIT).map_err(|e| match e {
        crate::diagnostics::RunFail::Spawn(e) => format!("could not run claude update: {e}"),
        crate::diagnostics::RunFail::TimedOut => {
            "claude update ran for 10 minutes without finishing".to_string()
        }
    })?;
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    Ok(CcUpdateRun {
        ok: out.status.success(),
        summary: summary_of(&text),
        installed: installed_version().ok(),
    })
}

/// Runs `claude update` hidden and reports what it said and the version after it.
#[tauri::command]
pub async fn cc_update_run() -> Result<CcUpdateRun, String> {
    tauri::async_runtime::spawn_blocking(run_blocking)
        .await
        .map_err(|e| format!("claude update did not finish: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b627_the_channel_is_claude_codes_own_setting() {
        assert_eq!(channel_from_settings(None), "latest");
        assert_eq!(channel_from_settings(Some("{}")), "latest");
        assert_eq!(
            channel_from_settings(Some(r#"{"autoUpdatesChannel":"stable"}"#)),
            "stable"
        );
        assert_eq!(
            channel_from_settings(Some(r#"{"autoUpdatesChannel":"latest"}"#)),
            "latest"
        );
        assert_eq!(channel_from_settings(Some("not json")), "latest");
        assert!(release_url("stable").ends_with("/claude-code-releases/stable"));
    }

    #[test]
    fn b627_a_version_is_dotted_digits_or_nothing() {
        assert_eq!(parse_version("2.1.332 (Claude Code)").as_deref(), Some("2.1.332"));
        assert_eq!(parse_version("2.1.333\n").as_deref(), Some("2.1.333"));
        assert_eq!(parse_version("<html>error</html>"), None);
        assert_eq!(parse_version(""), None);
        assert_eq!(parse_version("2..1"), None);
    }

    #[test]
    fn b627_the_summary_is_the_last_lines_without_colour() {
        let out = "Current version: 2.1.331\r\nChecking for updates...\n\n\u{1b}[32mSuccessfully updated from 2.1.331 to 2.1.332\u{1b}[39m\n";
        assert_eq!(
            summary_of(out),
            "Current version: 2.1.331\nChecking for updates...\nSuccessfully updated from 2.1.331 to 2.1.332"
        );
        assert_eq!(summary_of(""), "");
    }
}
