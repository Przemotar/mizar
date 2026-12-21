// Agent config loading — extracted from lib.rs (Phase-1 god-module split, s276, per
// docs/hub/lib-rs-module-split-plan.md).
//
// T1862 (s850): ONE source of projects, the launcher's own `agents-config.yaml`. A repo-root
// `agents.toml` registry used to be merged in on every read, and its entries were locked in the UI
// ("rename/remove it there"). It is now imported ONCE into the launcher's config (name, colour,
// path, order, quick actions; spawn defaults are no longer imported), the file records `registry_imported: true`, and the
// registry is never read again. Every project is the user's own: renamed, recoloured and removed
// in the app. A machine without a registry is untouched: nothing is imported and nothing written.

use crate::path::find_repo_root;
use crate::{AgentConfig, AgentsFile, RegistryEntry};
// s829: `silent_command` is used only in the Windows branch below, so importing it unconditionally
// made every macOS/Linux build print an unused-import warning — noise that hides real ones.
#[cfg(target_os = "windows")]
use crate::silent_command;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Manager;

/// T1823 (s849): may this instance import the repo-root `agents.toml` it finds by walking up from
/// its cwd? An AUDIT identity (`…-audit`, `e2e/audit-build.json`) may not: it found the owner's real
/// registry and listed his agents, so a click in the audit window opened a session in his checkout.
/// `LC_REPO_REGISTRY=1` / `0` overrides either way; any other value is no opinion.
pub(crate) fn repo_registry_allowed(identifier: &str, env_override: Option<&str>) -> bool {
    match env_override.map(str::trim) {
        Some("1") | Some("true") => true,
        Some("0") | Some("false") => false,
        _ => !identifier.ends_with("-audit"),
    }
}

/// Read a legacy registry. Called ONLY by the one-time import (`import_registry_into`).
fn load_agent_registry() -> HashMap<String, RegistryEntry> {
    let Some(repo_root) = find_repo_root() else {
        return HashMap::new();
    };
    let toml_path = repo_root.join("agents.toml");
    let body = match std::fs::read_to_string(&toml_path) {
        Ok(b) => b,
        Err(e) => {
            log::warn!("read {toml_path:?}: {e}");
            return HashMap::new();
        }
    };
    match toml::from_str::<HashMap<String, RegistryEntry>>(&body) {
        Ok(m) => m,
        Err(e) => {
            log::warn!("parse {toml_path:?}: {e}");
            HashMap::new()
        }
    }
}

/// The projects as the launcher lists them: its own config, every entry the user's own.
pub(crate) fn load_agents_config(app: &tauri::AppHandle) -> Result<Vec<AgentConfig>, String> {
    import_registry_once(app);
    let mut agents = load_yaml_overlay(app)?;
    for a in &mut agents {
        a.user_added = true;
    }
    Ok(agents)
}

/// Run the import at most once per process (a machine without a registry would otherwise walk up
/// the tree, and ask git, on every project-list read).
fn import_registry_once(app: &tauri::AppHandle) {
    static ATTEMPTED: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    if ATTEMPTED.set(()).is_err() {
        return;
    }
    let identifier = app.config().identifier.clone();
    if !repo_registry_allowed(&identifier, std::env::var("LC_REPO_REGISTRY").ok().as_deref()) {
        log::info!("registry import skipped ({identifier}; LC_REPO_REGISTRY=1 allows it)");
        return;
    }
    let candidates = app_config_candidates(app);
    let Some(target) = candidates
        .iter()
        .find(|p| p.exists())
        .or(candidates.first())
        .cloned()
    else {
        return;
    };
    match import_registry_into(&target, load_agent_registry) {
        Ok(Some(n)) => log::info!("registry imported once into {target:?}: {n} project(s)"),
        Ok(None) => {}
        Err(e) => log::warn!("registry import into {target:?} failed (list unchanged): {e}"),
    }
}

/// The one-time import against one config file. `read_registry` is called only when the file has
/// not recorded an import yet. Returns the number of projects written, or None when nothing was
/// imported (already done, or no registry: then nothing is written at all).
pub(crate) fn import_registry_into(
    target: &Path,
    read_registry: impl FnOnce() -> HashMap<String, RegistryEntry>,
) -> Result<Option<usize>, String> {
    let mut file: AgentsFile = if target.exists() {
        let body = std::fs::read_to_string(target).map_err(|e| format!("read {target:?}: {e}"))?;
        serde_yaml::from_str(&body).map_err(|e| format!("parse {target:?}: {e}"))?
    } else {
        AgentsFile {
            agents: Vec::new(),
            registry_imported: false,
            pty_host: None,
            remote_control: None,
            cc_background: None,
            launcher: None,
        }
    };
    if file.registry_imported {
        return Ok(None);
    }
    let registry = read_registry();
    if registry.is_empty() {
        return Ok(None);
    }
    file.agents = import_registry(registry, std::mem::take(&mut file.agents));
    file.registry_imported = true;
    if let Some(dir) = target.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create_dir_all {dir:?}: {e}"))?;
    }
    let body = serde_yaml::to_string(&file).map_err(|e| format!("serialize: {e}"))?;
    let written = crate::atomic_write::write_atomic(target, body);
    invalidate_config_cache();
    written.map_err(|e| format!("write {target:?}: {e}"))?;
    Ok(Some(file.agents.len()))
}

/// Pure: the registry's entries become ordinary projects, in the order the list showed them
/// (registry by priority then id, then the config's own entries in their order). `disabled`
/// entries were never listed and are not imported. An entry the config already had keeps its own
/// name and settings; the registry fills in only what it lacks (path, colour, quick actions).
/// Nothing is locked by the registry any more.
pub(crate) fn import_registry(
    registry: HashMap<String, RegistryEntry>,
    existing: Vec<AgentConfig>,
) -> Vec<AgentConfig> {
    let mut entries: Vec<(String, RegistryEntry)> = registry.into_iter().collect();
    entries.sort_by(|(a_id, a), (b_id, b)| a.priority.cmp(&b.priority).then_with(|| a_id.cmp(b_id)));

    let disabled: Vec<String> = entries
        .iter()
        .filter(|(_, e)| e.status == "disabled")
        .map(|(id, _)| id.clone())
        .collect();
    let mut out = Vec::new();
    for (id, entry) in entries {
        if entry.status == "disabled" {
            continue;
        }
        let mut cfg = existing
            .iter()
            .find(|c| c.id == id)
            .cloned()
            .unwrap_or_else(|| AgentConfig {
                id: id.clone(),
                label: id.clone(),
                working_dir: String::new(),
                locked: false,
                locked_reason: None,
                user_added: true,
                color: None,
                quick_actions: Vec::new(),
            });
        cfg.working_dir = entry.path;
        cfg.user_added = true;
        if cfg.color.is_none() {
            cfg.color = entry.color;
        }
        if cfg.quick_actions.is_empty() {
            cfg.quick_actions = entry.quick_actions;
        }
        out.push(cfg);
    }
    for cfg in existing {
        if !out.iter().any(|c| c.id == cfg.id) && !disabled.contains(&cfg.id) {
            let mut cfg = cfg;
            cfg.user_added = true;
            out.push(cfg);
        }
    }
    out
}

/// B373: the parsed config of the live candidate, kept while that file's modified time and length
/// stay the same. A message with many paths ran ~20 link checks in a second, and each one read and
/// parsed the file again; now a check costs one stat per candidate up to the live one. The
/// launcher's own writes call [`invalidate_config_cache`], so a write that keeps the length within
/// one timestamp tick is never missed; an edit made outside the app moves the modified time.
struct CachedConfig {
    path: PathBuf,
    modified: Option<std::time::SystemTime>,
    len: u64,
    file: Arc<AgentsFile>,
}

pub(crate) struct ConfigCache {
    slot: Mutex<Option<CachedConfig>>,
    /// Real reads + parses, for the tests (a hit does not count).
    reloads: AtomicUsize,
    /// The "no config anywhere" line is logged once until a config appears (it ran on every call).
    missing_logged: AtomicBool,
}

impl ConfigCache {
    pub(crate) const fn new() -> Self {
        Self {
            slot: Mutex::new(None),
            reloads: AtomicUsize::new(0),
            missing_logged: AtomicBool::new(false),
        }
    }

    /// The first existing candidate, parsed (from the cache while its stamp is unchanged), or
    /// `None` when no candidate exists. A read or parse error is returned and not cached.
    pub(crate) fn load(&self, candidates: &[PathBuf]) -> Result<Option<Arc<AgentsFile>>, String> {
        let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        let Some((path, meta)) = candidates
            .iter()
            .find_map(|p| std::fs::metadata(p).ok().map(|m| (p, m)))
        else {
            *slot = None;
            if !self.missing_logged.swap(true, Ordering::Relaxed) {
                // The shipped `agents-config.example.yaml` is a TEMPLATE and is deliberately never a
                // candidate: loading it would inject example agents that do not exist on this
                // machine (the fresh-install bug the empty state was built to avoid). The user
                // copies it to `agents-config.yaml` (any candidate path) and the real file wins.
                log::info!(
                    "no agents-config.yaml in any candidate path {candidates:?} — overlay empty \
                     (copy agents-config.example.yaml to agents-config.yaml to add one)"
                );
            }
            return Ok(None);
        };
        self.missing_logged.store(false, Ordering::Relaxed);
        let modified = meta.modified().ok();
        let len = meta.len();
        if let Some(c) = slot.as_ref() {
            if c.path == *path && c.modified == modified && c.len == len {
                return Ok(Some(c.file.clone()));
            }
        }
        *slot = None;
        let body = std::fs::read_to_string(path).map_err(|e| format!("read {path:?}: {e}"))?;
        let parsed: AgentsFile = serde_yaml::from_str(&body).map_err(|e| format!("parse {path:?}: {e}"))?;
        self.reloads.fetch_add(1, Ordering::Relaxed);
        log::info!(
            "agents-config.yaml loaded from {path:?}: {} entries",
            parsed.agents.len()
        );
        let file = Arc::new(parsed);
        *slot = Some(CachedConfig {
            path: path.clone(),
            modified,
            len,
            file: file.clone(),
        });
        Ok(Some(file))
    }

    pub(crate) fn invalidate(&self) {
        *self.slot.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

pub(crate) static CONFIG_CACHE: ConfigCache = ConfigCache::new();

/// B373: drop the cached config. Every writer of `agents-config.yaml` calls it after its write.
pub(crate) fn invalidate_config_cache() {
    CONFIG_CACHE.invalidate();
}

/// The live `agents-config.yaml` (first existing candidate), parsed, through the cache.
fn live_config(app: &tauri::AppHandle) -> Result<Option<Arc<AgentsFile>>, String> {
    CONFIG_CACHE.load(&app_config_candidates(app))
}

pub(crate) fn load_yaml_overlay(app: &tauri::AppHandle) -> Result<Vec<AgentConfig>, String> {
    Ok(live_config(app)?.map(|f| f.agents.clone()).unwrap_or_default())
}

/// T1753: the launcher-wide `pty_host` key from `agents-config.yaml` (the same first-existing
/// candidate `load_yaml_overlay` reads, so the two can never disagree about which file is live).
/// Absent file / unparsable YAML / missing key → `None`, which `parse_pty_host` maps to the platform default (`host` on Windows, else `direct`).
pub(crate) fn load_pty_host(app: &tauri::AppHandle) -> Option<String> {
    live_config(app).ok().flatten()?.pty_host.clone()
}

/// B518: new sessions start in Claude Code's background unless the config says `cc_background: false`.
pub(crate) fn load_cc_background(app: &tauri::AppHandle) -> bool {
    live_config(app)
        .ok()
        .flatten()
        .and_then(|c| c.cc_background)
        .unwrap_or(true)
}

/// B104: Remote Control for interactive spawns (`--remote-control`: the session shows in
/// claude.ai/code and the phone app). B274 (b), owner 2026-10-22: opt-in - only an explicit
/// `remote_control: true` turns it on; an absent key, or no config at all, is OFF. An install that
/// had a config before this change got the explicit `true` written once
/// ([`migrate_remote_control`]), so its sessions keep it.
/// B433: Settings > New sessions > "New sessions start with Remote Control" wins once he has moved
/// it (a file in the app's config folder, read at every spawn - in-app and outside alike).
pub(crate) fn load_remote_control(app: &tauri::AppHandle) -> bool {
    let setting = app
        .path()
        .app_config_dir()
        .ok()
        .and_then(|d| std::fs::read_to_string(d.join(REMOTE_CONTROL_SETTING_FILE)).ok());
    let key = live_config(app).ok().flatten().and_then(|f| f.remote_control);
    resolve_remote_control(setting.as_deref(), key)
}

/// B433: the file Settings writes ("on" / "off"); absent = never moved.
pub(crate) const REMOTE_CONTROL_SETTING_FILE: &str = "remote-control-new-sessions";

/// B433: the Settings choice ("on" / "off") when he made one, else the config key, else off.
pub(crate) fn resolve_remote_control(setting: Option<&str>, config_key: Option<bool>) -> bool {
    match setting.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("on") => true,
        Some("off") => false,
        _ => config_key.unwrap_or(false),
    }
}

/// B433: what a new session starts with when Settings has no choice of its own - the config key
/// (`remote_control: true`), the switch's first position.
/// Async: it reads the config file, off the main thread (command_threading).
#[tauri::command]
pub async fn remote_control_default(app: tauri::AppHandle) -> bool {
    load_remote_control(&app)
}

/// B433: Settings moves the default for new sessions. Returns what the next spawn will do.
#[tauri::command]
pub async fn remote_control_default_set(app: tauri::AppHandle, on: bool) -> Result<bool, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("app config dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    let path = dir.join(REMOTE_CONTROL_SETTING_FILE);
    crate::atomic_write::write_atomic(&path, if on { "on" } else { "off" })
        .map_err(|e| format!("write {}: {e}", path.display()))?;
    log::info!("B433: new sessions start with Remote Control = {on}");
    Ok(load_remote_control(&app))
}

/// B274 (b): the marker (in the app's config folder) that the one-time Remote Control migration has
/// run on this install. Written on the first start of a version with the opt-in default, whether or
/// not a config existed then, so a config created afterwards is a new one (absent = off).
const REMOTE_CONTROL_MARKER: &str = "remote-control-opt-in.migrated";

/// Run [`migrate_remote_control`] against this install's live config (startup, before any spawn).
pub(crate) fn migrate_remote_control_once(app: &tauri::AppHandle) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let config = app_config_candidates(app).into_iter().find(|p| p.exists());
    match migrate_remote_control(&dir.join(REMOTE_CONTROL_MARKER), config.as_deref()) {
        Ok(true) => log::info!(
            "remote_control: true written into {config:?} once (B274: it was on by default, it stays on)"
        ),
        Ok(false) => {}
        Err(e) => log::warn!("remote_control migration skipped (retried next start): {e}"),
    }
}

/// B274 (b): Remote Control used to be ON when the key was absent. An install whose config predates
/// the opt-in default (it exists, has no `remote_control` key, and the marker is not there yet) gets
/// `remote_control: true` written, so the owner's sessions behave as before; then the marker. A
/// fresh install has no config at the first start: only the marker is written, and its config,
/// whenever it appears, reads absent = off. Returns whether the config was changed. An unparsable
/// config is left alone and the marker is NOT written (the next start tries again).
pub(crate) fn migrate_remote_control(marker: &Path, config: Option<&Path>) -> Result<bool, String> {
    if marker.exists() {
        return Ok(false);
    }
    let mut wrote = false;
    if let Some(path) = config {
        let body = std::fs::read_to_string(path).map_err(|e| format!("read {path:?}: {e}"))?;
        let parsed: AgentsFile = serde_yaml::from_str(&body).map_err(|e| format!("parse {path:?}: {e}"))?;
        if parsed.remote_control.is_none() {
            let updated = with_remote_control_on(&body, parsed)?;
            let written = crate::atomic_write::write_atomic(path, updated);
            invalidate_config_cache();
            written.map_err(|e| format!("write {path:?}: {e}"))?;
            wrote = true;
        }
    }
    if let Some(dir) = marker.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create_dir_all {dir:?}: {e}"))?;
    }
    std::fs::write(
        marker,
        "Remote Control opt-in migration done (B274); delete to run it again.\n",
    )
    .map_err(|e| format!("write {marker:?}: {e}"))?;
    Ok(wrote)
}

/// The config text with `remote_control: true` added. Appended as a line, so the user's comments
/// and key order survive; if the result does not read back as the same file plus the key (an
/// unusual layout), the file is re-serialised instead.
fn with_remote_control_on(body: &str, parsed: AgentsFile) -> Result<String, String> {
    let mut text = body.to_string();
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(
        "# Written once on upgrade: Remote Control stays on for this install (absent = off since B274).\n\
         remote_control: true\n",
    );
    let same = serde_yaml::from_str::<AgentsFile>(&text).is_ok_and(|f| {
        f.remote_control == Some(true)
            && f.agents.len() == parsed.agents.len()
            && f.pty_host == parsed.pty_host
            && f.registry_imported == parsed.registry_imported
            && f.launcher == parsed.launcher
    });
    if same {
        return Ok(text);
    }
    let mut file = parsed;
    file.remote_control = Some(true);
    serde_yaml::to_string(&file).map_err(|e| format!("serialize: {e}"))
}

pub(crate) fn app_config_candidates(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut paths = vec![];
    if let Ok(dir) = app.path().app_config_dir() {
        paths.push(dir.join("agents-config.yaml"));
    }
    if let Some(cwd) = std::env::current_dir()
        .ok()
        .filter(|_| crate::path::LISTS_FROM_CWD)
    {
        paths.push(cwd.join("agents-config.yaml"));
        // Dev convenience: when cargo run from src-tauri/, config lives one level up.
        paths.push(cwd.join("..").join("agents-config.yaml"));
    }
    paths
}

pub(crate) fn default_agents() -> Vec<AgentConfig> {
    vec![AgentConfig {
        id: "example-agent".into(),
        label: "Example agent".into(),
        working_dir: "projects/example-agent".into(),
        locked: false,
        locked_reason: None,
        user_added: false,
        color: None,
        quick_actions: Vec::new(),
    }]
}

#[tauri::command(async)]
pub(crate) fn list_agents(app: tauri::AppHandle) -> Result<Vec<AgentConfig>, String> {
    load_agents_config(&app)
}

/// Open `agents-config.yaml` in the OS default editor.
/// Cross-platform: Windows (start), macOS (open), Linux (xdg-open).
/// Session 106 — KNOWN_ISSUES fix "Command palette is missing open-agent-config".
#[tauri::command(async)]
pub(crate) fn open_agent_config(app: tauri::AppHandle) -> Result<String, String> {
    let candidates = app_config_candidates(&app);
    let target = candidates.iter().find(|p| p.exists()).cloned().ok_or_else(|| {
        "agents-config.yaml not found in any candidate path (APPCONFIG / cwd / cwd-up). \
             Copy agents-config.example.yaml to agents-config.yaml first, or open it via the file explorer."
            .to_string()
    })?;

    let target_str = target.to_string_lossy().to_string();

    // s382 A8: silent_command — the bare cmd.exe spawn flashed a console window (B13.1 class).
    #[cfg(target_os = "windows")]
    let result = {
        let mut c = silent_command("cmd");
        c.args(["/C", "start", "", &target_str]);
        c.spawn()
    };

    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&target_str).spawn();

    #[cfg(target_os = "linux")]
    let result = std::process::Command::new("xdg-open").arg(&target_str).spawn();

    result
        .map(|_| target_str)
        .map_err(|e| format!("Failed to open editor: {e}"))
}

#[cfg(test)]
mod repo_registry_switch_tests {
    use super::repo_registry_allowed;

    // T1823 (s849): the audit instance walked up from its cwd into the owner's real agents.toml and
    // listed his 11 agents — one click there opened a session in his real checkout.
    #[test]
    fn the_audit_identity_never_reads_the_repo_registry_by_default() {
        assert!(!repo_registry_allowed("com.example.launcher-audit", None));
    }

    #[test]
    fn the_normal_identity_keeps_reading_it() {
        assert!(repo_registry_allowed("com.example.launcher", None));
    }

    #[test]
    fn the_env_switch_wins_either_way() {
        assert!(repo_registry_allowed("com.example.launcher-audit", Some("1")));
        assert!(!repo_registry_allowed("com.example.launcher", Some("0")));
        // Anything else is no opinion - the identifier decides.
        assert!(!repo_registry_allowed("x-audit", Some("maybe")));
    }
}

#[cfg(test)]
mod tests {
    use super::{import_registry, import_registry_into};
    use crate::{AgentConfig, RegistryEntry};
    use std::collections::HashMap;
    use std::path::PathBuf;

    fn reg(path: &str, status: &str, priority: i32) -> RegistryEntry {
        RegistryEntry {
            path: path.into(),
            status: status.into(),
            priority,
            color: None,
            quick_actions: Vec::new(),
        }
    }

    fn yaml_agent(id: &str) -> AgentConfig {
        let mut a = crate::projects::make_project(id.into(), "yaml-label".into(), "yaml-path".into());
        a.locked_reason = Some("own".into());
        a
    }

    fn registry(pairs: Vec<(&str, RegistryEntry)>) -> HashMap<String, RegistryEntry> {
        pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lc-t1862-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The owner's registry as it is shaped today: priorities, a colour, quick actions, spawn
    /// defaults, one on-hold and one disabled entry.
    fn owners_like_registry() -> HashMap<String, RegistryEntry> {
        let mut tutor = reg("apps/tutor", "active", 5);
        tutor.color = Some("green".into());
        tutor.quick_actions = vec!["/lesson".into()];
        registry(vec![
            ("main", reg("apps/main", "active", 1)),
            ("second", reg("apps/second", "active", 2)),
            ("tutor", tutor),
            ("paused", reg("apps/paused", "on-hold", 6)),
            ("old", reg("apps/old", "disabled", 99)),
        ])
    }

    #[test]
    fn import_keeps_order_path_colour_and_drops_disabled() {
        let out = import_registry(owners_like_registry(), vec![yaml_agent("mine")]);
        let ids: Vec<&str> = out.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["main", "second", "tutor", "paused", "mine"]);
        let tutor = &out[2];
        assert_eq!(tutor.label, "tutor");
        assert_eq!(tutor.working_dir, "apps/tutor");
        assert_eq!(tutor.color.as_deref(), Some("green"));
        assert_eq!(tutor.quick_actions, vec!["/lesson".to_string()]);
        // Owner principle 2026-09-28: a legacy registry's `[<id>.defaults]` is no longer imported;
        // the project's own Claude Code settings decide its model, effort and permissions.
        // Nothing is locked by the registry any more, and every project is the user's own.
        assert!(out.iter().all(|c| c.user_added && !c.locked));
    }

    #[test]
    fn an_entry_the_config_already_had_keeps_its_own_name_and_settings() {
        let mut mine = yaml_agent("main");
        mine.label = "Main (renamed)".into();
        let out = import_registry(owners_like_registry(), vec![mine]);
        let main = out.iter().find(|c| c.id == "main").unwrap();
        assert_eq!(main.label, "Main (renamed)");
        assert_eq!(main.locked_reason.as_deref(), Some("own"));
        assert_eq!(main.working_dir, "apps/main");
        assert_eq!(out.iter().filter(|c| c.id == "main").count(), 1);
    }

    #[test]
    fn a_disabled_registry_entry_stays_hidden_even_with_a_config_copy() {
        let out = import_registry(owners_like_registry(), vec![yaml_agent("old")]);
        assert!(out.iter().all(|c| c.id != "old"));
    }

    #[test]
    fn without_a_registry_nothing_is_imported_and_nothing_written() {
        let dir = scratch("none");
        let target = dir.join("agents-config.yaml");
        assert_eq!(import_registry_into(&target, HashMap::new).unwrap(), None);
        assert!(
            !target.exists(),
            "a stranger's machine must not get a config file"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_import_runs_once_and_the_registry_is_never_read_again() {
        let dir = scratch("once");
        let target = dir.join("agents-config.yaml");
        std::fs::write(
            &target,
            "agents:\n- id: mine\n  label: mine\n  working_dir: /somewhere/mine\n",
        )
        .unwrap();

        assert_eq!(
            import_registry_into(&target, owners_like_registry).unwrap(),
            Some(5)
        );
        let body = std::fs::read_to_string(&target).unwrap();
        assert!(body.contains("registry_imported: true"));
        assert!(body.contains("color: green"));

        // The imported projects are ordinary entries: removing one sticks.
        let mut file: crate::AgentsFile = serde_yaml::from_str(&body).unwrap();
        file.agents.retain(|a| a.id != "second");
        std::fs::write(&target, serde_yaml::to_string(&file).unwrap()).unwrap();

        let never = || -> HashMap<String, RegistryEntry> { panic!("the registry was read after the import") };
        assert_eq!(import_registry_into(&target, never).unwrap(), None);
        let after: crate::AgentsFile =
            serde_yaml::from_str(&std::fs::read_to_string(&target).unwrap()).unwrap();
        let ids: Vec<&str> = after.agents.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, vec!["main", "tutor", "paused", "mine"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_legacy_registry_without_optional_keys_parses() {
        let parsed: HashMap<String, RegistryEntry> = toml::from_str("[a]\npath = \"p/a\"\n").unwrap();
        assert_eq!(parsed["a"].status, "active");
        assert_eq!(parsed["a"].priority, 99);
    }

    /// s841 / D-399 - a FRESH install (no `agents-config.yaml` anywhere) must not skip permissions.
    ///
    /// The publishability gate's item 13 named the old default the reason a stranger could not run
    /// this safely: `--dangerously-skip-permissions` was passed unless a config file said
    /// otherwise, so the first thing a new user got was a session allowed to do anything. Turning
    /// it on is now a deliberate line in their own config.
    #[test]
    fn a_fresh_install_does_not_skip_permissions() {
        // Owner principle 2026-09-28: no launcher-side permission default at all; a spawn with no
        // permission chosen for it passes no permission flag, so Claude Code's settings decide.
        assert!(crate::model::permission_args("").is_empty());
    }
}

#[cfg(test)]
pub(crate) mod config_cache_tests {
    use super::ConfigCache;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::Ordering;
    use std::sync::Arc;

    pub(crate) fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("b373-cache-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    pub(crate) fn mtime(path: &Path) -> std::time::SystemTime {
        std::fs::metadata(path).unwrap().modified().unwrap()
    }

    /// Put a file's modified time back, so only the content differs from what the cache saw.
    pub(crate) fn set_mtime(path: &Path, t: std::time::SystemTime) {
        std::fs::OpenOptions::new()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(t)
            .unwrap();
    }

    fn config(label: &str) -> String {
        format!("agents:\n- id: alpha\n  label: {label}\n  working_dir: /mock/alpha\n")
    }

    fn label(cache: &ConfigCache, candidates: &[PathBuf]) -> String {
        cache.load(candidates).unwrap().unwrap().agents[0].label.clone()
    }

    #[test]
    fn an_unchanged_file_is_read_and_parsed_once() {
        let dir = scratch();
        let path = dir.join("agents-config.yaml");
        std::fs::write(&path, config("one")).unwrap();
        let cache = ConfigCache::new();
        let candidates = vec![path];
        let first = cache.load(&candidates).unwrap().unwrap();
        for _ in 0..20 {
            let again = cache.load(&candidates).unwrap().unwrap();
            assert!(Arc::ptr_eq(&first, &again), "a hit hands back the same parse");
        }
        assert_eq!(cache.reloads.load(Ordering::Relaxed), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_changed_length_or_modified_time_reloads() {
        let dir = scratch();
        let path = dir.join("agents-config.yaml");
        std::fs::write(&path, config("one")).unwrap();
        let cache = ConfigCache::new();
        let candidates = vec![path.clone()];
        assert_eq!(label(&cache, &candidates), "one");
        // Another length.
        std::fs::write(&path, config("three")).unwrap();
        assert_eq!(label(&cache, &candidates), "three");
        // The same length, a later modified time (an edit made outside the app).
        let before = mtime(&path);
        std::fs::write(&path, config("seven")).unwrap();
        set_mtime(&path, before + std::time::Duration::from_secs(2));
        assert_eq!(label(&cache, &candidates), "seven");
        assert_eq!(cache.reloads.load(Ordering::Relaxed), 3);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalidate_reloads_a_write_the_stamp_cannot_see() {
        let dir = scratch();
        let path = dir.join("agents-config.yaml");
        std::fs::write(&path, config("one")).unwrap();
        let cache = ConfigCache::new();
        let candidates = vec![path.clone()];
        assert_eq!(label(&cache, &candidates), "one");
        let before = mtime(&path);
        std::fs::write(&path, config("two")).unwrap();
        set_mtime(&path, before);
        assert_eq!(
            label(&cache, &candidates),
            "one",
            "same length and time: the stamp alone cannot tell"
        );
        cache.invalidate();
        assert_eq!(label(&cache, &candidates), "two");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn no_file_is_none_and_a_higher_candidate_that_appears_wins() {
        let dir = scratch();
        let first = dir.join("a").join("agents-config.yaml");
        let second = dir.join("agents-config.yaml");
        let cache = ConfigCache::new();
        let candidates = vec![first.clone(), second.clone()];
        assert!(cache.load(&candidates).unwrap().is_none());
        std::fs::write(&second, config("second")).unwrap();
        assert_eq!(label(&cache, &candidates), "second");
        std::fs::create_dir_all(first.parent().unwrap()).unwrap();
        std::fs::write(&first, config("first")).unwrap();
        assert_eq!(label(&cache, &candidates), "first");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_parse_error_is_returned_and_not_cached() {
        let dir = scratch();
        let path = dir.join("agents-config.yaml");
        std::fs::write(&path, "agents: [unclosed\n").unwrap();
        let cache = ConfigCache::new();
        let candidates = vec![path.clone()];
        assert!(cache.load(&candidates).is_err());
        std::fs::write(&path, config("fixed")).unwrap();
        assert_eq!(label(&cache, &candidates), "fixed");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod remote_control_setting_tests {
    use super::resolve_remote_control;

    #[test]
    fn b433_the_settings_choice_wins_then_the_config_key_then_off() {
        assert!(resolve_remote_control(Some("on"), Some(false)));
        assert!(!resolve_remote_control(Some("off\n"), Some(true)));
        assert!(resolve_remote_control(None, Some(true)));
        assert!(!resolve_remote_control(None, None));
        // an unreadable file is "never moved"
        assert!(resolve_remote_control(Some("maybe"), Some(true)));
    }
}

#[cfg(test)]
mod remote_control_opt_in_tests {
    use super::migrate_remote_control;
    use crate::AgentsFile;
    use std::path::PathBuf;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("b274-rc-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn read(path: &std::path::Path) -> AgentsFile {
        serde_yaml::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    const OLD_CONFIG: &str =
        "# my projects\nagents:\n- id: alpha\n  label: Alpha\n  working_dir: /opt/alpha\npty_host: host\n";

    #[test]
    fn an_existing_config_without_the_key_stays_on() {
        let dir = scratch();
        let config = dir.join("agents-config.yaml");
        std::fs::write(&config, OLD_CONFIG).unwrap();
        let marker = dir.join("marker");
        assert_eq!(migrate_remote_control(&marker, Some(&config)), Ok(true));
        let after = std::fs::read_to_string(&config).unwrap();
        assert!(
            after.starts_with(OLD_CONFIG),
            "the user's text and comments are kept: {after}"
        );
        let file = read(&config);
        assert_eq!(file.remote_control, Some(true));
        assert_eq!(file.agents.len(), 1);
        assert_eq!(file.pty_host.as_deref(), Some("host"));
        assert!(marker.exists());
        // Once only: a second start changes nothing.
        assert_eq!(migrate_remote_control(&marker, Some(&config)), Ok(false));
        assert_eq!(std::fs::read_to_string(&config).unwrap(), after);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_config_created_after_the_first_start_stays_off() {
        let dir = scratch();
        let marker = dir.join("marker");
        // A fresh install: no config at the first start.
        assert_eq!(migrate_remote_control(&marker, None), Ok(false));
        assert!(marker.exists());
        // The user adds a project later: the config appears without the key...
        let config = dir.join("agents-config.yaml");
        std::fs::write(&config, OLD_CONFIG).unwrap();
        // ...and a later start leaves it absent, which reads as off.
        assert_eq!(migrate_remote_control(&marker, Some(&config)), Ok(false));
        assert_eq!(read(&config).remote_control, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_explicit_choice_is_never_touched() {
        let dir = scratch();
        let config = dir.join("agents-config.yaml");
        let body = "agents: []\nremote_control: false\n";
        std::fs::write(&config, body).unwrap();
        let marker = dir.join("marker");
        assert_eq!(migrate_remote_control(&marker, Some(&config)), Ok(false));
        assert_eq!(std::fs::read_to_string(&config).unwrap(), body);
        assert!(marker.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unparsable_config_is_left_alone_and_retried() {
        let dir = scratch();
        let config = dir.join("agents-config.yaml");
        std::fs::write(&config, "agents: [unclosed\n").unwrap();
        let marker = dir.join("marker");
        assert!(migrate_remote_control(&marker, Some(&config)).is_err());
        assert!(!marker.exists());
        assert_eq!(std::fs::read_to_string(&config).unwrap(), "agents: [unclosed\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_layout_the_appended_line_would_break_is_reserialised() {
        let dir = scratch();
        let config = dir.join("agents-config.yaml");
        // A flow mapping: an appended block key would not parse.
        std::fs::write(&config, "{agents: [], pty_host: direct}").unwrap();
        let marker = dir.join("marker");
        assert_eq!(migrate_remote_control(&marker, Some(&config)), Ok(true));
        let file = read(&config);
        assert_eq!(file.remote_control, Some(true));
        assert_eq!(file.pty_host.as_deref(), Some("direct"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
