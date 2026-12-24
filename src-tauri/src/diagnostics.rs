// Runtime diagnostics — extracted from lib.rs (god-module split, command module, s278, per
// docs/hub/lib-rs-module-split-plan.md). The self-diagnosis surface (Hermes addendum Slice 5): claude
// binary + version, config-path existence, agent count, platform — so the user can answer "why
// isn't the launcher working?" without digging in DevTools. The two `#[tauri::command]`s are
// registered full-path in generate_handler! (`diagnostics::claude_version`,
// `diagnostics::get_runtime_diagnostics`).

use crate::agents::{app_config_candidates, default_agents, load_yaml_overlay};
use crate::path::resolve_claude_path;
use serde::Serialize;
use std::path::PathBuf;

/// Whether Claude Code is actually installed and runnable, as ONE answer the UI can act on.
///
/// WHY (s804, user: "is a machine with no Claude Code installed handled?"). It was not. The
/// binary is resolved lazily, at spawn time, so a machine without Claude Code got a launcher that
/// looked completely healthy — project list, panes, an inviting input box — and failed only when
/// the user finally clicked "run", with a message buried in an error toast. `claude_version` did
/// carry the truth, but nothing in the frontend read it: a grep of `src` for `cliOptions.version`
/// returned no consumers, so the "unknown" it falls back to was never shown to anyone.
///
/// This reports the whole state in one call — found / where / which version / why not — so the app
/// can say it up front instead of letting the operator discover it by failing.
#[derive(Debug, Clone, Serialize)]
pub(crate) struct ClaudeInstallStatus {
    /// True only when the binary was found AND answered `--version`. A path that exists but cannot
    /// run is NOT "installed" for any purpose the user cares about.
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    /// Why it is unusable, verbatim from the resolver or the failed call — the operator needs the
    /// actual reason, not a generic "not found".
    pub error: Option<String>,
}

/// B407: async + `spawn_blocking` - it runs `claude --version` (up to `VERSION_TIME_LIMIT`), which
/// the old allow-list reason ("a which/exists probe") hid. A failed join is an `Err`, never a
/// `found: false`: `ClaudeMissingGate` covers the app on `found: false`, and a check that broke is
/// not evidence that Claude Code is missing (its `.catch` stays quiet).
#[tauri::command]
pub(crate) async fn claude_install_status() -> Result<ClaudeInstallStatus, String> {
    tauri::async_runtime::spawn_blocking(claude_install_status_blocking)
        .await
        .map_err(|e| format!("claude_install_status: task join failed: {e}"))
}

fn claude_install_status_blocking() -> ClaudeInstallStatus {
    match resolve_claude_path() {
        Err(e) => ClaudeInstallStatus {
            found: false,
            path: None,
            version: None,
            error: Some(e),
        },
        Ok(path) => {
            let path_str = path.display().to_string();
            match claude_version_blocking() {
                Ok(v) => ClaudeInstallStatus {
                    found: true,
                    path: Some(path_str),
                    version: Some(v),
                    error: None,
                },
                // Found but not runnable — a broken install, a wrapper that stalls, a permissions
                // problem. Reported as NOT found, because every session spawn will fail the same
                // way; saying "installed" here would be the same class of comfortable lie as the
                // `auto` effort label.
                Err(e) => ClaudeInstallStatus {
                    found: false,
                    path: Some(path_str),
                    version: None,
                    error: Some(e),
                },
            }
        }
    }
}

/// Return `claude --version` using the RESOLVED binary (resolve_claude_path).
/// Reliable regardless of the GUI process PATH / Tauri shell scope — the frontend
/// `Command.create("claude", ...)` throws in the packaged GUI (claude not on the
/// GUI PATH), which previously surfaced as banner version "unknown". This mirrors
/// the session spawn (same resolved path) so the displayed version matches what
/// actually runs.
///
/// B270 review: with a time limit (`VERSION_TIME_LIMIT`). The slash list and the model catalog
/// read the version through here, and a `claude` that hangs (a fresh exe still being scanned after
/// an update) must cost a missing version, never a stuck caller.
/// B407: async + `spawn_blocking` (it spawns a child and waits for it: the threading gate).
#[tauri::command]
pub(crate) async fn claude_version() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(claude_version_blocking)
        .await
        .map_err(|e| format!("claude --version: task join failed: {e}"))?
}

/// B553 (report 2026-11-19-1030: the banner said v2.1.327 while the session ran 2.1.328): the
/// version of the Claude Code PROCESS that runs a session, from its registry file
/// (`~/.claude/sessions/<pid>.json` carries `version`). `claude --version` names the binary installed
/// now, which an update changes under a running session; the frontend also read it once per launch.
/// Pure: the registry files' texts in, the newest-started holder's version out.
pub(crate) fn cc_version_for_session(texts: &[String], session_id: &str) -> Option<String> {
    texts
        .iter()
        .filter_map(|t| serde_json::from_str::<serde_json::Value>(t).ok())
        .filter(|v| v.get("sessionId").and_then(|x| x.as_str()) == Some(session_id))
        .filter_map(|v| {
            let ver = v.get("version")?.as_str()?.trim().to_string();
            let started = v.get("startedAt").and_then(|x| x.as_u64()).unwrap_or(0);
            (!ver.is_empty()).then_some((started, ver))
        })
        .max_by_key(|(started, _)| *started)
        .map(|(_, ver)| ver)
}

/// B553: `cc_version_for_session` over the live registry; None = no process registered for it.
#[tauri::command]
pub(crate) async fn session_cc_version(session_id: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = crate::occupancy::cc_sessions_dir()?;
        let texts: Vec<String> = std::fs::read_dir(dir)
            .ok()?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
            .filter_map(|p| std::fs::read_to_string(p).ok())
            .collect();
        cc_version_for_session(&texts, &session_id)
    })
    .await
    .ok()
    .flatten()
}

pub(crate) fn claude_version_blocking() -> Result<String, String> {
    let path = resolve_claude_path()?;
    let mut cmd = std::process::Command::new(&path);
    crate::login_env::give(&mut cmd);
    cmd.arg("--version");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW — no console flash
    }
    let stdout = stdout_within(cmd, VERSION_TIME_LIMIT)
        .map_err(|e| format!("claude --version failed ({}): {e}", path.display()))?;
    let s = String::from_utf8_lossy(&stdout).trim().to_string();
    if s.is_empty() {
        Err(format!(
            "claude --version returned no output ({})",
            path.display()
        ))
    } else {
        Ok(s)
    }
}

/// How long `claude --version` may take before the caller goes on without the version.
const VERSION_TIME_LIMIT: std::time::Duration = std::time::Duration::from_secs(20);

/// Run `cmd` and return its stdout, or an error once `limit` has passed (the child is killed).
pub(crate) fn stdout_within(
    cmd: std::process::Command,
    limit: std::time::Duration,
) -> Result<Vec<u8>, String> {
    match output_within(cmd, limit) {
        Ok(out) => Ok(out.stdout),
        Err(RunFail::Spawn(e)) => Err(e.to_string()),
        Err(RunFail::TimedOut) => Err(format!(
            "no answer within the time limit ({} s)",
            limit.as_secs_f32()
        )),
    }
}

/// I0009: why a bounded run gave no output - it never started, or it ran past its time limit.
pub(crate) enum RunFail {
    Spawn(std::io::Error),
    TimedOut,
}

/// Polls `child` until it exits; once `limit` has passed (or the wait fails) `stop` ends it (a plain
/// kill, or a whole process tree) and the answer is None. std has no wait-with-timeout.
pub(crate) fn wait_within(
    child: &mut std::process::Child,
    limit: std::time::Duration,
    stop: impl FnOnce(&mut std::process::Child),
) -> Option<std::process::ExitStatus> {
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if start.elapsed() < limit => std::thread::sleep(std::time::Duration::from_millis(25)),
            _ => {
                stop(child);
                let _ = child.wait();
                return None;
            }
        }
    }
}

/// `Command::output()` with a ceiling, stdin closed: a command that hangs (an OS error dialog its
/// own child raised, a network share, a lock) is KILLED and comes back as `TimedOut`, never blocking
/// the thread for good (B275: a `git status` waited on such a dialog all night). stdout and stderr
/// are drained WHILE it runs (B61: reading after exit blocked git on a full pipe), and a grandchild
/// that keeps a pipe open after the child exits is not waited on past the ceiling either.
pub(crate) fn output_within(
    mut cmd: std::process::Command,
    limit: std::time::Duration,
) -> Result<std::process::Output, RunFail> {
    use std::io::Read;
    use std::process::Stdio;
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(RunFail::Spawn)?;
    let drain = |pipe: Option<Box<dyn std::io::Read + Send>>| {
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        if let Some(mut pipe) = pipe {
            std::thread::spawn(move || {
                let mut bytes = Vec::new();
                let _ = pipe.read_to_end(&mut bytes);
                let _ = tx.send(bytes);
            });
        }
        rx
    };
    let stdout = drain(
        child
            .stdout
            .take()
            .map(|p| Box::new(p) as Box<dyn std::io::Read + Send>),
    );
    let stderr = drain(
        child
            .stderr
            .take()
            .map(|p| Box::new(p) as Box<dyn std::io::Read + Send>),
    );
    let start = std::time::Instant::now();
    let status = wait_within(&mut child, limit, |c| _ = c.kill()).ok_or(RunFail::TimedOut)?;
    // the child is gone; a grandchild may still hold its pipes: the rest of the limit at most
    let grace = limit
        .saturating_sub(start.elapsed())
        .max(std::time::Duration::from_millis(500));
    Ok(std::process::Output {
        status,
        stdout: stdout.recv_timeout(grace).unwrap_or_default(),
        stderr: stderr
            .recv_timeout(std::time::Duration::from_millis(500))
            .unwrap_or_default(),
    })
}

/// [`output_within`] with its failure as text: "<program> spawn failed: ..." / "<program> timed out after Ns".
pub(crate) fn output_bounded(
    cmd: std::process::Command,
    ceiling: std::time::Duration,
) -> Result<std::process::Output, String> {
    let program = cmd.get_program().to_string_lossy().into_owned();
    output_within(cmd, ceiling).map_err(|e| match e {
        RunFail::Spawn(e) => format!("{program} spawn failed: {e}"),
        RunFail::TimedOut => {
            log::warn!("{program}: no answer within {ceiling:?} - killed");
            format!("{program} timed out after {}s", ceiling.as_secs())
        }
    })
}

/// T1414 (s702): `claude --help`, run from the BACKEND.
///
/// The model/permission/effort dropdowns are supposed to come from the installed CLI (so a retired
/// model disappears from the picker instead of producing "Model not found" three seconds into a
/// session). The frontend tried to do it through the shell plugin — and the packaged app does not
/// grant `shell:allow-execute`, so every launch silently fell back to a HARDCODED list. The lists
/// were therefore frozen at whatever was true when someone last edited the constant.
///
/// Doing it here needs no shell permission for the whole app, resolves `claude` the same way every
/// other spawn does, and cannot flash a console window. Best-effort by contract: an Err just means
/// the caller keeps its bundled fallback, exactly as before — never a broken picker.
/// B407: async + `spawn_blocking` (it spawns a child and waits for it: the threading gate).
#[tauri::command]
pub(crate) async fn claude_help() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(claude_help_blocking)
        .await
        .map_err(|e| format!("claude --help: task join failed: {e}"))?
}

fn claude_help_blocking() -> Result<String, String> {
    let path = resolve_claude_path()?;
    let mut cmd = std::process::Command::new(&path);
    crate::login_env::give(&mut cmd);
    cmd.arg("--help");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW — no console flash
    }
    let out = cmd
        .output()
        .map_err(|e| format!("claude --help failed ({}): {e}", path.display()))?;
    // --help writes to stdout; some CLIs put it on stderr, so accept either rather than return an
    // empty string that would look like "no options exist".
    let stdout = String::from_utf8_lossy(&out.stdout);
    let text = if stdout.trim().is_empty() {
        String::from_utf8_lossy(&out.stderr).to_string()
    } else {
        stdout.to_string()
    };
    if text.trim().is_empty() {
        Err(format!("claude --help returned no output ({})", path.display()))
    } else {
        Ok(text)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ConfigPathStatus {
    pub path: String,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeDiagnostics {
    /// Launcher's own version (Cargo.toml).
    pub launcher_version: String,
    /// OS + architecture (e.g. "windows / x86_64").
    pub platform: String,
    /// Whether the `claude` binary was resolvable on PATH.
    pub claude_binary_found: bool,
    /// Resolved claude binary path, or the resolution error.
    pub claude_binary: String,
    /// Current working directory of the launcher process.
    pub cwd: Option<String>,
    /// agents-config.yaml candidate locations + whether each exists.
    pub agent_config_paths: Vec<ConfigPathStatus>,
    /// Number of agents the launcher would load (config or built-in default).
    pub agent_count: usize,
}

/// Pure: "<os> / <arch>" — testable without a running app.
fn platform_string() -> String {
    format!("{} / {}", std::env::consts::OS, std::env::consts::ARCH)
}

/// Pure: map config-path candidates to {path, exists}. Testable with real temp paths.
fn diagnose_config_paths(candidates: &[PathBuf]) -> Vec<ConfigPathStatus> {
    candidates
        .iter()
        .map(|p| ConfigPathStatus {
            path: p.display().to_string(),
            exists: p.exists(),
        })
        .collect()
}

/// B407: async + `spawn_blocking` (it resolves the claude binary and reads config files). The
/// success JSON is unchanged; a failed join (a panic in the probe) now rejects the `invoke` instead
/// of taking the main thread down with it.
#[tauri::command]
pub(crate) async fn get_runtime_diagnostics(app: tauri::AppHandle) -> Result<RuntimeDiagnostics, String> {
    tauri::async_runtime::spawn_blocking(move || get_runtime_diagnostics_blocking(&app))
        .await
        .map_err(|e| format!("get_runtime_diagnostics: task join failed: {e}"))
}

fn get_runtime_diagnostics_blocking(app: &tauri::AppHandle) -> RuntimeDiagnostics {
    let (claude_binary_found, claude_binary) = match resolve_claude_path() {
        Ok(p) => (true, p.display().to_string()),
        Err(e) => (false, e),
    };
    let candidates = app_config_candidates(app);
    let agent_config_paths = diagnose_config_paths(&candidates);
    let agent_count = match load_yaml_overlay(app) {
        Ok(agents) if !agents.is_empty() => agents.len(),
        _ => default_agents().len(),
    };
    RuntimeDiagnostics {
        launcher_version: env!("CARGO_PKG_VERSION").to_string(),
        platform: platform_string(),
        claude_binary_found,
        claude_binary,
        cwd: std::env::current_dir().ok().map(|p| p.display().to_string()),
        agent_config_paths,
        agent_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// B553: the banner names the version of the process running the session, not the binary
    /// installed after it started; the newest holder wins (a resume after an update).
    #[test]
    fn the_session_version_is_its_process_version_from_the_registry() {
        let id = "7bd0fd63-3215-49eb-a1fd-f6262c12f591";
        let texts = vec![
            format!(r#"{{"pid":1,"sessionId":"{id}","version":"2.1.327","startedAt":100}}"#),
            format!(r#"{{"pid":2,"sessionId":"{id}","version":"2.1.328","startedAt":200}}"#),
            r#"{"pid":3,"sessionId":"other","version":"9.9.9","startedAt":300}"#.to_string(),
            "not json".to_string(),
        ];
        assert_eq!(cc_version_for_session(&texts, id).as_deref(), Some("2.1.328"));
        assert_eq!(cc_version_for_session(&texts, "absent"), None);
    }

    fn shell(script_win: &[&str], script_unix: &[&str]) -> std::process::Command {
        let (prog, args) = if cfg!(windows) {
            ("cmd", script_win)
        } else {
            ("sh", script_unix)
        };
        let mut c = std::process::Command::new(prog);
        c.args(args);
        c
    }

    // B270 review: a `claude --version` that never answers froze its caller.
    #[test]
    fn b270_a_command_that_hangs_ends_at_the_time_limit() {
        let slow = shell(&["/C", "ping -n 30 127.0.0.1 >NUL"], &["-c", "sleep 30"]);
        let t = std::time::Instant::now();
        let r = stdout_within(slow, std::time::Duration::from_millis(300));
        assert!(r.unwrap_err().contains("time limit"));
        assert!(t.elapsed() < std::time::Duration::from_secs(10));
    }

    #[test]
    fn b270_a_quick_command_returns_its_output() {
        let quick = shell(
            &["/C", "echo 2.1.308 (Claude Code)"],
            &["-c", "echo '2.1.308 (Claude Code)'"],
        );
        let out = stdout_within(quick, std::time::Duration::from_secs(20)).unwrap();
        assert!(String::from_utf8_lossy(&out).contains("2.1.308"));
    }

    #[test]
    fn platform_string_has_os_and_arch() {
        let p = platform_string();
        assert!(p.contains('/'));
        assert!(p.contains(std::env::consts::OS));
        assert!(p.contains(std::env::consts::ARCH));
    }

    #[test]
    fn diagnose_config_paths_flags_existence() {
        // A path that exists (this source file's dir) and one that does not.
        let existing = std::env::current_dir().unwrap();
        let missing = existing.join("definitely-not-here-xyz-12345.yaml");
        let out = diagnose_config_paths(&[existing.clone(), missing.clone()]);
        assert_eq!(out.len(), 2);
        assert!(out[0].exists);
        assert_eq!(out[0].path, existing.display().to_string());
        assert!(!out[1].exists);
    }
}
