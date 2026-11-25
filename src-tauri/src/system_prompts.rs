//! The system prompt chip's own files.
//!
//! Presets come from DISK: every `*.md` under `<launcher source checkout>/prompts/system-prompts/`
//! plus the prompts saved from the chip. Neither folder = an empty list, never an error.
//!
//! A new prompt goes to `prompts/system-prompts/custom/` when the checkout is known (deferred from
//! publication, see PUBLISH-WHITELIST.md), else `<app data>/system-prompts/`. Reading and
//! overwriting are refused outside those two roots.

use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::Manager;

/// One file the chip can offer.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SystemPromptFile {
    /// Absolute path - what `--system-prompt-file` receives.
    pub path: String,
    /// The file name.
    pub name: String,
    /// The folder under the root, `/`-separated ("" at the root), e.g. `v2.1.280`.
    pub folder: String,
    /// "checkout" (prompts/system-prompts in the launcher's source) or "saved" (app data).
    pub source: String,
}

/// Deep enough for `vX.Y.Z/custom/name.md`; a stray symlink loop cannot run away.
const MAX_DEPTH: usize = 4;
/// A menu, not a file browser.
const MAX_FILES: usize = 400;

fn checkout_root(app: &tauri::AppHandle) -> Option<PathBuf> {
    crate::rebuild::launcher_source_dir(app)
        .ok()
        .map(|src| src.join("prompts").join("system-prompts"))
}

fn saved_root(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("system-prompts"))
}

/// The `*.md` files under `root` (not README.md), newest Claude Code version first.
pub(crate) fn collect_prompt_files(root: &Path, source: &str) -> Vec<SystemPromptFile> {
    let mut out = Vec::new();
    walk(root, root, 0, source, &mut out);
    out.sort_by(|a, b| {
        natural_cmp(&b.folder, &a.folder).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    out.truncate(MAX_FILES);
    out
}

fn walk(root: &Path, dir: &Path, depth: usize, source: &str, out: &mut Vec<SystemPromptFile>) {
    if depth > MAX_DEPTH || out.len() >= MAX_FILES * 2 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            walk(root, &path, depth + 1, source, out);
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let is_md = Path::new(&name)
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("md"));
        if !kind.is_file() || !is_md || name.eq_ignore_ascii_case("README.md") {
            continue;
        }
        let folder = path
            .parent()
            .and_then(|p| p.strip_prefix(root).ok())
            .map(|rel| {
                rel.components()
                    .map(|c| c.as_os_str().to_string_lossy().to_string())
                    .collect::<Vec<_>>()
                    .join("/")
            })
            .unwrap_or_default();
        out.push(SystemPromptFile {
            path: path.to_string_lossy().to_string(),
            name,
            folder,
            source: source.to_string(),
        });
    }
}

/// `v2.1.280` after `v2.1.74`: runs of digits compare as numbers.
pub(crate) fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (x.peek().copied(), y.peek().copied()) {
            (None, None) => return std::cmp::Ordering::Equal,
            (None, Some(_)) => return std::cmp::Ordering::Less,
            (Some(_), None) => return std::cmp::Ordering::Greater,
            (Some(c), Some(d)) if c.is_ascii_digit() && d.is_ascii_digit() => {
                let mut n = String::new();
                while let Some(c) = x.peek().copied().filter(|c| c.is_ascii_digit()) {
                    n.push(c);
                    x.next();
                }
                let mut m = String::new();
                while let Some(d) = y.peek().copied().filter(|d| d.is_ascii_digit()) {
                    m.push(d);
                    y.next();
                }
                let (n, m) = (n.trim_start_matches('0'), m.trim_start_matches('0'));
                let ord = n.len().cmp(&m.len()).then_with(|| n.cmp(m));
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
            (Some(c), Some(d)) => {
                let ord = c.to_ascii_lowercase().cmp(&d.to_ascii_lowercase());
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
                x.next();
                y.next();
            }
        }
    }
}

/// A prompt name the operator typed, as a file name: letters, digits, `-` and `_`; spaces become
/// `-`; `.md` is added. `None` when nothing usable is left.
pub(crate) fn prompt_file_name(name: &str) -> Option<String> {
    let base = name.trim().trim_end_matches(".md").trim();
    let slug: String = base
        .chars()
        .map(|c| if c.is_whitespace() { '-' } else { c })
        .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
        .collect();
    let slug = slug.trim_matches(|c| c == '-' || c == '.').to_string();
    if slug.is_empty() || slug.len() > 80 {
        return None;
    }
    Some(format!("{slug}.md"))
}

/// Is `path` an `.md` file inside one of `roots` (after resolving `..`)?
pub(crate) fn inside_roots(path: &Path, roots: &[PathBuf]) -> bool {
    let is_md = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("md"));
    // B273: never canonicalize (stat) a UNC / device path.
    if !is_md || crate::path::is_remote_path(&path.to_string_lossy()) {
        return false;
    }
    let Some(parent) = path.parent().and_then(|p| p.canonicalize().ok()) else {
        return false;
    };
    roots
        .iter()
        .filter_map(|r| r.canonicalize().ok())
        .any(|r| parent.starts_with(&r))
}

fn roots(app: &tauri::AppHandle) -> Vec<PathBuf> {
    checkout_root(app).into_iter().chain(saved_root(app)).collect()
}

/// The chip's prompt files: the checkout's, then the saved ones. Missing folders = nothing.
#[tauri::command]
pub(crate) async fn list_system_prompts(app: tauri::AppHandle) -> Result<Vec<SystemPromptFile>, String> {
    let checkout = checkout_root(&app);
    let saved = saved_root(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        if let Some(root) = checkout.filter(|r| r.is_dir()) {
            out.extend(collect_prompt_files(&root, "checkout"));
        }
        if let Some(root) = saved.filter(|r| r.is_dir()) {
            out.extend(collect_prompt_files(&root, "saved"));
        }
        out
    })
    .await
    .map_err(|e| format!("list_system_prompts: {e}"))
}

/// The text of one of the chip's prompt files (for the editor).
#[tauri::command]
pub(crate) async fn read_system_prompt(path: String, app: tauri::AppHandle) -> Result<String, String> {
    let roots = roots(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(path.trim());
        if !inside_roots(&p, &roots) {
            return Err(format!("Not one of the launcher's system prompt files: {path}"));
        }
        std::fs::read_to_string(&p).map_err(|e| format!("Could not read {path}: {e}"))
    })
    .await
    .map_err(|e| format!("read_system_prompt: {e}"))?
}

/// Save a prompt. `path` set = overwrite that file (it must be one of the chip's); otherwise a new
/// file named after `name`, refused when that name is taken. Returns the file's path.
#[tauri::command]
pub(crate) async fn save_system_prompt(
    name: String,
    content: String,
    path: Option<String>,
    app: tauri::AppHandle,
) -> Result<String, String> {
    let roots = roots(&app);
    let new_dir = checkout_root(&app)
        .filter(|r| r.is_dir())
        .map(|r| r.join("custom"))
        .or_else(|| saved_root(&app));
    tauri::async_runtime::spawn_blocking(move || {
        if content.trim().is_empty() {
            return Err("The prompt is empty.".to_string());
        }
        let target = match path.filter(|p| !p.trim().is_empty()) {
            Some(existing) => {
                let p = PathBuf::from(existing.trim());
                if !inside_roots(&p, &roots) {
                    return Err(format!(
                        "Not one of the launcher's system prompt files: {existing}"
                    ));
                }
                p
            }
            None => {
                let file =
                    prompt_file_name(&name).ok_or("Give the prompt a name (letters, digits, - or _).")?;
                let dir = new_dir.ok_or("No folder to save prompts in.")?;
                std::fs::create_dir_all(&dir)
                    .map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
                let p = dir.join(file);
                if p.exists() {
                    return Err(format!("A prompt with that name already exists: {}", p.display()));
                }
                p
            }
        };
        crate::atomic_write::write_atomic(&target, content.as_bytes())
            .map_err(|e| format!("Could not save {}: {e}", target.display()))?;
        Ok(target.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("save_system_prompt: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("lc-sysprompts-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn lists_md_files_under_the_folder_newest_version_first_without_the_readme() {
        let root = tmp();
        for (rel, body) in [
            ("README.md", "doc"),
            ("ab-test-protocol.md", "notes"),
            ("v2.1.74/custom.md", "a"),
            ("v2.1.280/custom-agent-base.md", "b"),
            ("v2.1.280/raw.txt", "not md"),
            ("v2.1.138/custom-minimal.md", "c"),
            ("custom/mine.md", "d"),
        ] {
            let p = root.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, body).unwrap();
        }
        let files = collect_prompt_files(&root, "checkout");
        let labels: Vec<String> = files.iter().map(|f| format!("{}|{}", f.folder, f.name)).collect();
        assert_eq!(
            labels,
            vec![
                "v2.1.280|custom-agent-base.md",
                "v2.1.138|custom-minimal.md",
                "v2.1.74|custom.md",
                "custom|mine.md",
                "|ab-test-protocol.md",
            ]
        );
        assert!(files
            .iter()
            .all(|f| Path::new(&f.path).is_absolute() && f.source == "checkout"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_missing_folder_is_an_empty_list() {
        let missing = std::env::temp_dir().join(format!("lc-sysprompts-missing-{}", uuid::Uuid::new_v4()));
        assert!(collect_prompt_files(&missing, "checkout").is_empty());
    }

    #[test]
    fn version_folders_sort_as_numbers() {
        assert_eq!(natural_cmp("v2.1.280", "v2.1.74"), std::cmp::Ordering::Greater);
        assert_eq!(natural_cmp("v2.1.104", "v2.1.112"), std::cmp::Ordering::Less);
        assert_eq!(natural_cmp("custom", "Custom"), std::cmp::Ordering::Equal);
    }

    #[test]
    fn a_typed_name_becomes_a_safe_file_name() {
        assert_eq!(
            prompt_file_name("Reviewer strict").as_deref(),
            Some("Reviewer-strict.md")
        );
        assert_eq!(prompt_file_name("terse.md").as_deref(), Some("terse.md"));
        assert_eq!(
            prompt_file_name("../../etc/passwd").as_deref(),
            Some("etcpasswd.md")
        );
        assert_eq!(prompt_file_name("   "), None);
        assert_eq!(prompt_file_name("..."), None);
    }

    #[test]
    fn only_md_files_inside_the_roots_may_be_read_or_overwritten() {
        let root = tmp();
        std::fs::create_dir_all(root.join("v1")).unwrap();
        let inside = root.join("v1").join("p.md");
        std::fs::write(&inside, "x").unwrap();
        let roots = vec![root.clone()];
        assert!(inside_roots(&inside, &roots));
        assert!(!inside_roots(&root.join("v1").join("p.txt"), &roots));
        assert!(!inside_roots(
            &root.join("v1").join("..").join("..").join("evil.md"),
            &roots
        ));
        assert!(!inside_roots(&std::env::temp_dir().join("elsewhere.md"), &roots));
        // B273: a UNC path is refused before anything stats it.
        assert!(!inside_roots(Path::new("//attacker/share/p.md"), &roots));
        let _ = std::fs::remove_dir_all(root);
    }
}
