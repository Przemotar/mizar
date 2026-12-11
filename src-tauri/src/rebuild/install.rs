//! Installing a rebuilt launcher, confirming its first launch, rolling back, and opening a build log.
//! B83: split out of `rebuild.rs`; every item is re-exported from `crate::rebuild`.

use super::*;

/// Written BEFORE a swap, cleared by the first healthy start. Its presence at boot means the
/// previous update never reached a working UI — which is the only moment a rollback offer is
/// honest (a build that boots fine needs no offer, and a crash-loop cannot ask for one).
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct PendingUpdate {
    pub slot: String,
    pub backup: String,
    pub artifact: String,
    pub git_ref: String,
    pub at_epoch: u64,
}

pub(super) fn marker_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(log_dir(app)?.join("pending-update.json"))
}

/// B273: what to install comes from the server-side rebuild status (the build this process just
/// finished), never from IPC: a webview-supplied path copied over the running exe would install
/// any file the page names.
pub(crate) fn finished_build(state: &Mutex<RebuildStatus>) -> Result<(String, String), String> {
    let s = state.lock().map_err(|e| format!("rebuild status: {e}"))?;
    if s.running {
        return Err("the rebuild is still running".into());
    }
    s.outcome
        .as_ref()
        .map(|o| (o.artifact.clone(), o.git_ref.clone()))
        .ok_or_else(|| "no finished rebuild to install".into())
}

/// Install a finished rebuild: write the marker, run the plan, restart.
#[tauri::command]
pub(crate) async fn install_rebuilt(app: tauri::AppHandle) -> Result<String, String> {
    let (artifact, git_ref) = finished_build(&REBUILD_STATE)?;
    let running = std::env::current_exe()
        .map_err(|e| format!("current_exe: {e}"))?
        .display()
        .to_string();
    // Re-plan from the live state rather than trusting the plan that came back through the UI —
    // an IPC round-trip is not a place to keep the only copy of a filesystem mutation sequence.
    let plan = plan_install(&running, &artifact, current_os());
    if let Some(Step::CannotInstall { reason }) = plan.first() {
        return Err(reason.clone());
    }
    let slot = plan
        .iter()
        .find_map(|s| match s {
            Step::Rename { from, .. } => Some(from.clone()),
            _ => None,
        })
        .unwrap_or_else(|| running.clone());

    if plan.iter().any(|s| matches!(s, Step::Copy { .. })) {
        let marker = PendingUpdate {
            slot: slot.clone(),
            backup: format!("{slot}.old"),
            artifact: artifact.clone(),
            git_ref: git_ref.clone(),
            at_epoch: stamp().parse().unwrap_or(0),
        };
        let path = marker_path(&app)?;
        std::fs::write(&path, serde_json::to_string_pretty(&marker).unwrap_or_default())
            .map_err(|e| format!("write {path:?}: {e}"))?;
    }

    let restart = run_plan(&plan)?;
    log::info!("rebuild: installed {artifact} → {slot}");
    // T1770 F14 (Windows): the relaunch cannot happen in-process - we are still running from the
    // image that was renamed aside. A one-line detached script waits for this pid and starts the
    // new exe in a NEW VISIBLE CONSOLE, so a failure is on screen instead of in a hidden window.
    if let Some(Step::RelaunchDetached { exe }) =
        plan.iter().find(|s| matches!(s, Step::RelaunchDetached { .. }))
    {
        let script = crate::self_update::spawn_relaunch_script(std::process::id(), exe)?;
        log::info!("rebuild: relaunch script spawned ({script}); exiting");
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            crate::control_token::before_exit(&handle);
            handle.exit(0);
        });
        return Ok(slot);
    }
    if restart {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            // Let the IPC reply reach the UI before the process goes away.
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            crate::control_token::restart_app(&handle);
        });
    }
    Ok(slot)
}

/// Is there an update that never confirmed a healthy start?
#[tauri::command]
pub(crate) async fn pending_update(app: tauri::AppHandle) -> Result<Option<PendingUpdate>, String> {
    let path = marker_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let body = std::fs::read_to_string(&path).map_err(|e| format!("read {path:?}: {e}"))?;
    Ok(serde_json::from_str(&body).ok())
}

/// The UI reached a working state — this build is good, drop the marker.
#[tauri::command]
pub(crate) async fn confirm_launch_ok(app: tauri::AppHandle) -> Result<bool, String> {
    let path = marker_path(&app)?;
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("remove {path:?}: {e}"))?;
        log::info!("rebuild: update confirmed healthy, marker cleared");
        return Ok(true);
    }
    Ok(false)
}

/// Put the previous build back. The failed one is moved aside, not deleted.
#[tauri::command]
pub(crate) async fn rollback_update(app: tauri::AppHandle) -> Result<String, String> {
    let Some(marker) = pending_update(app.clone()).await? else {
        return Err("nothing to roll back — no pending update marker".into());
    };
    if !Path::new(&marker.backup).exists() {
        return Err(format!(
            "the backup {} is gone — nothing to restore",
            marker.backup
        ));
    }
    let restart = run_plan(&plan_rollback(&marker.slot, current_os()))?;
    let _ = std::fs::remove_file(marker_path(&app)?);
    if restart {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            crate::control_token::restart_app(&handle);
        });
    }
    Ok(marker.slot)
}

/// B273: the log must be a `.log` file inside `dir` after BOTH are canonicalised, so `..`, a
/// symlink or a differently spelled prefix cannot name a file elsewhere.
pub(crate) fn checked_build_log(dir: &Path, path: &str) -> Result<PathBuf, String> {
    crate::path::refuse_remote_path(path)?;
    let outside = || format!("{path} is not a rebuild log under {}", dir.display());
    let is_log = Path::new(path)
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("log"));
    if !is_log {
        return Err(outside());
    }
    let dir = dir.canonicalize().map_err(|_| outside())?;
    let target = Path::new(path)
        .canonicalize()
        .map_err(|_| format!("{path} is not there"))?;
    if !target.starts_with(&dir) || !target.is_file() {
        return Err(outside());
    }
    let canon_is_log = target.extension().is_some_and(|e| e.eq_ignore_ascii_case("log"));
    if !canon_is_log {
        return Err(outside());
    }
    // The path as given (now proven to be that log): a canonical Windows path is `\\?\`-prefixed,
    // which Explorer does not take.
    Ok(PathBuf::from(path))
}

/// Open a rebuild transcript in the OS viewer. Scoped to the app data dir on purpose: this takes a
/// path from the frontend, and "open whatever the UI says" is how a file-open helper becomes an
/// arbitrary-execution helper.
#[tauri::command]
pub(crate) async fn open_build_log(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let dir = log_dir(&app)?;
    let target = checked_build_log(&dir, &path)?;
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "windows")]
    let program = "explorer";
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let program = "xdg-open";
    crate::silent_command(program)
        .arg(&target)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("open {path}: {e}"))
}
