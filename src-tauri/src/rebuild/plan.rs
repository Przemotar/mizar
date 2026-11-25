//! The file moves an install, a rollback and a slot restore make, per OS, and running them.
//! B83: split out of `rebuild.rs`; every item is re-exported from `crate::rebuild`.

use super::*;

/// The three install shapes, an explicit enum (not `cfg!`) so every platform's plan is testable
/// on every platform.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Os {
    Mac,
    Windows,
    Linux,
}

/// One install action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Step {
    /// A previous `<path>` backup is still there - move it aside with a timestamp (no-op when absent),
    /// so the only known-good copy is never overwritten by a second update.
    RotateBackup { path: String },
    /// Rename, never delete: frees the install slot AND leaves the rollback copy.
    Rename { from: String, to: String },
    /// Recursive copy of the fresh artifact into the install slot.
    Copy { from: String, to: String },
    /// Restart the app so the new code is the code in memory.
    Restart,
    /// T1770 F14 - Windows, BEFORE the build: rename the running `.exe` aside (`<path>.bak-<stamp>`).
    /// A running image can be renamed but not overwritten, so the build writes a new file at the slot.
    FreeRunningSlot { path: String },
    /// The undo of `FreeRunningSlot` when the build fails: whatever the build left at `slot` goes to
    /// `<slot>.failed-<stamp>` (evidence, never deleted) and the backup is renamed back.
    RestoreSlot { slot: String, backup: String },
    /// Windows, at the very end: relaunch through a detached one-line script in a NEW VISIBLE console
    /// (no `Read-Host`, a per-attempt script path), then exit. Returned, not performed.
    RelaunchDetached { exe: String },
    /// The running binary IS the build output (dev run, or a shortcut pointing at `target/`):
    /// the build already replaced it, so a restart is the entire install.
    AlreadyInPlace,
    /// Nothing can be installed and we say why instead of pretending success.
    CannotInstall { reason: String },
    /// T1843 (Windows): swap a file that ships beside the app (`claude-session-host.exe`) for the
    /// fresh build's, so a rebuilt copy never runs a stale host. Skipped when `from` was not built.
    /// An existing `to` becomes `<to>.old` (a previous `.old` rotated aside) for the rollback.
    ReplaceSidecar { from: String, to: String },
    /// The undo of `ReplaceSidecar`: `<path>.old` back into place, the replaced file kept as
    /// `<path>.failed-<stamp>`. No-op when there is no `<path>.old` (nothing was swapped).
    RestoreSidecar { path: String },
}

/// `name` in the directory that holds `path`. String-only (either separator) so the Windows plan
/// is testable on every platform.
pub(super) fn sibling(path: &str, name: &str) -> String {
    match path.rfind(['\\', '/']) {
        Some(i) => format!("{}{}", &path[..=i], name),
        None => name.to_string(),
    }
}

/// macOS: the `.app` bundle containing this executable
/// (`…/Claude Launcher.app/Contents/MacOS/claude-launcher` -> `…/Claude Launcher.app`).
/// `None` for a bare binary (`cargo run`, `target/release/`): no bundle to swap.
pub(crate) fn mac_bundle_root(exe: &str) -> Option<String> {
    Path::new(exe)
        .ancestors()
        .find(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.to_ascii_lowercase().ends_with(".app"))
        })
        .map(|p| p.to_string_lossy().to_string())
}

/// Are these two paths the same file? macOS (APFS default) and Windows are case-insensitive;
/// otherwise the artifact could be copied onto itself.
pub(super) fn same_path(a: &str, b: &str, os: Os) -> bool {
    let norm = |s: &str| s.trim_end_matches('/').trim_end_matches('\\').to_string();
    let (a, b) = (norm(a), norm(b));
    match os {
        Os::Linux => a == b,
        Os::Mac | Os::Windows => a.eq_ignore_ascii_case(&b),
    }
}

/// The install plan: what has to happen to put `artifact` where `running_exe` was launched from.
/// Pure (no IO, clock or platform detection), so the sequencing is tested.
pub(crate) fn plan_install(running_exe: &str, artifact: &str, os: Os) -> Vec<Step> {
    // The slot we install INTO: on macOS the whole `.app` bundle, elsewhere the binary itself.
    let slot = match os {
        Os::Mac => match mac_bundle_root(running_exe) {
            Some(b) => b,
            None => {
                return vec![Step::CannotInstall {
                    reason: format!(
                        "the running binary ({running_exe}) is not inside a .app bundle, so the \
                         freshly built bundle has nowhere to go. Copy it to ~/Applications by hand \
                         once; updates from inside the app work from there on."
                    ),
                }]
            }
        },
        // T1770 F14: the app stays open and only the RELAUNCH is detached (a process cannot re-exec
        // into the binary it runs from with a visible failure window).
        Os::Windows => running_exe.to_string(),
        Os::Linux => running_exe.to_string(),
    };

    if same_path(&slot, artifact, os) {
        // The build wrote straight into the slot `plan_prebuild` freed; only the relaunch is left.
        return match os {
            Os::Windows => vec![Step::AlreadyInPlace, Step::RelaunchDetached { exe: slot }],
            _ => vec![Step::AlreadyInPlace, Step::Restart],
        };
    }

    let backup = format!("{slot}.old");
    let mut plan = vec![
        Step::RotateBackup { path: backup.clone() },
        Step::Rename {
            from: slot.clone(),
            to: backup,
        },
        Step::Copy {
            from: artifact.to_string(),
            to: slot.clone(),
        },
    ];
    match os {
        Os::Windows => {
            // T1843: the session host ships beside the exe; an updated launcher next to an old
            // host would spawn sessions on a stale protocol.
            plan.push(Step::ReplaceSidecar {
                from: sibling(artifact, crate::host_client::HOST_EXE),
                to: sibling(&slot, crate::host_client::HOST_EXE),
            });
            plan.push(Step::RelaunchDetached { exe: slot });
        }
        _ => plan.push(Step::Restart),
    }
    plan
}

/// T1770 F14 - what has to happen BEFORE the build, on Windows only.
///
/// The app must stay open and show the build (a detached PowerShell blocked on `Read-Host` after a
/// failed build left no launcher and no message), so the linker needs a free `claude-launcher.exe`
/// while it still runs. Windows allows RENAMING a running image, so one rename frees the slot.
/// Only when the running binary IS the build output (`target/release/`); otherwise this is empty.
pub(crate) fn plan_prebuild(running_exe: &str, artifact: &str, os: Os) -> Vec<Step> {
    if os != Os::Windows || !same_path(running_exe, artifact, os) {
        return Vec::new();
    }
    let mut steps = vec![Step::FreeRunningSlot {
        path: running_exe.to_string(),
    }];
    // The build also rewrites files beside the exe that a live session keeps loaded (the session
    // host, T1819, and its ConPTY pair); overwriting fails with os error 32 (s851: `conpty.dll`), so
    // they are renamed aside too. String split, not `Path::parent`: pure and testable on any host.
    if let Some(sep) = running_exe.rfind(['\\', '/']) {
        let (dir, sep_char) = (&running_exe[..sep], &running_exe[sep..sep + 1]);
        for name in LOCKED_SIBLINGS_WINDOWS {
            steps.push(Step::FreeRunningSlot {
                path: format!("{dir}{sep_char}{}", name.replace('/', sep_char)),
            });
        }
    }
    steps
}

/// Files in the build output that a running session host holds open on Windows.
pub(super) const LOCKED_SIBLINGS_WINDOWS: [&str; 3] =
    ["claude-session-host.exe", "conpty.dll", "x64/OpenConsole.exe"];

/// The undo of `plan_prebuild`, for a build that failed after the slot was freed. Pure: the order
/// (half-built file aside FIRST, then the backup back) is a test.
pub(crate) fn plan_restore_slot(slot: &str, backup: &str) -> Vec<Step> {
    vec![Step::RestoreSlot {
        slot: slot.to_string(),
        backup: backup.to_string(),
    }]
}

/// Perform `Step::FreeRunningSlot` and say WHERE the binary went, so the caller can put it back.
/// `Ok(None)` = there was nothing at `path` to move.
pub(super) fn free_running_slot(path: &str) -> Result<Option<String>, String> {
    let p = Path::new(path);
    match slot_state(std::fs::symlink_metadata(p).map(|_| ())) {
        SlotState::Empty => return Ok(None),
        SlotState::Unreadable(e) => return Err(slot_unreadable_message(path, &e)),
        SlotState::Present => {}
    }
    let aside = format!("{path}.bak-{}", stamp());
    std::fs::rename(p, &aside).map_err(|e| format!("free the running slot {path} → {aside}: {e}"))?;
    log::info!("rebuild: running binary renamed to {aside}; the slot is free for the build");
    Ok(Some(aside))
}

/// What a probe of a slot found. B200: `Path::exists()` folds every error into "absent", but a
/// running image whose name was deleted under it (a `cargo clean` while the app runs) stays
/// delete-pending on Windows: the probe answers access denied, the rename was skipped, and the
/// linker then failed on the name with a "could not compile" that sent the operator to the code.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SlotState {
    Present,
    Empty,
    Unreadable(String),
}

/// Pure: the probe's result, read. Only NotFound is "nothing there".
pub(crate) fn slot_state(probe: std::io::Result<()>) -> SlotState {
    match probe {
        Ok(()) => SlotState::Present,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => SlotState::Empty,
        Err(e) => SlotState::Unreadable(e.to_string()),
    }
}

/// The stop message for an unreadable slot. `rebuild-stages.ts` matches "removed while the app
/// runs" to title it; keep the phrase.
pub(crate) fn slot_unreadable_message(path: &str, err: &str) -> String {
    format!(
        "the running app's file {path} cannot be opened ({err}): it was most likely removed while \
         the app runs (for example by `cargo clean`). Close the app, open it again, then update. \
         Nothing was built or changed."
    )
}

/// s836 point I - how many old copies of the app may pile up beside it (MEASURED: 8 `.bak-*`
/// bundles plus 4 `.old-*` rotations had accumulated). Two: the last good build and the one before.
pub(crate) const KEEP_BACKUPS: usize = 2;

/// Which backup copies to move aside, given `(name, modified-epoch-secs)`: all but the `keep`
/// NEWEST. Pure. Matches `<slot>.bak-<stamp>` (mac installer) and `<slot>.old-<stamp>`
/// (`Step::RotateBackup`); the live `<slot>` and `<slot>.old` (the rollback target) never are.
pub(crate) fn backups_to_quarantine(
    slot_name: &str,
    mut entries: Vec<(String, u64)>,
    keep: usize,
) -> Vec<String> {
    let bak = format!("{slot_name}.bak-");
    let old = format!("{slot_name}.old-");
    entries.retain(|(name, _)| name.starts_with(&bak) || name.starts_with(&old));
    // newest first
    entries.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));
    entries.into_iter().skip(keep).map(|(name, _)| name).collect()
}

/// MOVE the extra backups into `<state dir>/_to_delete/` (`~/.claude-launcher` for the shipped
/// identity; `app_identity`), never `rm` (the repo's quarantine
/// rule). Errors are logged, never fatal: a full disk must not stop an update that already built.
pub(crate) fn quarantine_old_backups(slot: &Path, keep: usize) -> Vec<String> {
    let (Some(dir), Some(name)) = (slot.parent(), slot.file_name().and_then(|n| n.to_str())) else {
        return Vec::new();
    };
    let Ok(read) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let entries: Vec<(String, u64)> = read
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let n = e.file_name().to_str()?.to_string();
            let secs = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            Some((n, secs))
        })
        .collect();
    let doomed = backups_to_quarantine(name, entries, keep);
    if doomed.is_empty() {
        return doomed;
    }
    let Some(quarantine) = crate::app_identity::state_dir().map(|d| d.join("_to_delete")) else {
        return Vec::new();
    };
    if let Err(e) = std::fs::create_dir_all(&quarantine) {
        log::warn!("backup quarantine: cannot create {quarantine:?}: {e}");
        return Vec::new();
    }
    let mut moved = Vec::new();
    for n in doomed {
        let from = dir.join(&n);
        let to = quarantine.join(&n);
        match std::fs::rename(&from, &to) {
            Ok(()) => {
                log::info!("backup quarantine: {n} moved to {}", quarantine.display());
                moved.push(n);
            }
            Err(e) => log::warn!("backup quarantine: {n} not moved: {e}"),
        }
    }
    moved
}

/// The reverse of a swap: put `<slot>.old` back. Used by the rollback the pending-update marker
/// offers after a build that could not boot.
pub(crate) fn plan_rollback(slot: &str, os: Os) -> Vec<Step> {
    let backup = format!("{slot}.old");
    let mut plan = vec![
        // The broken new bundle is moved aside, never deleted — it is the evidence for the bug.
        Step::Rename {
            from: slot.to_string(),
            to: format!("{slot}.failed"),
        },
        Step::Rename {
            from: backup,
            to: slot.to_string(),
        },
    ];
    if os == Os::Windows {
        // T1843: the host swapped in with the failed build goes back with it.
        plan.push(Step::RestoreSidecar {
            path: sibling(slot, crate::host_client::HOST_EXE),
        });
    }
    plan.push(Step::Restart);
    plan
}

// ---------------------------------------------------------------------------
// Front door — IO
// ---------------------------------------------------------------------------

pub(crate) fn current_os() -> Os {
    if cfg!(target_os = "windows") {
        Os::Windows
    } else if cfg!(target_os = "macos") {
        Os::Mac
    } else {
        Os::Linux
    }
}

/// Execute an install plan. Deliberately dumb: `plan_install` made every decision, so this runs
/// against a COPY in a temp dir. `Restart` is returned rather than performed.
pub(crate) fn run_plan(steps: &[Step]) -> Result<bool, String> {
    let mut restart = false;
    for step in steps {
        match step {
            Step::RotateBackup { path } => {
                let p = Path::new(path);
                if p.exists() {
                    let aside = format!("{path}-{}", stamp());
                    std::fs::rename(p, &aside).map_err(|e| format!("rotate {path} → {aside}: {e}"))?;
                    log::info!("rebuild: previous backup kept as {aside}");
                }
                // s836 point I: keep the two newest copies; MOVE the rest to `_to_delete/`.
                if let Some(slot) = Path::new(path).to_str().and_then(|s| s.strip_suffix(".old")) {
                    let moved = quarantine_old_backups(Path::new(slot), KEEP_BACKUPS);
                    if !moved.is_empty() {
                        log::info!("rebuild: quarantined {} old backup(s)", moved.len());
                    }
                }
            }
            Step::Rename { from, to } => {
                std::fs::rename(from, to).map_err(|e| format!("rename {from} → {to}: {e}"))?;
            }
            Step::Copy { from, to } => copy_tree(Path::new(from), Path::new(to))?,
            Step::Restart => restart = true,
            Step::AlreadyInPlace => {}
            Step::FreeRunningSlot { path } => {
                free_running_slot(path)?;
            }
            Step::RestoreSlot { slot, backup } => {
                let slot_path = Path::new(slot);
                if slot_path.exists() {
                    // Whatever the failed build left behind is evidence, not rubbish.
                    let aside = format!("{slot}.failed-{}", stamp());
                    std::fs::rename(slot_path, &aside)
                        .map_err(|e| format!("move the failed build {slot} → {aside}: {e}"))?;
                    log::info!("rebuild: failed build kept as {aside}");
                }
                std::fs::rename(backup, slot).map_err(|e| format!("restore {backup} → {slot}: {e}"))?;
                log::info!("rebuild: previous binary restored to {slot}");
            }
            Step::ReplaceSidecar { from, to } => {
                if !Path::new(from).is_file() {
                    log::info!("rebuild: {from} was not built, {to} left as it is");
                    continue;
                }
                if Path::new(to).exists() {
                    let old = format!("{to}.old");
                    if Path::new(&old).exists() {
                        let aside = format!("{old}-{}", stamp());
                        std::fs::rename(&old, &aside).map_err(|e| format!("rotate {old} → {aside}: {e}"))?;
                    }
                    std::fs::rename(to, &old).map_err(|e| format!("rename {to} → {old}: {e}"))?;
                }
                copy_tree(Path::new(from), Path::new(to))?;
                log::info!("rebuild: {to} replaced from {from}");
            }
            Step::RestoreSidecar { path } => {
                let old = format!("{path}.old");
                if !Path::new(&old).exists() {
                    continue;
                }
                if Path::new(path).exists() {
                    let aside = format!("{path}.failed-{}", stamp());
                    std::fs::rename(path, &aside).map_err(|e| format!("move {path} → {aside}: {e}"))?;
                }
                std::fs::rename(&old, path).map_err(|e| format!("restore {old} → {path}: {e}"))?;
                log::info!("rebuild: previous {path} restored");
            }
            // Returned, not performed - `install_rebuilt` owns the process and does the spawn.
            Step::RelaunchDetached { .. } => {}
            Step::CannotInstall { reason } => return Err(reason.clone()),
        }
    }
    Ok(restart)
}
