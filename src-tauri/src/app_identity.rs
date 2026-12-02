//! B340: which launcher identity this binary is, and the state that is keyed by it.
//!
//! Tauri keys the app's own folders by identifier (`<base>/<identifier>`), but the launcher also
//! keeps state OUTSIDE them, under the home folder: statusline readings, the quota cache, captures,
//! perf snapshots, the tmux config and env files, attach scripts, the rebuild quarantine - and the
//! tmux socket its sessions live on. The QA audit twin (`<identifier>-audit`,
//! `e2e/audit-build.json`) shared all of that with the main copy: its gauges read the main copy's
//! readings and its HUD listed the main copy's sessions. This module owns the rule:
//!
//! * the shipped identity (and the pre-B279 one) keeps EXACTLY today's names, `~/.claude-launcher`
//!   and the socket `claude-launcher` - nothing to migrate for an installed copy;
//! * the audit twin of either gets `-audit`: `~/.claude-launcher-audit`, socket
//!   `claude-launcher-audit`;
//! * any other identifier (a fork, a second instance built with its own `-c` identifier) gets
//!   `-<identifier>`, sanitised to a file-name-safe form.
//!
//! The identifier comes from the build (`build.rs` exports it as `COORBIT_IDENTIFIER`), not from
//! an `AppHandle`: the statusline shim runs as `<exe> --statusline-shim <uuid>` before Tauri boots
//! and must write where its own app reads.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use crate::identifier_migration::{AUDIT_SUFFIX, NEW_IDENTIFIER, OLD_IDENTIFIER, PREV_IDENTIFIER};

/// The identifier this binary was built with (`build.rs`: `tauri.conf.json`, the platform file,
/// then the CLI's `-c` override).
pub(crate) const IDENTIFIER: &str = env!("COORBIT_IDENTIFIER");

/// The shared name of the home folder and the tmux socket, before the identity's suffix.
const BASE_NAME: &str = "claude-launcher";

/// What the identity adds to `claude-launcher` (see the module doc).
pub(crate) fn instance_suffix(identifier: &str) -> String {
    // B590: every shipped identifier shares the one home folder and tmux socket
    if identifier == NEW_IDENTIFIER || identifier == PREV_IDENTIFIER || identifier == OLD_IDENTIFIER {
        return String::new();
    }
    let audit_of = |base: &str| identifier.strip_prefix(base) == Some(AUDIT_SUFFIX);
    if audit_of(NEW_IDENTIFIER) || audit_of(PREV_IDENTIFIER) || audit_of(OLD_IDENTIFIER) {
        return AUDIT_SUFFIX.to_string();
    }
    let safe: String = identifier
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .take(96)
        .collect();
    format!("-{safe}")
}

/// The launcher's home-folder state directory for `identifier`, under `home`.
pub(crate) fn state_dir_in(home: &Path, identifier: &str) -> PathBuf {
    home.join(format!(".{BASE_NAME}{}", instance_suffix(identifier)))
}

/// The tmux socket (`-L`) the sessions of `identifier` live on.
pub(crate) fn tmux_socket_for(identifier: &str) -> String {
    format!("{BASE_NAME}{}", instance_suffix(identifier))
}

/// The identifier Tauri's generated context carries, adopted by `run()` before anything reads
/// state. The statusline shim never sets it (it runs before Tauri boots) and uses `IDENTIFIER`.
static RUNTIME_IDENTIFIER: OnceLock<String> = OnceLock::new();

/// `run()`, first thing after `generate_context!`: the app itself follows the identifier Tauri
/// keys its own folders by. Both come from the same config, so for every real build this changes
/// nothing; should they ever differ (a build bug), the app still never reads or writes another
/// identity's state - e.g. a twin whose build-time identifier came out as the shipped one.
pub(crate) fn adopt_runtime_identifier(identifier: &str) {
    let _ = RUNTIME_IDENTIFIER.set(identifier.to_string());
}

/// The identifier the in-app state follows: the runtime one once adopted, else the build's.
fn effective_identifier<'a>(build: &'a str, runtime: Option<&'a str>) -> &'a str {
    runtime.unwrap_or(build)
}

fn current_identifier() -> &'static str {
    effective_identifier(IDENTIFIER, RUNTIME_IDENTIFIER.get().map(String::as_str))
}

/// B789: the shipped Mizar (not the audit twin or another identity).
pub(crate) fn is_shipped() -> bool {
    instance_suffix(current_identifier()).is_empty()
}

/// This identity's state directory: `~/.claude-launcher` for the shipped identity.
pub(crate) fn state_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| state_dir_in(&h, current_identifier()))
}

/// This identity's tmux socket: `claude-launcher` for the shipped identity.
pub(crate) fn tmux_socket() -> String {
    tmux_socket_for(current_identifier())
}

/// The build-time identifier against the one Tauri's generated context carries; they come from the
/// same config, so a difference is a build bug worth a line in the log. The app follows the runtime
/// one; the statusline shim (no Tauri context) the build's, so readings may then go astray.
pub(crate) fn mismatch_warning(runtime_identifier: &str) -> Option<String> {
    (runtime_identifier != IDENTIFIER).then(|| {
        format!(
            "app identity: built as {IDENTIFIER} but the app config says {runtime_identifier}; \
             the app's home-folder state and tmux socket follow {runtime_identifier}, the \
             statusline shim's readings follow {IDENTIFIER} - rebuild"
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "/mock/home";

    #[test]
    fn the_shipped_identity_keeps_todays_folder_and_socket() {
        assert_eq!(
            state_dir_in(Path::new(HOME), NEW_IDENTIFIER),
            Path::new(HOME).join(".claude-launcher")
        );
        assert_eq!(tmux_socket_for(NEW_IDENTIFIER), "claude-launcher");
        // The pre-B279 identity used the same names.
        assert_eq!(
            state_dir_in(Path::new(HOME), OLD_IDENTIFIER),
            Path::new(HOME).join(".claude-launcher")
        );
        assert_eq!(tmux_socket_for(OLD_IDENTIFIER), "claude-launcher");
    }

    #[test]
    fn the_audit_twin_gets_its_own_folder_and_socket() {
        let audit = format!("{NEW_IDENTIFIER}{AUDIT_SUFFIX}");
        assert_eq!(
            state_dir_in(Path::new(HOME), &audit),
            Path::new(HOME).join(".claude-launcher-audit")
        );
        assert_eq!(tmux_socket_for(&audit), "claude-launcher-audit");
        let old_audit = format!("{OLD_IDENTIFIER}{AUDIT_SUFFIX}");
        assert_eq!(tmux_socket_for(&old_audit), "claude-launcher-audit");
    }

    #[test]
    fn any_other_identifier_is_kept_apart_under_a_safe_name() {
        assert_eq!(
            tmux_socket_for("com.example.claude-launcher-2"),
            "claude-launcher-com.example.claude-launcher-2"
        );
        assert_eq!(
            state_dir_in(Path::new(HOME), "com.example.x/../y z"),
            Path::new(HOME).join(".claude-launcher-com.example.x_.._y_z")
        );
        // A near miss of the audit suffix is not the audit twin.
        assert_ne!(
            instance_suffix(&format!("{NEW_IDENTIFIER}{AUDIT_SUFFIX}2")),
            AUDIT_SUFFIX
        );
    }

    #[test]
    fn this_build_reads_its_identifier_from_the_config() {
        // `cargo test` builds without `-c`, so it is the shipped identity, and the current-identity
        // helpers resolve to today's names.
        assert_eq!(IDENTIFIER, NEW_IDENTIFIER);
        assert_eq!(tmux_socket(), "claude-launcher");
        if let Some(dir) = state_dir() {
            assert!(dir.ends_with(".claude-launcher"));
        }
        assert_eq!(mismatch_warning(NEW_IDENTIFIER), None);
        // The app follows the runtime identifier once adopted; the shim (never adopts) the build's.
        let twin = format!("{NEW_IDENTIFIER}{AUDIT_SUFFIX}");
        assert_eq!(effective_identifier(NEW_IDENTIFIER, Some(&twin)), twin);
        assert_eq!(effective_identifier(NEW_IDENTIFIER, None), NEW_IDENTIFIER);
        assert!(mismatch_warning("com.example.other").is_some());
    }
}
