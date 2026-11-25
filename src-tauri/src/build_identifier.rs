//! B340: the app identifier a build gets, resolved the way `tauri_build::try_build` resolves the
//! config: `tauri.conf.json`, then the platform file (`tauri.<platform>.conf.json`), then
//! `TAURI_CONFIG` (the JSON the CLI passes for `-c`, e.g. `e2e/audit-build.json`). Each later layer
//! is a JSON merge patch, so a top-level `identifier` in it wins.
//!
//! `build.rs` includes this file (`#[path]`) and exports the result as `COORBIT_IDENTIFIER`; the
//! crate compiles it for its tests only. Pure: the caller reads the files and the environment.

/// The `identifier` of one config layer, if it names one.
fn identifier_in(text: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    value.get("identifier")?.as_str().map(str::to_string)
}

/// The identifier the build gets from the base config, the platform file and `TAURI_CONFIG`.
/// `None` only when the base config names none (Tauri's own build fails then too).
pub fn resolve_identifier(base: &str, platform: Option<&str>, tauri_config: Option<&str>) -> Option<String> {
    let mut identifier = identifier_in(base)?;
    for layer in [platform, tauri_config].into_iter().flatten() {
        if let Some(id) = identifier_in(layer) {
            identifier = id;
        }
    }
    Some(identifier)
}

/// The platform config file Tauri merges for a target OS (`CARGO_CFG_TARGET_OS`).
pub fn platform_file(target_os: &str) -> Option<&'static str> {
    match target_os {
        "macos" => Some("tauri.macos.conf.json"),
        "windows" => Some("tauri.windows.conf.json"),
        "linux" => Some("tauri.linux.conf.json"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = r#"{"productName":"P","identifier":"com.example.app","app":{}}"#;

    #[test]
    fn the_base_config_alone_names_the_identifier() {
        assert_eq!(
            resolve_identifier(BASE, None, None).as_deref(),
            Some("com.example.app")
        );
        assert_eq!(resolve_identifier(r#"{"app":{}}"#, None, None), None);
    }

    #[test]
    fn a_platform_file_without_an_identifier_changes_nothing() {
        let mac = r#"{"app":{"windows":[{"label":"main"}]}}"#;
        assert_eq!(
            resolve_identifier(BASE, Some(mac), None).as_deref(),
            Some("com.example.app")
        );
        let renamed = r#"{"identifier":"com.example.mac"}"#;
        assert_eq!(
            resolve_identifier(BASE, Some(renamed), None).as_deref(),
            Some("com.example.mac")
        );
    }

    #[test]
    fn the_cli_override_with_the_audit_identifier_wins() {
        // The shape of e2e/audit-build.json.
        let audit =
            r#"{"identifier":"com.example.app-audit","productName":"P Audit","mainBinaryName":"p-audit"}"#;
        let mac = r#"{"app":{}}"#;
        assert_eq!(
            resolve_identifier(BASE, Some(mac), Some(audit)).as_deref(),
            Some("com.example.app-audit")
        );
        // An override that names no identifier (e.g. the release config) keeps the base one.
        let release = r#"{"bundle":{"createUpdaterArtifacts":true}}"#;
        assert_eq!(
            resolve_identifier(BASE, Some(mac), Some(release)).as_deref(),
            Some("com.example.app")
        );
    }

    #[test]
    fn the_repo_config_and_the_audit_override_resolve_as_the_rule_expects() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let base = std::fs::read_to_string(dir.join("tauri.conf.json")).unwrap();
        let audit = std::fs::read_to_string(dir.join("..").join("e2e").join("audit-build.json")).unwrap();
        let shipped = crate::identifier_migration::NEW_IDENTIFIER;
        for os in ["macos", "windows", "linux"] {
            let platform = platform_file(os).and_then(|f| std::fs::read_to_string(dir.join(f)).ok());
            assert_eq!(
                resolve_identifier(&base, platform.as_deref(), None).as_deref(),
                Some(shipped),
                "{os}"
            );
            let twin = resolve_identifier(&base, platform.as_deref(), Some(&audit)).unwrap();
            assert_eq!(
                crate::app_identity::tmux_socket_for(&twin),
                "claude-launcher-audit"
            );
        }
    }
}
