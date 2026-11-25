//! The build: its steps, pnpm, the streamed process output, the log, and the rebuild command.
//! B83: split out of `rebuild.rs`; every item is re-exported from `crate::rebuild`.

use super::*;

/// The pnpm invocations a rebuild runs, in order. Pure, so the SEQUENCE is a test rather than a
/// reading of the function that performs it.
///
/// s835: the install is unconditional. It used to run only when `node_modules` was absent, and the
/// scar is measured: `@xterm/addon-webgl` was added to package.json (8b7dab2a69) while the warm
/// `node_modules` predated it, so `tsc` failed with TS2307 and the rebuild died on a dependency a
/// seconds-long install would have placed. A warm `--frozen-lockfile` install costs seconds; a
/// build against a stale `node_modules` costs a bug report.
///
/// `pnpm build` before `tauri build`: `tauri build` runs it itself (beforeBuildCommand), but a
/// frontend `tsc` error can abort that step in ways the wrapper hides (rebuild hub § 1). Running it
/// first turns a silent stale-artifact build into an explicit, readable failure.
///
/// macOS gets `--bundles app` only: the DMG step (`bundle_dmg.sh`) fails on this machine (s830) and
/// a DMG is useless for a self-update. Elsewhere: no bundle at all, just the binary.
pub(crate) fn build_steps(os: Os) -> Vec<Vec<&'static str>> {
    vec![
        vec!["install", "--frozen-lockfile"],
        vec!["build"],
        match os {
            Os::Mac => vec!["tauri", "build", "--bundles", "app"],
            _ => vec!["tauri", "build", "--no-bundle"],
        },
    ]
}

/// GUI-launched apps get the MINIMAL system PATH (no shell profile) — the s703 class that already
/// bit `resolve_claude_path`. A build needs `pnpm`, `node` and `cargo`, none of which live there.
#[cfg(not(windows))]
pub(super) fn augment_path(cmd: &mut std::process::Command) {
    // s832: PREPEND (see crate::path::enrich_path) -- appending put /usr/bin/python3 (3.9) ahead
    // of homebrew python (3.14) on the session lane; the build lane has the same hazard.
    let inherited = std::env::var("PATH").unwrap_or_default();
    let home = dirs::home_dir();
    cmd.env(
        "PATH",
        crate::path::enrich_path(&inherited, home.as_deref(), true),
    );
}

#[cfg(windows)]
pub(super) fn augment_path(_cmd: &mut std::process::Command) {}

/// B156: the code-signing identity a macOS build signs with when the keychain holds one.
/// An ad-hoc signature is a new identity to macOS on every build, so each update forgot the folder
/// and privacy grants (macOS attributes the sessions' file access to the app). One stable local
/// certificate keeps them. The name is generic: a machine without it builds ad-hoc as before.
// Used only by the macOS build path and the tests; dead code in a Windows / Linux lib build.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const LOCAL_SIGNING_IDENTITY: &str = "Coorbit Local";

/// Whether `security find-identity -v -p codesigning` output lists [`LOCAL_SIGNING_IDENTITY`] as a
/// valid identity. `-v` already drops untrusted ones; the quoted match keeps a longer name out.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn lists_local_identity(find_identity: &str) -> bool {
    let quoted = format!("\"{LOCAL_SIGNING_IDENTITY}\"");
    find_identity
        .lines()
        .any(|l| l.contains(&quoted) && !l.contains("CSSMERR_"))
}

/// Point the Tauri CLI at the local identity (`APPLE_SIGNING_IDENTITY`) unless one is set already.
#[cfg(target_os = "macos")]
pub(super) fn apply_signing_identity(cmd: &mut std::process::Command) {
    if std::env::var_os("APPLE_SIGNING_IDENTITY").is_some() {
        return;
    }
    let listed = std::process::Command::new("/usr/bin/security")
        .args(["find-identity", "-v", "-p", "codesigning"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    if lists_local_identity(&listed) {
        cmd.env("APPLE_SIGNING_IDENTITY", LOCAL_SIGNING_IDENTITY);
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn apply_signing_identity(_cmd: &mut std::process::Command) {}

/// Find `pnpm` the same way `resolve_claude_path` finds claude: PATH first, then the well-known
/// install dirs a GUI process cannot see.
pub(super) fn resolve_pnpm() -> Result<PathBuf, String> {
    #[cfg(windows)]
    for name in ["pnpm.cmd", "pnpm.exe", "pnpm"] {
        if let Ok(p) = which::which(name) {
            return Ok(p);
        }
    }
    #[cfg(not(windows))]
    if let Ok(p) = which::which("pnpm") {
        return Ok(p);
    }
    let mut candidates = vec![
        PathBuf::from("/opt/homebrew/bin/pnpm"),
        PathBuf::from("/usr/local/bin/pnpm"),
    ];
    if let Some(home) = dirs::home_dir() {
        candidates.insert(0, home.join(".local").join("share").join("pnpm").join("pnpm"));
        candidates.insert(0, home.join(".local").join("bin").join("pnpm"));
    }
    candidates
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "pnpm not found in PATH or at any known install location".to_string())
}

/// Run one build command, streaming every stdout AND stderr line to the channel and the log.
/// Verdict comes from the child's exit status AND is recorded with the transcript — the build-log
/// discipline from the rebuild hub (`tsc` can abort a tauri build in ways a wrapper hides).
pub(super) fn run_streamed(
    program: &str,
    args: &[&str],
    dir: &Path,
    on: &Reporter,
    log: &mut std::fs::File,
) -> Result<(), String> {
    use std::io::Write;
    let pretty = format!("{program} {}", args.join(" "));
    let _ = writeln!(log, "\n$ {pretty}");
    let _ = on.send(RebuildEvent::Step { name: pretty.clone() });

    let mut cmd = crate::silent_command(program);
    cmd.args(args)
        .current_dir(dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    augment_path(&mut cmd);
    if args.first() == Some(&"tauri") {
        apply_signing_identity(&mut cmd);
    }
    let mut child = cmd.spawn().map_err(|e| format!("spawn `{pretty}`: {e}"))?;

    // stderr on its own thread: cargo writes all its progress there, so reading the two streams
    // sequentially would show nothing until the build finished — the exact opposite of the point.
    let err_pipe = child.stderr.take();
    let err_chan = on.clone();
    let err_thread = std::thread::spawn(move || {
        let mut collected = Vec::new();
        if let Some(p) = err_pipe {
            for line in BufReader::new(p).lines().map_while(Result::ok) {
                let _ = err_chan.send(RebuildEvent::Line { text: line.clone() });
                collected.push(line);
            }
        }
        collected
    });

    if let Some(p) = child.stdout.take() {
        for line in BufReader::new(p).lines().map_while(Result::ok) {
            let _ = on.send(RebuildEvent::Line { text: line.clone() });
            let _ = writeln!(log, "{line}");
        }
    }
    for line in err_thread.join().unwrap_or_default() {
        let _ = writeln!(log, "{line}");
    }

    let status = child.wait().map_err(|e| format!("wait `{pretty}`: {e}"))?;
    let _ = writeln!(log, "[exit {}]", status.code().unwrap_or(-1));
    if status.success() {
        Ok(())
    } else {
        Err(format!("`{pretty}` exited {}", status.code().unwrap_or(-1)))
    }
}

pub(super) fn stamp() -> String {
    // No chrono in this crate; epoch seconds are enough to make a backup name unique and sortable.
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_else(|_| "0".into())
}

pub(super) fn log_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {dir:?}: {e}"))?;
    Ok(dir)
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub(crate) struct RebuildOutcome {
    pub artifact: String,
    pub log_path: String,
    pub git_ref: String,
}

/// Build the launcher from its own checkout, streaming the transcript to the UI.
///
/// T1770 F14: Windows runs this path too now. It used to be refused ("the running .exe is locked")
/// and handed to a detached updater that quit the app first - which is exactly the behaviour the
/// owner reported as "Update closes the app and nothing happens". The lock is real but it is only
/// on OVERWRITING the image: `plan_prebuild` renames the running binary aside first, and the build
/// then links a new file into the freed slot while the app keeps running and showing the log.
#[tauri::command]
pub(crate) async fn rebuild_launcher(
    app: tauri::AppHandle,
    on_progress: Channel<RebuildEvent>,
) -> Result<RebuildReply, String> {
    let guard = match claim_or_attach(&REBUILD_RUNNING, &REBUILD_STATE, stamp().parse().unwrap_or(0)) {
        Ok(g) => g,
        Err(running) => return Ok(RebuildReply::AlreadyRunning(running)),
    };
    let on = Reporter {
        chan: on_progress,
        state: &REBUILD_STATE,
    };
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        rebuild_blocking(app, on)
    })
    .await
    .map_err(|e| format!("rebuild_launcher join: {e}"))?
    .map(RebuildReply::Built)
}

pub(super) fn rebuild_blocking(app: tauri::AppHandle, on: Reporter) -> Result<RebuildOutcome, String> {
    let os = current_os();
    let source_dir = launcher_source_dir(&app)?;
    let pnpm = resolve_pnpm()?;
    let pnpm = pnpm.to_string_lossy().to_string();
    let log_path = log_dir(&app)?.join(format!("rebuild-{}.log", stamp()));
    let mut log = std::fs::File::create(&log_path).map_err(|e| format!("create log: {e}"))?;
    let git_ref = source_ref(&source_dir);

    let _ = on.send(RebuildEvent::Started {
        source_dir: source_dir.display().to_string(),
        git_ref: git_ref.clone(),
        log_path: log_path.display().to_string(),
    });

    let finish = |on: &Reporter, r: Result<RebuildOutcome, String>| match r {
        Ok(o) => {
            let _ = on.send(RebuildEvent::Finished {
                ok: true,
                artifact: Some(o.artifact.clone()),
                error: None,
            });
            Ok(o)
        }
        Err(e) => {
            let _ = on.send(RebuildEvent::Finished {
                ok: false,
                artifact: None,
                error: Some(e.clone()),
            });
            Err(e)
        }
    };

    // s835: build the code that EXISTS, not the code that happens to be checked out. The repo root
    // is the same one `build_freshness` measures against (`source_repo_root`), so the badge and the
    // build can never disagree about which checkout is being brought up to date. `--ff-only`:
    // nothing is reset or merged, and a refusal FAILS the rebuild with the reason instead of
    // quietly building stale sources.
    match source_repo_root(&source_dir) {
        Some(repo_root) => {
            if let Err(e) = pull_before_build(&repo_root, &on, &mut log) {
                return finish(&on, Err(e));
            }
        }
        None => {
            return finish(
                &on,
                Err(format!(
                    "{} has no repo root above it, so the checkout cannot be brought up to date \
                     before building",
                    source_dir.display()
                )),
            )
        }
    }

    // T1770 F14 — Windows: free the link target before cargo needs it (see `plan_prebuild`).
    // Empty on every other platform and whenever the running binary is not the build output.
    let artifact_before = artifact_path(&app, &source_dir, os);
    // Which binaries were moved aside, and where to. Empty = nothing was moved, so there is nothing
    // to put back. Held across the build BECAUSE of the failure path: without it, a build that
    // dies after the rename leaves the owner's shortcut pointing at a path that no longer exists.
    let mut freed: Vec<(String, String)> = Vec::new();

    // Any failure from here on puts the previous binaries back in their slots before reporting - a
    // failed build must never cost the operator his launcher (fences: nothing is deleted, a
    // half-written new exe is moved aside as `.failed-<stamp>` and kept as evidence).
    let restore = |on: &Reporter, freed: &Vec<(String, String)>| {
        for (slot, backup) in freed {
            match run_plan(&plan_restore_slot(slot, backup)) {
                Ok(_) => {
                    let _ = on.send(RebuildEvent::Line {
                        text: format!(
                            "the build failed, so the previous version was put back at {slot} \
                         (nothing was deleted)"
                        ),
                    });
                }
                Err(e) => {
                    let _ = on.send(RebuildEvent::Line {
                        text: format!(
                            "could not put the previous version back at {slot}: {e} - it is still on \
                         disk at {backup}, rename it by hand"
                        ),
                    });
                }
            }
        }
    };

    if let Ok(running) = std::env::current_exe() {
        let running = running.display().to_string();
        let pre = plan_prebuild(&running, &artifact_before.display().to_string(), os);
        if !pre.is_empty() {
            let _ = on.send(RebuildEvent::Step {
                name: "moving the running binaries aside so the build can write new ones".into(),
            });
        }
        for step in &pre {
            let Step::FreeRunningSlot { path } = step else {
                continue;
            };
            match free_running_slot(path) {
                Ok(Some(backup)) => freed.push((path.clone(), backup)),
                Ok(None) => {}
                Err(e) => {
                    restore(&on, &freed);
                    return finish(&on, Err(e));
                }
            }
        }
    }

    for args in build_steps(os) {
        if let Err(e) = run_streamed(&pnpm, &args, &source_dir, &on, &mut log) {
            restore(&on, &freed);
            return finish(&on, Err(e));
        }
    }

    let artifact = artifact_path(&app, &source_dir, os);
    if !artifact.exists() {
        restore(&on, &freed);
        return finish(
            &on,
            Err(format!(
                "the build reported success but {} is not there — verdict from the artifact, not \
                 from an exit code (instrument honesty). Full transcript: {}",
                artifact.display(),
                log_path.display()
            )),
        );
    }
    // A sibling the build did not write again (e.g. the host is not part of this build) goes back
    // into its slot, so the next session still finds it.
    for (slot, backup) in &freed {
        if !Path::new(slot).exists() {
            if let Err(e) = std::fs::rename(backup, slot) {
                log::warn!("rebuild: could not put {backup} back at {slot}: {e}");
            }
        }
    }
    // B200: each successful build leaves one `.bak-*` per freed slot (the exe and its siblings);
    // keep the newest two, as the install's own rotation does (MEASURED: 14 copies of each).
    for (slot, _) in &freed {
        let moved = quarantine_old_backups(Path::new(slot), KEEP_BACKUPS);
        if !moved.is_empty() {
            log::info!("rebuild: quarantined {} old backup(s) of {slot}", moved.len());
        }
    }
    // The install plan is NOT computed here and shipped to the UI: `install_rebuilt` re-plans from
    // the live filesystem instead. An IPC round-trip is not a place to keep the only copy of a
    // sequence of filesystem mutations.
    finish(
        &on,
        Ok(RebuildOutcome {
            artifact: artifact.display().to_string(),
            log_path: log_path.display().to_string(),
            git_ref,
        }),
    )
}

// ---------------------------------------------------------------------------
// Front door — the install runner + the rollback marker
// ---------------------------------------------------------------------------

/// Recursive copy (a `.app` is a directory). `fs_extra` is not a dependency here and a bundle is
/// small, so a 20-line walk beats a new crate.
pub(super) fn copy_tree(from: &Path, to: &Path) -> Result<(), String> {
    if from.is_file() {
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("create {parent:?}: {e}"))?;
        }
        std::fs::copy(from, to).map_err(|e| format!("copy {from:?} → {to:?}: {e}"))?;
        // The executable bit does not survive a naive copy on every filesystem; carry the mode.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(from) {
                let _ =
                    std::fs::set_permissions(to, std::fs::Permissions::from_mode(meta.permissions().mode()));
            }
        }
        return Ok(());
    }
    std::fs::create_dir_all(to).map_err(|e| format!("create {to:?}: {e}"))?;
    for entry in std::fs::read_dir(from).map_err(|e| format!("read {from:?}: {e}"))? {
        let entry = entry.map_err(|e| format!("read entry in {from:?}: {e}"))?;
        copy_tree(&entry.path(), &to.join(entry.file_name()))?;
    }
    Ok(())
}
