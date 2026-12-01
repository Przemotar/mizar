//! T1742 (s830) — the stale-build banner becomes an ACTION: rebuild the launcher from the
//! checkout it was built from, install the fresh artifact, restart.
//!
//! What existed before (T1419 #27, s701; removed s850 once nothing called it) solved this for
//! WINDOWS ONLY, and had to solve it the hard way — a running `.exe` is locked, so
//! the app must be GONE before the build starts. Its whole design is therefore "write a detached
//! PowerShell script, spawn it, quit" — no progress in the UI, nothing to watch, and a `powershell`
//! spawn that cannot work on macOS. On macOS the constraint is absent: the build writes a NEW `.app`
//! bundle under `target/release/bundle/macos/`, which is not the bundle the user launched, so the
//! build can run WITH the app open and the user can watch it. That is what this module adds.
//!
//! Split (mirrors `occupancy.rs`): a pure core that decides — `pick_source_agent`, `plan_install`,
//! `mac_bundle_root` — and a thin front door that does IO (`rebuild_launcher`, `install_rebuilt`).
//! The install sequence is the part that is easy to get wrong and impossible to unit-test through a
//! real restart, so it is a PURE PLAN (`Vec<Step>`) executed by a dumb runner.
//!
//! Safety: nothing is ever deleted (fences ⑥). The old bundle is RENAMED to `<name>.old`, an
//! existing `.old` is rotated to `.old-<stamp>`, and a `pending-update.json` marker is written
//! BEFORE the swap and cleared by the first healthy start — so a new build that cannot boot is
//! visible as "the previous update never confirmed" with the old bundle still on disk.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::ipc::Channel;
use tauri::Manager;

// B83: the install plans, the source checkout, the rebuild status, the build itself and the install / rollback commands live in rebuild/; this file keeps the shared tests. It was 2136 lines.
mod plan;
pub(crate) use plan::*;
mod source;
pub(crate) use source::*;
mod status;
pub(crate) use status::*;
mod build;
pub(crate) use build::*;
mod install;
pub(crate) use install::*;

// ---------------------------------------------------------------------------
// Pure core — source-dir resolution
// ---------------------------------------------------------------------------
#[cfg(test)]
mod tests {
    use super::*;

    // s836 point I — the retention rule for the copies beside the app.
    #[test]
    fn four_backups_keep_the_two_newest_and_quarantine_the_rest() {
        let entries = vec![
            ("Claude Launcher.app".to_string(), 100),
            ("Claude Launcher.app.old".to_string(), 90),
            ("Claude Launcher.app.bak-20260913-1520".to_string(), 10),
            ("Claude Launcher.app.bak-20260913-1545".to_string(), 20),
            ("Claude Launcher.app.bak-20260913-1700".to_string(), 30),
            ("Claude Launcher.app.old-1789409392".to_string(), 40),
        ];
        let doomed = backups_to_quarantine("Claude Launcher.app", entries, KEEP_BACKUPS);
        assert_eq!(
            doomed,
            vec![
                "Claude Launcher.app.bak-20260913-1545".to_string(),
                "Claude Launcher.app.bak-20260913-1520".to_string(),
            ],
            "the two OLDEST go; the live bundle and its rollback target are never candidates"
        );
    }

    #[test]
    fn with_two_or_fewer_backups_nothing_is_touched() {
        let entries = vec![
            ("Claude Launcher.app".to_string(), 100),
            ("Claude Launcher.app.bak-a".to_string(), 10),
            ("Claude Launcher.app.bak-b".to_string(), 20),
        ];
        assert!(backups_to_quarantine("Claude Launcher.app", entries, KEEP_BACKUPS).is_empty());
    }

    const MAC_INSTALLED: &str = "/Applications/Claude Launcher.app/Contents/MacOS/claude-launcher";
    const MAC_BUNDLE: &str = "/Applications/Claude Launcher.app";
    const MAC_ARTIFACT: &str =
        "/repo/tools/claude-launcher/src-tauri/target/release/bundle/macos/Claude Launcher.app";

    fn cand(id: &str, has: bool) -> SourceCandidate {
        SourceCandidate {
            id: id.into(),
            has_launcher_source: has,
        }
    }

    // --- where the source sits -----------------------------------------------

    fn fake_launcher(dir: &Path) {
        std::fs::create_dir_all(dir.join("src-tauri")).unwrap();
        std::fs::write(dir.join("src-tauri").join("tauri.conf.json"), "{}").unwrap();
        std::fs::write(dir.join("package.json"), "{\n  \"name\": \"claude-launcher\"\n}").unwrap();
    }

    #[test]
    fn a_standalone_clone_and_a_vendored_copy_are_both_found() {
        let base = std::env::temp_dir().join(format!("lc-src-{}", uuid::Uuid::new_v4()));
        let clone = base.join("clone");
        fake_launcher(&clone);
        assert_eq!(launcher_dir_under(&clone), Some(clone.clone()));
        let mono = base.join("mono");
        fake_launcher(&mono.join("tools").join("claude-launcher"));
        assert_eq!(
            launcher_dir_under(&mono),
            Some(mono.join("tools").join("claude-launcher"))
        );
        // another Tauri app is not the launcher
        let other = base.join("other");
        std::fs::create_dir_all(other.join("src-tauri")).unwrap();
        std::fs::write(other.join("src-tauri").join("tauri.conf.json"), "{}").unwrap();
        std::fs::write(other.join("package.json"), "{\"name\": \"some-app\"}").unwrap();
        assert_eq!(launcher_dir_under(&other), None);
        // B719: the checkout's package is named mizar since 27.11 (any JSON spacing)
        let renamed = base.join("renamed");
        std::fs::create_dir_all(renamed.join("src-tauri")).unwrap();
        std::fs::write(renamed.join("src-tauri").join("tauri.conf.json"), "{}").unwrap();
        std::fs::write(
            renamed.join("package.json"),
            "{\"name\":\"mizar\",\"private\":true}",
        )
        .unwrap();
        assert_eq!(launcher_dir_under(&renamed), Some(renamed.clone()));
        // a project that holds the notes, with the clone of this repository in its mizar/ folder
        let notes = base.join("notes");
        fake_launcher(&notes.join("mizar"));
        assert_eq!(launcher_dir_under(&notes), Some(notes.join("mizar")));
        // B696: it is the rebuild source only for a binary built inside it, never a stranger's copy
        let exe = renamed
            .join("src-tauri")
            .join("target")
            .join("release")
            .join("claude-launcher.exe");
        assert!(built_from(&exe, &renamed));
        assert!(!built_from(&base.join("installed").join("Mizar.exe"), &renamed));
        assert!(!built_from(&exe, &other));
        // the repo root is the nearest ancestor with .git, whatever the depth
        std::fs::create_dir_all(mono.join(".git")).unwrap();
        assert_eq!(
            source_repo_root(&mono.join("tools").join("claude-launcher")),
            Some(mono.clone())
        );
        std::fs::write(clone.join(".git"), "gitdir: elsewhere").unwrap();
        assert_eq!(source_repo_root(&clone), Some(clone.clone()));
        let _ = std::fs::remove_dir_all(base);
    }

    // --- source agent ------------------------------------------------------

    #[test]
    fn the_launcher_source_is_detected_not_hardcoded() {
        // The debt this lifts: `build_freshness` looked for an agent literally called "alpha",
        // so on anybody else's install both the badge and the update errored out.
        let agents = [
            cand("repo", false),
            cand("someones-agent", true),
            cand("beta", false),
        ];
        assert_eq!(pick_source_agent(&agents, None).unwrap(), "someones-agent");
    }

    #[test]
    fn the_config_key_wins_over_detection() {
        let agents = [cand("worktree", true), cand("master", true)];
        assert_eq!(pick_source_agent(&agents, Some("master")).unwrap(), "master");
    }

    #[test]
    fn a_configured_agent_that_is_not_in_the_registry_is_an_error_not_a_fallback() {
        // A typo must not quietly rebuild a different checkout than the one named.
        let agents = [cand("alpha", true)];
        let err = pick_source_agent(&agents, Some("audit02")).unwrap_err();
        assert!(err.contains("audit02"), "names the bad value: {err}");
        assert!(err.contains("alpha"), "names what IS known: {err}");
    }

    #[test]
    fn an_empty_config_value_falls_back_to_detection() {
        let agents = [cand("a", true)];
        assert_eq!(pick_source_agent(&agents, Some("  ")).unwrap(), "a");
    }

    #[test]
    fn no_checkout_with_the_source_says_so_instead_of_guessing() {
        let err = pick_source_agent(&[cand("a", false)], None).unwrap_err();
        assert!(err.contains("source_agent"), "points at the fix: {err}");
    }

    // --- bundle root -------------------------------------------------------

    #[test]
    fn the_bundle_root_is_the_app_ancestor_not_the_exe_dir() {
        assert_eq!(mac_bundle_root(MAC_INSTALLED).as_deref(), Some(MAC_BUNDLE));
    }

    #[test]
    fn a_bare_binary_has_no_bundle() {
        assert_eq!(mac_bundle_root("/repo/target/release/claude-launcher"), None);
    }

    // --- install plan ------------------------------------------------------

    #[test]
    fn mac_backs_the_running_bundle_up_before_copying_the_new_one_in() {
        let plan = plan_install(MAC_INSTALLED, MAC_ARTIFACT, Os::Mac);
        assert_eq!(
            plan,
            vec![
                Step::RotateBackup {
                    path: format!("{MAC_BUNDLE}.old")
                },
                Step::Rename {
                    from: MAC_BUNDLE.into(),
                    to: format!("{MAC_BUNDLE}.old")
                },
                Step::Copy {
                    from: MAC_ARTIFACT.into(),
                    to: MAC_BUNDLE.into()
                },
                Step::Restart,
            ]
        );
    }

    #[test]
    fn nothing_in_any_plan_ever_deletes() {
        // fences ⑥. The whole rollback story rests on this.
        for plan in [
            plan_install(MAC_INSTALLED, MAC_ARTIFACT, Os::Mac),
            plan_install(
                "/usr/local/bin/claude-launcher",
                "/repo/target/release/claude-launcher",
                Os::Linux,
            ),
            plan_rollback(MAC_BUNDLE, Os::Mac),
        ] {
            assert!(
                !plan
                    .iter()
                    .any(|s| format!("{s:?}").contains("Delete") || format!("{s:?}").contains("Remove")),
                "a plan grew a destructive step: {plan:?}"
            );
        }
    }

    #[test]
    fn running_from_the_build_output_needs_no_copy() {
        // The dev setup: the app WAS launched from target/release/bundle. Copying the bundle onto
        // itself is the self-destructive overwrite `self_update`'s case test already caught once.
        let exe = format!("{MAC_ARTIFACT}/Contents/MacOS/claude-launcher");
        let plan = plan_install(&exe, MAC_ARTIFACT, Os::Mac);
        assert_eq!(plan, vec![Step::AlreadyInPlace, Step::Restart]);
    }

    /// B139: the product was renamed while a copy ran from the build output under the old name.
    /// The bundle the checkout builds is named from its own config, so the old bundle is not
    /// "already in place": it is backed up and replaced, then the app restarts as the new version.
    #[test]
    fn b139_a_renamed_product_replaces_the_old_bundle_in_the_build_output() {
        let conf = r#"{ "productName": "Mizar", "version": "0.1.52" }"#;
        assert_eq!(product_name(conf).as_deref(), Some("Mizar"));
        let macos = "/opt/dev/launcher/src-tauri/target/release/bundle/macos";
        let old = format!("{macos}/Claude Launcher.app");
        let new = format!("{macos}/{}.app", product_name(conf).unwrap());
        let plan = plan_install(&format!("{old}/Contents/MacOS/claude-launcher"), &new, Os::Mac);
        assert!(!plan.contains(&Step::AlreadyInPlace), "{plan:?}");
        assert!(
            plan.contains(&Step::Copy {
                from: new.clone(),
                to: old.clone()
            }),
            "{plan:?}"
        );
        assert_eq!(plan.last(), Some(&Step::Restart));
    }

    #[test]
    fn a_config_without_a_usable_product_name_falls_back() {
        for conf in [
            "{}",
            r#"{"productName": ""}"#,
            r#"{"productName": "a/b"}"#,
            "not json",
        ] {
            assert_eq!(product_name(conf), None, "{conf}");
        }
    }

    #[test]
    fn case_differences_do_not_produce_a_self_overwrite_on_mac() {
        // APFS is case-insensitive by default, so /Users and /users are one directory.
        let exe = format!("{}/Contents/MacOS/claude-launcher", MAC_ARTIFACT.to_lowercase());
        let plan = plan_install(&exe, MAC_ARTIFACT, Os::Mac);
        assert!(!plan.iter().any(|s| matches!(s, Step::Copy { .. })), "{plan:?}");
    }

    #[test]
    fn linux_is_case_sensitive_so_a_case_difference_is_a_different_file() {
        let plan = plan_install("/opt/App/launcher", "/opt/app/launcher", Os::Linux);
        assert!(plan.iter().any(|s| matches!(s, Step::Copy { .. })), "{plan:?}");
    }

    #[test]
    fn windows_installs_like_the_others_and_only_the_relaunch_is_detached() {
        // T1770 F14 (owner s846): this used to be `vec![Step::DeferToDetachedUpdater]` - the app
        // quit, an invisible console owned everything, and on failure nothing came back. The app
        // stays open now; the plan is the mac/linux shape with a detached RELAUNCH at the end.
        const INSTALLED: &str = r"D:\Apps\Launcher\claude-launcher.exe";
        const BUILT: &str = r"C:\repo\tools\claude-launcher\src-tauri\target\release\claude-launcher.exe";
        assert_eq!(
            plan_install(INSTALLED, BUILT, Os::Windows),
            vec![
                Step::RotateBackup {
                    path: format!("{INSTALLED}.old")
                },
                Step::Rename {
                    from: INSTALLED.into(),
                    to: format!("{INSTALLED}.old")
                },
                Step::Copy {
                    from: BUILT.into(),
                    to: INSTALLED.into()
                },
                Step::ReplaceSidecar {
                    from: r"C:\repo\tools\claude-launcher\src-tauri\target\release\claude-session-host.exe"
                        .into(),
                    to: r"D:\Apps\Launcher\claude-session-host.exe".into()
                },
                Step::RelaunchDetached {
                    exe: INSTALLED.into()
                },
            ]
        );
        // Nothing to free: the build does not link into the binary we are running.
        assert!(plan_prebuild(INSTALLED, BUILT, Os::Windows).is_empty());
    }

    #[test]
    fn his_setup_frees_the_slot_before_the_build_and_relaunches_after_it() {
        // The owner's real shape: the shortcut targets the build output, so the linker needs the
        // exe we are running from. Windows forbids OVERWRITING a running image, not renaming it -
        // one rename before the build, and the build writes a brand-new file into the freed slot.
        const BUILT: &str = r"C:\repo\tools\claude-launcher\src-tauri\target\release\claude-launcher.exe";
        // s851: the session host and its ConPTY pair live beside the exe and stay loaded while a
        // session runs, so they are freed the same way (Update failed with os error 32 on conpty.dll).
        const DIR: &str = r"C:\repo\tools\claude-launcher\src-tauri\target\release";
        assert_eq!(
            plan_prebuild(BUILT, BUILT, Os::Windows),
            vec![
                Step::FreeRunningSlot { path: BUILT.into() },
                Step::FreeRunningSlot {
                    path: format!(r"{DIR}\claude-session-host.exe")
                },
                Step::FreeRunningSlot {
                    path: format!(r"{DIR}\conpty.dll")
                },
                Step::FreeRunningSlot {
                    path: format!(r"{DIR}\x64\OpenConsole.exe")
                },
            ]
        );
        assert_eq!(
            plan_install(BUILT, BUILT, Os::Windows),
            vec![Step::AlreadyInPlace, Step::RelaunchDetached { exe: BUILT.into() }]
        );
        // Case-insensitivity is not optional on Windows: a lowercased path is the SAME file, so it
        // must take the same branch rather than emitting a copy of the binary onto itself.
        assert_eq!(
            plan_prebuild(&BUILT.to_lowercase(), BUILT, Os::Windows)[0],
            Step::FreeRunningSlot {
                path: BUILT.to_lowercase()
            }
        );
    }

    #[test]
    fn a_build_that_fails_after_the_slot_was_freed_gets_the_previous_binary_back() {
        // The acceptant's case: `FreeRunningSlot` renames the running exe aside BEFORE the build,
        // so a build that then fails used to leave the owner's shortcut pointing at nothing.
        let dir = std::env::temp_dir().join(format!("lc-restore-{}", stamp()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let slot = dir.join("claude-launcher.exe");
        std::fs::write(&slot, b"the working build").expect("seed");
        let slot_s = slot.display().to_string();

        // 1. free the slot, exactly as the rebuild does
        let backup = free_running_slot(&slot_s)
            .expect("rename")
            .expect("something was moved");
        assert!(!slot.exists(), "the slot is free for the linker");
        assert!(Path::new(&backup).exists(), "the old binary is kept, not deleted");

        // 2. the build dies halfway and leaves a partial exe behind
        std::fs::write(&slot, b"half-linked rubbish").expect("partial");

        // 3. the failure path
        run_plan(&plan_restore_slot(&slot_s, &backup)).expect("restore");
        assert_eq!(
            std::fs::read(&slot).expect("the shortcut target exists again"),
            b"the working build",
            "the previous version is back in the slot"
        );
        assert!(!Path::new(&backup).exists(), "the backup was moved, not copied");
        let failed: Vec<String> = std::fs::read_dir(&dir)
            .expect("list")
            .filter_map(|e| e.ok())
            .filter_map(|e| e.file_name().to_str().map(str::to_string))
            .filter(|n| n.starts_with("claude-launcher.exe.failed-"))
            .collect();
        assert_eq!(
            failed.len(),
            1,
            "the half-built exe is kept as evidence: {failed:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn b200_only_not_found_reads_as_an_empty_slot() {
        use std::io::{Error, ErrorKind};
        assert_eq!(slot_state(Ok(())), SlotState::Present);
        assert_eq!(
            slot_state(Err(Error::from(ErrorKind::NotFound))),
            SlotState::Empty
        );
        // A delete-pending running image answers access denied: before B200 `exists()` called it
        // absent, the rename was skipped and the linker failed on the name.
        assert!(matches!(
            slot_state(Err(Error::from(ErrorKind::PermissionDenied))),
            SlotState::Unreadable(_)
        ));
        let msg = slot_unreadable_message(
            r"C:\opt\app\claude-launcher.exe",
            "Access is denied. (os error 5)",
        );
        assert!(
            msg.contains("removed while the app runs"),
            "rebuild-stages.ts matches this phrase: {msg}"
        );
    }

    #[test]
    fn b200_a_missing_slot_is_nothing_to_move() {
        let dir = std::env::temp_dir().join(format!("lc-slot-missing-{}", stamp()));
        let slot = dir.join("claude-launcher.exe").display().to_string();
        assert_eq!(free_running_slot(&slot), Ok(None));
    }

    #[test]
    fn restoring_into_an_empty_slot_needs_no_failed_copy() {
        // The build died before writing anything: there is nothing to move aside, and the restore
        // must still work rather than erroring on a missing file.
        let dir = std::env::temp_dir().join(format!("lc-restore-empty-{}", stamp()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let slot = dir.join("claude-launcher.exe");
        std::fs::write(&slot, b"the working build").expect("seed");
        let slot_s = slot.display().to_string();
        let backup = free_running_slot(&slot_s).expect("rename").expect("moved");

        run_plan(&plan_restore_slot(&slot_s, &backup)).expect("restore");
        assert!(slot.exists(), "the previous version is back");
        assert!(
            std::fs::read_dir(&dir)
                .expect("list")
                .filter_map(|e| e.ok())
                .all(|e| !e.file_name().to_string_lossy().contains(".failed-")),
            "nothing was invented to move aside"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn no_other_platform_moves_the_running_binary_before_a_build() {
        assert!(plan_prebuild(MAC_INSTALLED, MAC_ARTIFACT, Os::Mac).is_empty());
        assert!(plan_prebuild(
            "/repo/target/release/claude-launcher",
            "/repo/target/release/claude-launcher",
            Os::Linux
        )
        .is_empty());
    }

    #[test]
    fn the_windows_relaunch_script_cannot_become_a_zombie() {
        // The measured failure (s846 11:54-12:02): four PowerShell processes alive for hours,
        // every one blocked on `Read-Host` in a window with no visible console, all of them
        // writing the same script path.
        let s = crate::self_update::build_relaunch_script(4242, r"C:\app\claude-launcher.exe");
        assert!(!s.contains("Read-Host"), "nothing may wait for a keypress");
        let wait_at = s.find("Get-Process -Id 4242").expect("waits for our pid");
        let start_at = s.find("Start-Process").expect("relaunches");
        assert!(
            wait_at < start_at,
            "wait for the old process BEFORE starting the new one"
        );
    }

    #[test]
    fn a_non_bundled_mac_binary_reports_why_it_cannot_install() {
        let plan = plan_install("/repo/target/release/claude-launcher", MAC_ARTIFACT, Os::Mac);
        match plan.as_slice() {
            [Step::CannotInstall { reason }] => {
                assert!(
                    reason.contains(".app"),
                    "explains the bundle requirement: {reason}"
                );
                assert!(reason.contains("Applications"), "names the fix: {reason}");
            }
            other => panic!("expected a single CannotInstall, got {other:?}"),
        }
    }

    #[test]
    fn rollback_restores_the_backup_and_keeps_the_failed_build() {
        let plan = plan_rollback(MAC_BUNDLE, Os::Mac);
        let restore_at = plan
            .iter()
            .position(|s| matches!(s, Step::Rename { from, .. } if from.ends_with(".old")))
            .expect("restores the backup");
        let aside_at = plan
            .iter()
            .position(|s| matches!(s, Step::Rename { to, .. } if to.ends_with(".failed")))
            .expect("keeps the failed build as evidence");
        assert!(
            aside_at < restore_at,
            "the slot must be freed BEFORE the backup moves into it"
        );
    }

    #[test]
    fn a_windows_rollback_puts_the_previous_host_back_too() {
        const SLOT: &str = r"D:\Apps\Launcher\claude-launcher.exe";
        let plan = plan_rollback(SLOT, Os::Windows);
        assert_eq!(
            plan[plan.len() - 2..],
            [
                Step::RestoreSidecar {
                    path: r"D:\Apps\Launcher\claude-session-host.exe".into()
                },
                Step::Restart
            ]
        );
        assert!(
            !plan_rollback(MAC_BUNDLE, Os::Mac)
                .iter()
                .any(|s| matches!(s, Step::RestoreSidecar { .. })),
            "the host is Windows-only"
        );
    }

    // --- the runner, on a copy in a temp dir -------------------------------

    #[test]
    fn the_runner_swaps_the_host_beside_the_exe_and_rolls_it_back() {
        // T1843: an installed copy with a checkout - the rebuilt host lands beside the exe, the
        // old one is kept as `.old`, and a rollback restores it.
        let tmp = std::env::temp_dir().join(format!("t1843-host-{}", stamp()));
        let installed = tmp.join("app");
        let built = tmp.join("target").join("release");
        std::fs::create_dir_all(&installed).unwrap();
        std::fs::create_dir_all(&built).unwrap();
        let exe = installed.join("claude-launcher.exe");
        let host = installed.join(crate::host_client::HOST_EXE);
        let artifact = built.join("claude-launcher.exe");
        std::fs::write(&exe, b"old exe").unwrap();
        std::fs::write(&host, b"old host").unwrap();
        std::fs::write(&artifact, b"new exe").unwrap();
        std::fs::write(built.join(crate::host_client::HOST_EXE), b"new host").unwrap();

        let exe_s = exe.display().to_string();
        let plan = plan_install(&exe_s, &artifact.display().to_string(), Os::Windows);
        run_plan(&plan).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"new exe");
        assert_eq!(
            std::fs::read(&host).unwrap(),
            b"new host",
            "no stale host beside a rebuilt exe"
        );
        let host_old = PathBuf::from(format!("{}.old", host.display()));
        assert_eq!(
            std::fs::read(&host_old).unwrap(),
            b"old host",
            "kept for a rollback"
        );

        run_plan(&plan_rollback(&exe_s, Os::Windows)).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"old exe");
        assert_eq!(
            std::fs::read(&host).unwrap(),
            b"old host",
            "the host goes back with the exe"
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn the_runner_leaves_the_host_alone_when_the_build_did_not_produce_one() {
        let tmp = std::env::temp_dir().join(format!("t1843-nohost-{}", stamp()));
        let installed = tmp.join("app");
        let built = tmp.join("target");
        std::fs::create_dir_all(&installed).unwrap();
        std::fs::create_dir_all(&built).unwrap();
        let exe = installed.join("claude-launcher.exe");
        let host = installed.join(crate::host_client::HOST_EXE);
        let artifact = built.join("claude-launcher.exe");
        std::fs::write(&exe, b"old exe").unwrap();
        std::fs::write(&host, b"old host").unwrap();
        std::fs::write(&artifact, b"new exe").unwrap();

        let plan = plan_install(
            &exe.display().to_string(),
            &artifact.display().to_string(),
            Os::Windows,
        );
        run_plan(&plan).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"new exe");
        assert_eq!(std::fs::read(&host).unwrap(), b"old host", "skipped, not failed");
        assert!(!PathBuf::from(format!("{}.old", host.display())).exists());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn the_runner_executes_a_real_plan_on_a_temp_copy() {
        // The smoke the card asks for, as a test: the plan runs against throwaway directories
        // shaped like a bundle swap. Never against a real install.
        let tmp = std::env::temp_dir().join(format!("t1742-runner-{}", stamp()));
        let slot = tmp.join("Installed.app");
        let artifact = tmp.join("fresh").join("Installed.app");
        std::fs::create_dir_all(slot.join("Contents").join("MacOS")).unwrap();
        std::fs::write(slot.join("Contents").join("MacOS").join("bin"), b"old").unwrap();
        std::fs::create_dir_all(artifact.join("Contents").join("MacOS")).unwrap();
        std::fs::write(artifact.join("Contents").join("MacOS").join("bin"), b"new").unwrap();

        let exe = slot.join("Contents").join("MacOS").join("bin");
        let plan = plan_install(
            &exe.display().to_string(),
            &artifact.display().to_string(),
            Os::Mac,
        );
        assert!(run_plan(&plan).unwrap(), "the plan asks for a restart");

        assert_eq!(
            std::fs::read(slot.join("Contents").join("MacOS").join("bin")).unwrap(),
            b"new",
            "the fresh build is installed"
        );
        let backup = PathBuf::from(format!("{}.old", slot.display()));
        assert_eq!(
            std::fs::read(backup.join("Contents").join("MacOS").join("bin")).unwrap(),
            b"old",
            "the old build is still there to roll back to"
        );

        // Second update in a row: the existing backup is rotated aside, never overwritten —
        // otherwise the only known-good copy dies on the second update.
        std::fs::create_dir_all(artifact.join("Contents").join("MacOS")).unwrap();
        std::fs::write(artifact.join("Contents").join("MacOS").join("bin"), b"newer").unwrap();
        let plan2 = plan_install(
            &exe.display().to_string(),
            &artifact.display().to_string(),
            Os::Mac,
        );
        run_plan(&plan2).unwrap();
        let rotated: Vec<_> = std::fs::read_dir(&tmp)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".old-"))
            .collect();
        assert_eq!(rotated.len(), 1, "the first backup was kept under a stamped name");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn only_one_rebuild_can_hold_the_slot_and_the_guard_releases_it() {
        // Two cargo builds in one target/ dir fight over the lock, and two swaps race for the same
        // install slot. The guard shape (not a bare flag) matters: an early return in the build
        // must release the slot, or "one at a time" silently becomes "once per app start".
        static SLOT: AtomicBool = AtomicBool::new(false);
        static STATE: Mutex<RebuildStatus> = Mutex::new(RebuildStatus::EMPTY);
        let first = claim_or_attach(&SLOT, &STATE, 1).unwrap_or_else(|_| panic!("a free slot is claimable"));
        assert!(
            claim_or_attach(&SLOT, &STATE, 2).is_err(),
            "the second rebuild does not start"
        );
        drop(first);
        assert!(
            claim_or_attach(&SLOT, &STATE, 3).is_ok(),
            "the slot is free again after the guard drops"
        );
    }

    #[test]
    fn t1836_a_second_start_while_running_returns_the_running_status_not_an_error() {
        // The owner closed the Update panel mid-build and pressed Update again: the second request
        // hit the lock and the panel said "Build failed - a rebuild is already running". The
        // second request must get the RUNNING build back (phase, commit, tail) to attach to.
        static SLOT: AtomicBool = AtomicBool::new(false);
        static STATE: Mutex<RebuildStatus> = Mutex::new(RebuildStatus::EMPTY);
        let guard = claim_or_attach(&SLOT, &STATE, 100).unwrap_or_else(|_| panic!("first start claims"));
        STATE.lock().unwrap().apply(&RebuildEvent::Started {
            source_dir: "/repo/tools/claude-launcher".into(),
            git_ref: "master@abc1234".into(),
            log_path: "/data/rebuild-100.log".into(),
        });
        STATE.lock().unwrap().apply(&RebuildEvent::Step {
            name: "pnpm tauri build --no-bundle".into(),
        });
        STATE.lock().unwrap().apply(&RebuildEvent::Line {
            text: "Compiling claude-launcher".into(),
        });

        let running = match claim_or_attach(&SLOT, &STATE, 200) {
            Err(status) => status,
            Ok(_) => panic!("a second build started while one was running"),
        };
        assert!(running.running);
        assert_eq!(
            running.started_at, 100,
            "the status of the FIRST build, not a new one"
        );
        assert_eq!(running.git_ref, "master@abc1234");
        assert_eq!(running.step, "pnpm tauri build --no-bundle");
        assert_eq!(
            running.tail.last().map(String::as_str),
            Some("Compiling claude-launcher")
        );
        assert!(running.error.is_none(), "running is not a failure");

        STATE.lock().unwrap().apply(&RebuildEvent::Finished {
            ok: true,
            artifact: Some("/repo/target/release/claude-launcher.exe".into()),
            error: None,
        });
        drop(guard);
        let done = STATE.lock().unwrap().clone();
        assert!(!done.running);
        assert_eq!(
            done.outcome,
            Some(RebuildOutcome {
                artifact: "/repo/target/release/claude-launcher.exe".into(),
                log_path: "/data/rebuild-100.log".into(),
                git_ref: "master@abc1234".into(),
            }),
            "a finished build keeps what the restart needs, for a panel reopened after it"
        );
        assert!(
            done.error.is_none(),
            "the guard does not overwrite a real verdict"
        );
    }

    /// B273: the artifact to install comes from the finished build's status, never from IPC.
    #[test]
    fn b273_install_takes_the_artifact_from_the_finished_build_only() {
        static SLOT: AtomicBool = AtomicBool::new(false);
        static STATE: Mutex<RebuildStatus> = Mutex::new(RebuildStatus::EMPTY);
        assert!(finished_build(&STATE).is_err(), "nothing built yet");
        let guard = claim_or_attach(&SLOT, &STATE, 1).ok().unwrap();
        assert!(finished_build(&STATE).is_err(), "still running");
        STATE.lock().unwrap().apply(&RebuildEvent::Started {
            source_dir: "/opt/repo".into(),
            git_ref: "main@abc1234".into(),
            log_path: "/opt/data/rebuild-1.log".into(),
        });
        STATE.lock().unwrap().apply(&RebuildEvent::Finished {
            ok: true,
            artifact: Some("/opt/repo/target/release/claude-launcher".into()),
            error: None,
        });
        drop(guard);
        assert_eq!(
            finished_build(&STATE).unwrap(),
            (
                "/opt/repo/target/release/claude-launcher".to_string(),
                "main@abc1234".to_string()
            )
        );
    }

    /// B273: open_build_log opens only a `.log` inside the log dir, both sides canonicalised.
    #[test]
    fn b273_build_log_must_be_a_log_inside_the_dir() {
        let root = std::env::temp_dir().join(format!("b273-log-{}", uuid::Uuid::new_v4()));
        let dir = root.join("logs");
        std::fs::create_dir_all(&dir).unwrap();
        let log = dir.join("rebuild-1.log");
        std::fs::write(&log, "x").unwrap();
        let other = dir.join("notes.txt");
        std::fs::write(&other, "x").unwrap();
        let outside = root.join("evil.log");
        std::fs::write(&outside, "x").unwrap();

        assert!(checked_build_log(&dir, &log.to_string_lossy()).is_ok());
        assert!(
            checked_build_log(&dir, &other.to_string_lossy()).is_err(),
            "not a .log"
        );
        assert!(
            checked_build_log(&dir, &outside.to_string_lossy()).is_err(),
            "outside the dir"
        );
        let escape = dir.join("..").join("evil.log");
        assert!(
            checked_build_log(&dir, &escape.to_string_lossy()).is_err(),
            "a lexical prefix match with .. is refused"
        );
        assert!(checked_build_log(&dir, &dir.join("missing.log").to_string_lossy()).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn t1836_status_tail_is_bounded_and_a_verdictless_end_is_not_running() {
        static SLOT: AtomicBool = AtomicBool::new(false);
        static STATE: Mutex<RebuildStatus> = Mutex::new(RebuildStatus::EMPTY);
        let guard = claim_or_attach(&SLOT, &STATE, 1).ok().unwrap();
        for i in 0..STATUS_TAIL_LINES + 30 {
            STATE.lock().unwrap().apply(&RebuildEvent::Line {
                text: format!("l{i}"),
            });
        }
        assert_eq!(STATE.lock().unwrap().tail.len(), STATUS_TAIL_LINES);
        assert_eq!(STATE.lock().unwrap().tail[0], "l30");
        drop(guard); // no Finished: the panic path
        let s = STATE.lock().unwrap().clone();
        assert!(!s.running);
        assert!(s.error.is_some(), "an end without a verdict says so");
    }

    // --- s835: the build sequence ---

    #[test]
    fn every_build_installs_first_warm_checkout_or_not() {
        // The s835 scar: the install was conditional on a missing node_modules, so a NEW dependency
        // in package.json (@xterm/addon-webgl, 8b7dab2a69) never got installed and tsc died TS2307.
        for os in [Os::Mac, Os::Windows, Os::Linux] {
            let steps = build_steps(os);
            assert_eq!(steps[0], vec!["install", "--frozen-lockfile"], "{os:?}");
            assert_eq!(
                steps[1],
                vec!["build"],
                "the frontend build comes before tauri's: {os:?}"
            );
        }
    }

    #[test]
    fn mac_builds_the_app_bundle_and_the_others_build_no_bundle() {
        assert_eq!(
            *build_steps(Os::Mac).last().unwrap(),
            vec!["tauri", "build", "--bundles", "app"]
        );
        assert_eq!(
            *build_steps(Os::Linux).last().unwrap(),
            vec!["tauri", "build", "--no-bundle"]
        );
        assert_eq!(
            *build_steps(Os::Windows).last().unwrap(),
            vec!["tauri", "build", "--no-bundle"]
        );
    }

    /// B156: a Mac rebuild signs with the local certificate only when the keychain lists it as valid.
    #[test]
    fn b156_the_local_identity_is_used_only_when_listed_as_valid() {
        let valid = "  1) 902A887FE6B27BCAC2F5B5A943A2A12E1C9EE6BF \"Coorbit Local\"\n     1 valid identities found\n";
        assert!(lists_local_identity(valid));
        let untrusted =
            "  1) 902A887FE6B27BCAC2F5B5A943A2A12E1C9EE6BF \"Coorbit Local\" (CSSMERR_TP_NOT_TRUSTED)\n";
        assert!(!lists_local_identity(untrusted));
        let longer = "  1) 902A887FE6B27BCAC2F5B5A943A2A12E1C9EE6BF \"Coorbit Local 2\"\n";
        assert!(!lists_local_identity(longer));
        assert!(!lists_local_identity("     0 valid identities found\n"));
    }

    /// B139: a Mac rebuild (`--bundles app`) died on "a public key has been found, but no private
    /// key" because the base config asked for signed updater artifacts. The checked-out config is
    /// what an older running copy builds with, so the fix lives there: off in the base config, on
    /// only in the release overlay that `scripts/release-bundle.mjs` passes.
    #[test]
    fn b139_a_rebuild_never_needs_the_updater_signing_key() {
        let base: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(base["bundle"]["createUpdaterArtifacts"], false);
        let release: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.release.conf.json")).unwrap();
        assert_eq!(release["bundle"]["createUpdaterArtifacts"], true);
        // B556: the overlays are listed in bundle-config.mjs (a second one on Windows).
        assert!(
            include_str!("../../scripts/bundle-config.mjs").contains("\"src-tauri/tauri.release.conf.json\"")
        );
        assert!(include_str!("../../scripts/release-bundle.mjs").contains("releaseConfigs(process.platform)"));
    }

    // --- s835: the checkout is brought up to date BEFORE it is built ---

    #[test]
    fn a_refused_fast_forward_says_the_branch_the_distance_and_what_git_said() {
        // The operator has to act on this sentence, so all three facts are in it.
        let msg = pull_refusal_message(
            "master",
            90,
            "error: Your local changes to the following files would be overwritten by merge:\n\tnotes/todo.md",
        );
        assert!(msg.contains("master"), "{msg}");
        assert!(msg.contains("90"), "{msg}");
        assert!(msg.contains("cannot fast-forward"), "{msg}");
        assert!(msg.contains("notes/todo.md"), "git's own words survive: {msg}");
    }

    #[test]
    fn a_refusal_with_no_git_output_still_reads_as_a_sentence() {
        // "cannot fast-forward: " with nothing after it is the failure mode this guards.
        let msg = pull_refusal_message("worktree-x", 0, "   \n  ");
        assert!(msg.ends_with("git gave no reason"), "{msg}");
    }

    #[test]
    fn the_refusal_never_suggests_anything_destructive() {
        // fences ⑥ + the card: nothing is reset, nothing is deleted, and the message must not
        // teach the operator to do it either.
        let msg = pull_refusal_message("master", 3, "fatal: Not possible to fast-forward, aborting.");
        for forbidden in ["reset --hard", "clean -fd", "push --force", "checkout --force"] {
            assert!(
                !msg.contains(forbidden),
                "the refusal proposes {forbidden}: {msg}"
            );
        }
    }

    #[test]
    fn the_runner_refuses_a_plan_it_cannot_execute() {
        // T1770 F14: `DeferToDetachedUpdater` is gone. Its replacement, `RelaunchDetached`, is a
        // step the runner deliberately does NOT execute - the caller owns the process - so it must
        // pass through without an error and without asking for a restart.
        assert_eq!(
            run_plan(&[Step::RelaunchDetached {
                exe: r"C:\app\claude-launcher.exe".into()
            }]),
            Ok(false)
        );
        assert!(run_plan(&[Step::CannotInstall {
            reason: "nope".into()
        }])
        .is_err());
        assert!(
            !run_plan(&[Step::AlreadyInPlace]).unwrap(),
            "no restart asked for"
        );
    }
}
