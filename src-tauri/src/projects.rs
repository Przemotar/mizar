// T223 — "Add Project" UX backend.
//
// Client-readiness: a fresh install must NOT ship hardcoded dev paths (projects/alpha, …). The
// user starts from an empty sidebar and adds their OWN folders as projects. A "project" is just a
// working directory you launch `claude` in — persisted as an entry in the APPCONFIG overlay
// (`agents-config.yaml` in app_config_dir). The loader (agents::load_agents_config) already
// includes overlay entries that aren't in the repo `agents.toml` "as-is", so an added project shows
// up in the list exactly like a registered agent — no registry edit, no dev setup.
//
// Design (LOCKED by the feature's design decision, T223): empty start · detect markers on Add ·
// label = folder name
// (editable) · APPCONFIG = source of truth for added projects · no auto disk scan.
//
// Pure logic (marker detection, id slug/dedupe, overlay upsert/remove) lives in free functions that
// take plain paths/strings so they unit-test headless without a Tauri AppHandle; the
// `#[tauri::command]` wrappers handle the AppHandle + filesystem IO.

use crate::{AgentConfig, AgentsFile};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::Manager;

/// Markers that identify a folder as a Claude Code project (shown in the Add dialog so the user
/// gets a green "project detected" confirmation, or a warning + "add anyway" for a bare folder).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ProjectMarkers {
    pub exists: bool,
    pub is_dir: bool,
    pub has_git: bool,
    pub has_claude_md: bool,
    pub has_claude_dir: bool,
    /// A real Claude Code project if it has a CLAUDE.md or a .claude/ dir.
    pub is_claude_project: bool,
    /// The folder's own name — the default project label/id seed.
    pub folder_name: String,
}

/// Partial update for an existing project (None = leave unchanged).
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ProjectPatch {
    pub label: Option<String>,
    pub working_dir: Option<String>,
}

// ---- pure logic (unit-tested) ------------------------------------------------------------------

/// Inspect a folder for Claude Code markers. Never touches the network; pure filesystem stat.
pub fn detect_markers_at(path: &Path) -> ProjectMarkers {
    let exists = path.exists();
    let is_dir = path.is_dir();
    let has_git = path.join(".git").exists();
    let has_claude_md = path.join("CLAUDE.md").exists();
    let has_claude_dir = path.join(".claude").is_dir();
    let folder_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string();
    ProjectMarkers {
        exists,
        is_dir,
        has_git,
        has_claude_md,
        has_claude_dir,
        is_claude_project: has_claude_md || has_claude_dir,
        folder_name,
    }
}

/// Slugify a folder name into a stable project id: lowercase, ASCII alnum kept, everything else →
/// '-', collapsed, trimmed. Empty input -> "project".
pub fn slugify_project_id(name: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let slug = out.trim_matches('-').to_string();
    if slug.is_empty() {
        "project".to_string()
    } else {
        slug
    }
}

/// Ensure an id is unique against `existing` by appending -2, -3, … if needed.
pub fn dedupe_id(base: &str, existing: &[String]) -> String {
    if !existing.iter().any(|e| e == base) {
        return base.to_string();
    }
    let mut n = 2;
    loop {
        let candidate = format!("{base}-{n}");
        if !existing.iter().any(|e| e == &candidate) {
            return candidate;
        }
        n += 1;
    }
}

/// Build a fresh project AgentConfig with provided defaults falling back to the global ones.
// allow(too_many_arguments): the parameters are `AgentConfig`'s own fields one-to-one, so a
// builder would only add a layer between the caller and the field it fills.
#[allow(clippy::too_many_arguments)]
pub fn make_project(id: String, label: String, working_dir: String) -> AgentConfig {
    AgentConfig {
        id,
        label,
        working_dir,
        locked: false,
        locked_reason: None,
        user_added: true, // added via Add-Project → removable/renamable in the sidebar
        color: None,
        quick_actions: Vec::new(),
    }
}

/// Insert or replace a project entry by id. Returns true if it replaced an existing one.
pub fn upsert_project(agents: &mut Vec<AgentConfig>, cfg: AgentConfig) -> bool {
    if let Some(slot) = agents.iter_mut().find(|a| a.id == cfg.id) {
        *slot = cfg;
        true
    } else {
        agents.push(cfg);
        false
    }
}

/// Remove a project entry by id. Returns true if something was removed.
pub fn remove_project_by_id(agents: &mut Vec<AgentConfig>, id: &str) -> bool {
    let before = agents.len();
    agents.retain(|a| a.id != id);
    agents.len() != before
}

/// Apply a patch to an existing project entry. Returns the updated entry, or None if id absent.
pub fn apply_patch(agents: &mut [AgentConfig], id: &str, patch: ProjectPatch) -> Option<AgentConfig> {
    let slot = agents.iter_mut().find(|a| a.id == id)?;
    if let Some(v) = patch.label {
        slot.label = v;
    }
    if let Some(v) = patch.working_dir {
        slot.working_dir = v;
    }
    Some(slot.clone())
}

/// T1812 (owner s848 23:43): "New empty project" — a name becomes a fresh, empty folder under
/// `root` (no CLAUDE.md, no repository) registered as a project. `agents` is the overlay list the
/// entry is added to; `other_ids` are the ids of every other known project (the registry's), so a
/// name that is already a project anywhere is refused rather than silently suffixed.
pub fn create_empty_project_in(
    root: &Path,
    name: &str,
    agents: &mut Vec<AgentConfig>,
    other_ids: &[String],
) -> Result<AgentConfig, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Enter a name for the project.".into());
    }
    const FORBIDDEN: &[char] = &['/', '\\', ':', '*', '?', '"', '<', '>', '|'];
    if name.starts_with('.') || name.chars().any(|c| FORBIDDEN.contains(&c) || c.is_control()) {
        return Err(
            "A project name cannot start with a dot or contain / \\ : * ? \" < > |. Pick another name."
                .into(),
        );
    }
    // Owner s849 14:10: no spaces in a NEW project's name - its folder is a path that shell scripts
    // and hooks use unquoted.
    if name.chars().any(char::is_whitespace) {
        return Err(format!(
            "A project name cannot contain spaces (scripts and hooks that do not quote paths break on \
             them). Try \"{}\".",
            kebab_suggestion(name)
        ));
    }
    let id = slugify_project_id(name);
    let taken = agents
        .iter()
        .any(|a| a.id == id || a.label.eq_ignore_ascii_case(name))
        || other_ids.iter().any(|o| o == &id);
    if taken {
        return Err(format!(
            "A project named \"{name}\" already exists. Pick another name."
        ));
    }
    let dir = root.join(name);
    if dir.exists() {
        return Err(format!(
            "A folder named \"{name}\" already exists in {}. Pick another name.",
            root.display()
        ));
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let cfg = make_project(id, name.to_string(), dir.to_string_lossy().into_owned());
    upsert_project(agents, cfg.clone());
    Ok(cfg)
}

/// Where "New empty project" creates its folders (owner s849 14:09-14:10): the folder the operator
/// picked in Settings ("Folder for new projects") when there is one, otherwise
/// `<home>/claude-projects` on every OS - no space in the default path, because shell scripts and
/// hooks that do not quote paths break on one. Never a project's own folder (the `bare` lane used
/// to be the root: folders landed inside another project). Created on first use by the caller.
pub(crate) fn empty_projects_root(
    home: Option<&Path>,
    override_root: Option<&str>,
) -> Result<PathBuf, String> {
    if let Some(o) = override_root.map(str::trim).filter(|o| !o.is_empty()) {
        return Ok(PathBuf::from(o));
    }
    home.map(|h| h.join("claude-projects"))
        .ok_or_else(|| "no home directory to create projects in".to_string())
}

/// B144: `~`, `~/x` or `~\x` -> the home folder joined; anything else unchanged.
pub(crate) fn expand_home(path: &str, home: Option<&Path>) -> String {
    // B144 review: never trimmed - a folder name may end in a space
    let t = path;
    let Some(home) = home else {
        return t.to_string();
    };
    if t == "~" {
        return home.to_string_lossy().into_owned();
    }
    match t.strip_prefix("~/").or_else(|| t.strip_prefix("~\\")) {
        Some(rest) => home.join(rest).to_string_lossy().into_owned(),
        None => t.to_string(),
    }
}

/// `My App 2` -> `my-app-2`: the name a refused name is offered instead.
pub(crate) fn kebab_suggestion(name: &str) -> String {
    let mut out = String::new();
    for w in name.split_whitespace() {
        if !out.is_empty() {
            out.push('-');
        }
        out.push_str(&w.to_lowercase());
    }
    out
}

// ---- IO helpers --------------------------------------------------------------------------------

/// The writable APPCONFIG overlay path (app_config_dir/agents-config.yaml). This is the per-user
/// canonical location — the FIRST candidate `load_yaml_overlay` reads — so added projects are
/// picked up on the next `list_agents`. Creates the config dir if missing.
fn writable_config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("app_config_dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create_dir_all {dir:?}: {e}"))?;
    Ok(dir.join("agents-config.yaml"))
}

/// Read the APPCONFIG overlay (empty list if the file doesn't exist yet).
fn read_overlay(path: &Path) -> Result<Vec<AgentConfig>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let body = std::fs::read_to_string(path).map_err(|e| format!("read {path:?}: {e}"))?;
    let parsed: AgentsFile = serde_yaml::from_str(&body).map_err(|e| format!("parse {path:?}: {e}"))?;
    Ok(parsed.agents)
}

/// Write the overlay back as YAML.
fn write_overlay(path: &Path, agents: Vec<AgentConfig>) -> Result<(), String> {
    // T1753: the overlay is round-tripped through `AgentsFile`, so a launcher-wide key this
    // writer does not own (`pty_host`, T1862's `registry_imported`) would be ERASED by an
    // Add/Remove-project write. Carry them across verbatim.
    let previous = std::fs::read_to_string(path)
        .ok()
        .and_then(|body| serde_yaml::from_str::<AgentsFile>(&body).ok());
    let previous_launcher = previous.as_ref().and_then(|p| p.launcher.clone());
    let file = AgentsFile {
        agents,
        registry_imported: previous.as_ref().is_some_and(|p| p.registry_imported),
        pty_host: previous.as_ref().and_then(|p| p.pty_host.clone()),
        remote_control: previous.as_ref().and_then(|p| p.remote_control),
        cc_background: previous.and_then(|p| p.cc_background),
        launcher: previous_launcher,
    };
    let body = serde_yaml::to_string(&file).map_err(|e| format!("serialize: {e}"))?;
    let written = crate::atomic_write::write_atomic(path, body);
    // B373: the loaders read through a cache keyed by modified time + length; drop it.
    crate::agents::invalidate_config_cache();
    written.map_err(|e| format!("write {path:?}: {e}"))
}

// ---- Tauri commands ----------------------------------------------------------------------------

/// Inspect a folder the user picked → marker report for the Add dialog. No mutation.
#[tauri::command(async)]
pub fn detect_project_markers(path: String) -> Result<ProjectMarkers, String> {
    let path = expand_home(&path, dirs::home_dir().as_deref());
    Ok(detect_markers_at(Path::new(&path)))
}

/// Add a folder as a project: derive a unique id from its name, persist to the APPCONFIG overlay,
/// return the new entry. The caller refreshes the agent list (list_agents) to show it.
#[tauri::command(async)]
pub fn add_project(
    app: tauri::AppHandle,
    path: String,
    label: Option<String>,
) -> Result<AgentConfig, String> {
    let cfg_path = writable_config_path(&app)?;
    let mut agents = read_overlay(&cfg_path)?;
    // B144: the Add project field takes a typed `~/...` path too; the list stores it absolute.
    let path = expand_home(&path, dirs::home_dir().as_deref());
    let markers = detect_markers_at(Path::new(&path));
    let seed = if markers.folder_name.is_empty() {
        "project".to_string()
    } else {
        markers.folder_name.clone()
    };
    let existing: Vec<String> = agents.iter().map(|a| a.id.clone()).collect();
    let id = dedupe_id(&slugify_project_id(&seed), &existing);
    let label = label.unwrap_or(seed);
    let cfg = make_project(id, label, path);
    upsert_project(&mut agents, cfg.clone());
    write_overlay(&cfg_path, agents)?;
    Ok(cfg)
}

/// T1812: the folder "New empty project" creates projects in (shown in its dialog).
#[tauri::command]
pub async fn empty_project_root(root_override: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(
            empty_projects_root(dirs::home_dir().as_deref(), root_override.as_deref())?
                .to_string_lossy()
                .into_owned(),
        )
    })
    .await
    .map_err(|e| format!("empty_project_root: {e}"))?
}

/// T1812: create `<root>/<name>/` and register it as a project; returns the new entry.
#[tauri::command]
pub async fn create_empty_project(
    app: tauri::AppHandle,
    name: String,
    root_override: Option<String>,
) -> Result<AgentConfig, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let registry = crate::agents::load_agents_config(&app)?;
        let root = empty_projects_root(dirs::home_dir().as_deref(), root_override.as_deref())?;
        let cfg_path = writable_config_path(&app)?;
        let mut agents = read_overlay(&cfg_path)?;
        let other_ids: Vec<String> = registry.iter().map(|a| a.id.clone()).collect();
        let cfg = create_empty_project_in(&root, &name, &mut agents, &other_ids)?;
        write_overlay(&cfg_path, agents)?;
        Ok(cfg)
    })
    .await
    .map_err(|e| format!("create_empty_project: {e}"))?
}

/// Remove a project from the APPCONFIG overlay by id.
#[tauri::command(async)]
pub fn remove_project(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let cfg_path = writable_config_path(&app)?;
    let mut agents = read_overlay(&cfg_path)?;
    if !remove_project_by_id(&mut agents, &id) {
        return Err(format!("project '{id}' does not exist in the APPCONFIG overlay"));
    }
    write_overlay(&cfg_path, agents)
}

/// Patch an existing project's label / defaults in the APPCONFIG overlay.
#[tauri::command(async)]
pub fn update_project(app: tauri::AppHandle, id: String, patch: ProjectPatch) -> Result<AgentConfig, String> {
    let cfg_path = writable_config_path(&app)?;
    let mut agents = read_overlay(&cfg_path)?;
    // T1862: every project lives in this file (a legacy registry is imported into it once).
    let updated = apply_patch(&mut agents, &id, patch)
        .ok_or_else(|| format!("project '{id}' does not exist in the launcher's project list"))?;
    write_overlay(&cfg_path, agents)?;
    Ok(updated)
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_typed_home_path_is_expanded_and_others_are_kept() {
        // B196: the home is joined with the platform's separator (a backslash on Windows)
        let home = std::path::Path::new("/mock");
        let joined = |rest: &str| home.join(rest).to_string_lossy().into_owned();
        assert_eq!(
            super::expand_home("~/work/alpha", Some(home)),
            joined("work/alpha")
        );
        assert_eq!(super::expand_home("~", Some(home)), "/mock");
        assert_eq!(super::expand_home(" ~/x", Some(home)), " ~/x");
        assert_eq!(super::expand_home("~/a b ", Some(home)), joined("a b "));
        assert_eq!(super::expand_home("/srv/alpha", Some(home)), "/srv/alpha");
        assert_eq!(super::expand_home("~other/x", Some(home)), "~other/x");
        assert_eq!(super::expand_home("~/x", None), "~/x");
    }

    /// 2026-09-28: `launcher.source_agent` (and `pty_host`) survive a project write. The
    /// `launcher:` section used to be dropped by the round-trip through `AgentsFile`.
    #[test]
    fn a_project_write_keeps_the_launcher_section() {
        let dir = std::env::temp_dir().join(format!("lc-overlay-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("agents-config.yaml");
        std::fs::write(
            &path,
            "launcher:\n  source_agent: mine\npty_host: direct\nagents: []\n",
        )
        .unwrap();
        super::write_overlay(
            &path,
            vec![super::make_project("p".into(), "p".into(), "/tmp/p".into())],
        )
        .unwrap();
        let body = std::fs::read_to_string(&path).unwrap();
        assert!(body.contains("source_agent: mine"), "{body}");
        assert!(body.contains("pty_host: direct"), "{body}");
        assert!(body.contains("id: p"), "{body}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// B373: a project write drops the cached config, so the next list sees it even when the new
    /// file has the old length and the old modified time (a rename within one timestamp tick).
    #[test]
    fn a_project_write_invalidates_the_config_cache() {
        use crate::agents::config_cache_tests::{mtime, scratch, set_mtime};
        let dir = scratch();
        let path = dir.join("agents-config.yaml");
        let project = |label: &str| super::make_project("alpha".into(), label.into(), "/mock/alpha".into());
        super::write_overlay(&path, vec![project("one")]).unwrap();
        let candidates = vec![path.clone()];
        let cache = &crate::agents::CONFIG_CACHE;
        let label = || cache.load(&candidates).unwrap().unwrap().agents[0].label.clone();
        assert_eq!(label(), "one");
        let before = mtime(&path);
        super::write_overlay(&path, vec![project("two")]).unwrap();
        set_mtime(&path, before);
        assert_eq!(label(), "two");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// B26 (owner decision 2026-09-29): the per-project model / effort defaults retired on
    /// 2026-09-28 still sat in existing configs (`default_model: opus`, `default_effort: auto`,
    /// `fallback_model: null`), doing nothing and reading as if they did. The next write of the
    /// project list drops them; everything the launcher still reads survives.
    #[test]
    fn a_project_write_drops_the_retired_model_and_effort_keys() {
        let dir = std::env::temp_dir().join(format!("lc-overlay-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("agents-config.yaml");
        std::fs::write(
            &path,
            "agents:\n- id: a\n  label: a\n  working_dir: /tmp/a\n  default_model: opus\n  default_effort: auto\n  fallback_model: null\n",
        )
        .unwrap();
        let agents = super::read_overlay(&path).unwrap();
        super::write_overlay(&path, agents).unwrap();
        let body = std::fs::read_to_string(&path).unwrap();
        assert!(body.contains("id: a"), "{body}");
        assert!(body.contains("working_dir: /tmp/a"), "{body}");
        for gone in ["default_model", "default_effort", "fallback_model"] {
            assert!(!body.contains(gone), "{gone} survived: {body}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    use super::*;
    use std::fs;

    fn mk(id: &str) -> AgentConfig {
        make_project(id.into(), id.into(), format!("/tmp/{id}"))
    }

    #[test]
    fn slugify_handles_spaces_unicode_and_case() {
        assert_eq!(slugify_project_id("My Project"), "my-project");
        assert_eq!(slugify_project_id("Éàü Kàt"), "k-t"); // non-ASCII dropped, ASCII letters kept
        assert_eq!(slugify_project_id("Éàüé"), "project"); // all non-ASCII -> fallback
        assert_eq!(slugify_project_id("alpha"), "alpha");
        assert_eq!(slugify_project_id("a__b--c"), "a-b-c");
        assert_eq!(slugify_project_id("  --  "), "project");
    }

    #[test]
    fn made_projects_are_marked_user_added() {
        assert!(make_project("p".into(), "p".into(), "/tmp/p".into()).user_added);
    }

    #[test]
    fn dedupe_appends_suffix_only_on_collision() {
        let existing = vec!["proj".to_string(), "proj-2".to_string()];
        assert_eq!(dedupe_id("proj", &existing), "proj-3");
        assert_eq!(dedupe_id("other", &existing), "other");
    }

    #[test]
    fn upsert_inserts_then_replaces() {
        let mut agents = vec![mk("a")];
        assert!(!upsert_project(&mut agents, mk("b"))); // inserted
        assert_eq!(agents.len(), 2);
        let mut updated = mk("a");
        updated.label = "renamed".into();
        assert!(upsert_project(&mut agents, updated)); // replaced
        assert_eq!(agents.len(), 2);
        assert_eq!(agents.iter().find(|x| x.id == "a").unwrap().label, "renamed");
    }

    #[test]
    fn remove_reports_whether_it_removed() {
        let mut agents = vec![mk("a"), mk("b")];
        assert!(remove_project_by_id(&mut agents, "a"));
        assert!(!remove_project_by_id(&mut agents, "missing"));
        assert_eq!(agents.len(), 1);
    }

    #[test]
    fn apply_patch_updates_only_provided_fields() {
        let mut agents = vec![mk("a")];
        let patch = ProjectPatch {
            label: Some("new".into()),
            ..Default::default()
        };
        let out = apply_patch(&mut agents, "a", patch).unwrap();
        assert_eq!(out.label, "new");
        assert_eq!(out.working_dir, "/tmp/a"); // untouched
        assert!(apply_patch(&mut agents, "missing", ProjectPatch::default()).is_none());
    }

    #[test]
    fn detect_markers_on_a_claude_project() {
        let dir = std::env::temp_dir().join(format!("lc-proj-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join(".claude")).unwrap();
        fs::write(dir.join("CLAUDE.md"), "# test").unwrap();
        let m = detect_markers_at(&dir);
        assert!(m.exists && m.is_dir && m.has_claude_md && m.has_claude_dir && m.is_claude_project);
        assert!(!m.has_git);
        assert_eq!(m.folder_name, dir.file_name().unwrap().to_str().unwrap());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn detect_markers_on_a_bare_folder_and_missing_path() {
        let dir = std::env::temp_dir().join(format!("lc-bare-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let m = detect_markers_at(&dir);
        assert!(m.exists && m.is_dir && !m.is_claude_project);
        fs::remove_dir_all(&dir).unwrap();

        let missing = detect_markers_at(Path::new("/no/such/path/xyz123"));
        assert!(!missing.exists && !missing.is_claude_project);
    }

    fn scratch_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "lc-empty-project-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn t1812_new_empty_project_creates_the_folder_and_the_entry() {
        let root = scratch_root("ok");
        let mut agents = vec![mk("alpha")];
        let cfg = create_empty_project_in(&root, "opus-55-test", &mut agents, &[]).expect("created");
        let dir = root.join("opus-55-test");
        assert!(dir.is_dir(), "the folder exists");
        assert_eq!(
            fs::read_dir(&dir).unwrap().count(),
            0,
            "empty: no CLAUDE.md, no repo"
        );
        assert_eq!(cfg.label, "opus-55-test");
        assert_eq!(cfg.id, "opus-55-test");
        assert_eq!(PathBuf::from(&cfg.working_dir), dir);
        assert!(cfg.user_added);
        assert!(
            agents.iter().any(|a| a.id == "opus-55-test"),
            "registered in the overlay list"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn t1812_an_existing_name_is_refused_with_a_clear_message() {
        let root = scratch_root("dup");
        fs::create_dir_all(root.join("taken")).unwrap();
        let mut agents = vec![mk("alpha")];
        let err = create_empty_project_in(&root, "taken", &mut agents, &[]).unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        // A project with that name (the registry's or the overlay's) is refused too.
        let err = create_empty_project_in(&root, "Alpha", &mut agents, &[]).unwrap_err();
        assert!(err.contains("A project named \"Alpha\" already exists"), "{err}");
        let err = create_empty_project_in(&root, "beta", &mut agents, &["beta".to_string()]).unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert_eq!(agents.len(), 1, "nothing registered on a refusal");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn t1812_a_name_that_is_not_a_folder_name_is_refused() {
        let root = scratch_root("bad");
        let mut agents = Vec::new();
        for bad in ["", "   ", "a/b", "a\\b", "..", ".hidden", "x:y"] {
            assert!(
                create_empty_project_in(&root, bad, &mut agents, &[]).is_err(),
                "{bad:?}"
            );
        }
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0, "nothing created");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn t1812_the_default_root_is_home_claude_projects_on_every_os_and_never_the_bare_lane() {
        // Owner s849 14:09-14:10: the folders used to land inside the `bare` lane's own folder.
        // The default is `<home>/claude-projects` (no space), whatever the registry holds.
        let win = Path::new(r"C:\Home\someone");
        assert_eq!(
            empty_projects_root(Some(win), None).unwrap(),
            win.join("claude-projects")
        );
        let mac = Path::new("/opt/someone");
        assert_eq!(
            empty_projects_root(Some(mac), None).unwrap(),
            PathBuf::from("/opt/someone/claude-projects")
        );
        assert!(!empty_projects_root(Some(mac), None)
            .unwrap()
            .to_string_lossy()
            .contains(' '));
        assert!(
            empty_projects_root(None, None).is_err(),
            "no home = a readable refusal"
        );
    }

    #[test]
    fn t1812_the_settings_folder_overrides_the_default_and_blank_means_default() {
        let home = Path::new("/fakehome/someone");
        assert_eq!(
            empty_projects_root(Some(home), Some("/work/My Projects")).unwrap(),
            PathBuf::from("/work/My Projects"),
            "his own pick may contain a space (the UI warns)"
        );
        assert_eq!(
            empty_projects_root(Some(home), Some("   ")).unwrap(),
            home.join("claude-projects")
        );
    }

    #[test]
    fn t1812_a_name_with_spaces_is_refused_with_the_kebab_form_offered() {
        let root = scratch_root("space");
        let mut agents = Vec::new();
        let err = create_empty_project_in(&root, "My App 2", &mut agents, &[]).unwrap_err();
        assert!(err.contains("cannot contain spaces"), "{err}");
        assert!(err.contains("\"my-app-2\""), "{err}");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0, "nothing created");
        assert_eq!(kebab_suggestion("  Opus   55 Test "), "opus-55-test");
        let _ = fs::remove_dir_all(&root);
    }
}
