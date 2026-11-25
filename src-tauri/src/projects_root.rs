// T1843 - the PROJECTS ROOT: the folder relative project paths resolve against (T1862: no longer a
// project registry; a legacy one is imported once).
//
// A per-identity setting in this identity's app-config folder (`projects-root.txt`), edited in
// Settings > New sessions > Projects root. Not the machine-global `~/.lab/repo-root`: a second
// install with its own identifier showed the first install's projects and sessions.
//
// One-time migration: only the SHIPPED identity (`DEFAULT_IDENTIFIER`) imports the legacy file.
// The setting is written even when empty, so a cleared setting is not re-imported.
//
// Lookup order for a legacy registry root at its import (`path::find_repo_root`): the cwd's own
// checkout, `CLAUDE_LAUNCHER_REPO_ROOT`, this setting, then an exe-dir walk-up.

use std::path::{Path, PathBuf};
use std::sync::RwLock;

/// The identifier in `tauri.conf.json`. Only this identity may import the legacy pointer.
pub(crate) const DEFAULT_IDENTIFIER: &str = crate::identifier_migration::NEW_IDENTIFIER;
const SETTING_FILE: &str = "projects-root.txt";

static PROJECTS_ROOT: RwLock<Option<PathBuf>> = RwLock::new(None);

/// The configured projects root of THIS identity, if any.
pub(crate) fn projects_root() -> Option<PathBuf> {
    PROJECTS_ROOT.read().ok().and_then(|g| g.clone())
}

fn set_current(value: Option<PathBuf>) {
    if let Ok(mut g) = PROJECTS_ROOT.write() {
        *g = value;
    }
}

/// `""` / whitespace = no root; anything else is a path.
pub(crate) fn parse_setting(body: &str) -> Option<PathBuf> {
    let t = body.trim();
    (!t.is_empty()).then(|| PathBuf::from(t))
}

/// What to load at start-up, given this identity's setting file (None = never written) and the
/// legacy pointer's contents. Returns (the root, whether to write the setting now).
pub(crate) fn resolve_at_startup(
    setting: Option<&str>,
    identifier: &str,
    legacy: Option<&str>,
) -> (Option<PathBuf>, bool) {
    if let Some(body) = setting {
        return (parse_setting(body), false);
    }
    if identifier == DEFAULT_IDENTIFIER {
        if let Some(root) = legacy.and_then(parse_setting) {
            return (Some(root), true);
        }
    }
    (None, false)
}

fn setting_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .map(|d| d.join(SETTING_FILE))
        .map_err(|e| format!("app config dir: {e}"))
}

fn write_setting(path: &Path, root: Option<&Path>) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    }
    let body = root.map(|r| r.to_string_lossy().into_owned()).unwrap_or_default();
    crate::atomic_write::write_atomic(path, body).map_err(|e| format!("write {}: {e}", path.display()))
}

/// Called once from `setup`, before anything reads the registry.
pub(crate) fn load(app: &tauri::AppHandle) {
    let Ok(path) = setting_path(app) else {
        return;
    };
    let setting = std::fs::read_to_string(&path).ok();
    let identifier = app.config().identifier.clone();
    let legacy =
        dirs::home_dir().and_then(|h| std::fs::read_to_string(h.join(".lab").join("repo-root")).ok());
    let (root, migrate) = resolve_at_startup(setting.as_deref(), &identifier, legacy.as_deref());
    if migrate {
        match write_setting(&path, root.as_deref()) {
            Ok(()) => log::info!(
                "projects root: imported the legacy ~/.lab/repo-root once -> {root:?} ({})",
                path.display()
            ),
            Err(e) => log::warn!("projects root: migration not saved: {e}"),
        }
    }
    log::info!("projects root ({identifier}): {root:?}");
    set_current(root);
}

#[derive(serde::Serialize)]
pub(crate) struct ProjectsRootInfo {
    /// The configured folder, or None.
    path: Option<String>,
    /// Where the setting lives (this identity's app-config folder).
    setting_file: Option<String>,
}

fn info(app: &tauri::AppHandle) -> ProjectsRootInfo {
    let root = projects_root();
    ProjectsRootInfo {
        path: root.map(|r| r.to_string_lossy().into_owned()),
        setting_file: setting_path(app).ok().map(|p| p.to_string_lossy().into_owned()),
    }
}

#[tauri::command]
pub(crate) async fn projects_root_get(app: tauri::AppHandle) -> Result<ProjectsRootInfo, String> {
    tauri::async_runtime::spawn_blocking(move || info(&app))
        .await
        .map_err(|e| format!("projects_root_get: {e}"))
}

/// Set (Some existing folder) or clear (None) this identity's projects root.
#[tauri::command]
pub(crate) async fn projects_root_set(
    app: tauri::AppHandle,
    path: Option<String>,
) -> Result<ProjectsRootInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = path.as_deref().and_then(parse_setting);
        if let Some(r) = &root {
            if !r.is_absolute() {
                return Err(format!("Not an absolute path: {}", r.display()));
            }
            if !r.is_dir() {
                return Err(format!("Not a folder: {}", r.display()));
            }
        }
        write_setting(&setting_path(&app)?, root.as_deref())?;
        set_current(root);
        Ok(info(&app))
    })
    .await
    .map_err(|e| format!("projects_root_set: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_existing_setting_wins_and_is_not_rewritten() {
        let (root, write) = resolve_at_startup(Some("/work/repo\n"), DEFAULT_IDENTIFIER, Some("/legacy"));
        assert_eq!(root, Some(PathBuf::from("/work/repo")));
        assert!(!write);
    }

    #[test]
    fn a_cleared_setting_stays_cleared_even_with_the_legacy_file_present() {
        assert_eq!(
            resolve_at_startup(Some("  "), DEFAULT_IDENTIFIER, Some("/legacy")),
            (None, false)
        );
    }

    #[test]
    fn the_shipped_identity_imports_the_legacy_pointer_once() {
        assert_eq!(
            resolve_at_startup(None, DEFAULT_IDENTIFIER, Some("/legacy/root\n")),
            (Some(PathBuf::from("/legacy/root")), true)
        );
    }

    #[test]
    fn another_identity_never_reads_the_legacy_pointer() {
        // The stranger test: a second copy with its own identifier showed the first copy's projects.
        assert_eq!(
            resolve_at_startup(None, "com.stranger.claude-launcher", Some("/legacy")),
            (None, false)
        );
        assert_eq!(
            resolve_at_startup(None, "com.ptarkowski.mizar-audit", Some("/legacy")),
            (None, false)
        );
    }

    #[test]
    fn nothing_anywhere_is_no_root() {
        assert_eq!(resolve_at_startup(None, DEFAULT_IDENTIFIER, None), (None, false));
        assert_eq!(
            resolve_at_startup(None, DEFAULT_IDENTIFIER, Some("")),
            (None, false)
        );
    }
}
