//! s790 - control the launcher by RUNNING it, not by talking to a socket.
//!
//! The localhost server's `/orchestrator/spawn` can start a `claude` session, so since s839 it is
//! gated (a per-launch `0600` token and a refusal of any browser `Origin`/`Referer`,
//! `control_token.rs`); `spawn_session.py` and the e2e probes still use it. This argv channel is the
//! way in that needs no listening socket.
//!
//! THE ARGV CHANNEL (s790): a script runs the executable with a command argument. No instance
//! running: that launch performs it. One running: the OS single-instance channel hands it the argv
//! and the second process exits. No port to authenticate.
//!
//! THREADING: the single-instance callback fires OFF the main thread; touching a window from it
//! hard-aborted the surviving instance on Windows (measured in another Tauri app on this stack). It
//! must not block on the main thread either (`detach_tab_to_window` is async since s691's
//! deadlock), so the work runs on a dedicated thread with `block_on` inside it.

use serde::Deserialize;

/// The one command the control channel accepts today.
///
/// An explicit enum, so an unknown verb is a logged refusal rather than a silent no-op.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ControlCommand {
    /// `--spawn '{"agent_id":"alpha","label":"…","overrides":{…}}'`
    Spawn(String),
    /// B138: `--focus <slot|session id>` or a `mizar://focus/<…>` link - bring the window forward
    /// on that pane (`status_api.rs`).
    Focus(String),
    /// B623: `--resume <session id>` - the command Claude Code's exit hint names in a Mizar pane:
    /// that session in a pane (the one showing it, else a new one in its folder).
    Resume(String),
}

/// Payload of `--spawn`: the `POST /orchestrator/spawn` shape, so callers change transport only.
#[derive(Deserialize)]
pub(crate) struct SpawnRequest {
    pub agent_id: String,
    pub label: Option<String>,
    pub overrides: Option<crate::SessionOverrides>,
}

/// B419 (8b): does this argument carry an app link - `mizar:` or the older `coorbit:` (B590), any
/// letter case of the scheme?
fn is_app_link(arg: &str) -> bool {
    crate::status_api::URL_SCHEMES.iter().any(|scheme| {
        arg.len() > scheme.len()
            && arg.is_char_boundary(scheme.len())
            && arg[..scheme.len()].eq_ignore_ascii_case(scheme)
            && arg[scheme.len()..].starts_with(':')
    })
}

/// B590: any argument after the program carries an app link (`main`'s shim check uses this too).
pub(crate) fn argv_carries_app_link(argv: &[String]) -> bool {
    argv.iter().skip(1).any(|a| is_app_link(a))
}

/// Pull a control command out of a process argv.
///
/// Accepts `--spawn <json>` and `--spawn=<json>` (some Windows shortcut editors produce the latter).
///
/// B419 (8b): Windows registers the `mizar://` and `coorbit://` schemes as `"<exe>" "%1"`, so a link any web page
/// or document can offer lands in this argv - and a link with a `"` in it can split into more
/// arguments, `--spawn` among them. An argv that carries an app link is therefore a link
/// launch and nothing else: it may focus a pane (a well-formed `mizar://focus/<target>`), and every
/// other argument, a `--spawn` included, is ignored.
pub(crate) fn parse_argv(argv: &[String]) -> Option<ControlCommand> {
    if argv_carries_app_link(argv) {
        return argv
            .iter()
            .skip(1)
            .find_map(|a| crate::status_api::focus_target_from_url(a))
            .map(ControlCommand::Focus);
    }
    let mut it = argv.iter().skip(1);
    while let Some(arg) = it.next() {
        if let Some(rest) = arg.strip_prefix("--focus=") {
            return (!rest.is_empty()).then(|| ControlCommand::Focus(rest.to_string()));
        }
        if arg == "--focus" {
            return it.next().map(|v| ControlCommand::Focus(v.to_string()));
        }
        if let Some(rest) = arg.strip_prefix("--spawn=") {
            return Some(ControlCommand::Spawn(rest.to_string()));
        }
        if let Some(rest) = arg.strip_prefix("--resume=") {
            return crate::host_protocol::is_session_uuid(rest)
                .then(|| ControlCommand::Resume(rest.to_string()));
        }
        if arg == "--resume" {
            return it
                .next()
                .filter(|v| crate::host_protocol::is_session_uuid(v))
                .map(|v| ControlCommand::Resume(v.to_string()));
        }
        if arg == "--spawn" {
            // A `--spawn` with nothing after it is a caller bug: report it, do not silently start.
            return it.next().map(|v| ControlCommand::Spawn(v.to_string()));
        }
    }
    None
}

/// Execute a parsed command against a running app.
///
/// Never panics or blocks the caller's thread (see the module header).
pub(crate) fn dispatch(app: &tauri::AppHandle, cmd: ControlCommand) {
    match cmd {
        ControlCommand::Spawn(json) => {
            let app = app.clone();
            std::thread::spawn(move || {
                if let Err(e) = spawn_from_json(&app, &json) {
                    log::error!("control --spawn failed: {e}");
                }
            });
        }
        ControlCommand::Focus(target) => crate::status_api::focus(app, target),
        ControlCommand::Resume(uuid) => resume(app, uuid),
    }
}

/// B623: raise the window and hand the session (with its folder, from its transcript) to the UI, which
/// shows it in a pane.
fn resume(app: &tauri::AppHandle, uuid: String) {
    use tauri::Emitter;
    let cwd = crate::model::cc_user_dir()
        .map(|d| d.join("projects"))
        .and_then(|root| crate::host_client::cwd_from_transcript(&root, &uuid));
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if crate::raise_main_window(&handle) {
            let _ = handle.emit_to(
                "main",
                "control-resume",
                serde_json::json!({ "uuid": uuid, "cwd": cwd }),
            );
        }
    });
}

fn spawn_from_json(app: &tauri::AppHandle, json: &str) -> Result<(), String> {
    use tauri::Manager;

    let req: SpawnRequest = serde_json::from_str(json).map_err(|e| format!("bad --spawn json: {e}"))?;

    // B264: every spawn is PTY; a `transport` in the request is ignored (the `-p` path is gone).
    // B419 (4): the argv channel is the same outside door as `/orchestrator/spawn` (any local
    // process can run the executable), so it passes the same gate and is marked outside.
    let overrides = crate::spawn_policy::admit_outside_spawn(app, req.overrides)?;

    let info = tauri::async_runtime::block_on(async {
        let registry = app.state::<crate::SessionRegistry>();
        crate::sessions::spawn_session(app.clone(), registry, req.agent_id.clone(), Some(overrides)).await
    })
    .map_err(|e| format!("spawn_session: {e}"))?;

    // s668: a control-channel spawn opens a DETACHED window, not a grid pane.
    let label = req.label.unwrap_or_else(|| req.agent_id.clone());
    tauri::async_runtime::block_on(crate::sessions::detach_tab_to_window(
        app.clone(),
        info.session_id.clone(),
        label,
    ))
    .map_err(|e| format!("detach_tab_to_window: {e}"))?;

    log::info!("control --spawn ok: session {}", info.session_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{parse_argv, ControlCommand};

    fn argv(args: &[&str]) -> Vec<String> {
        std::iter::once("claude-launcher.exe")
            .chain(args.iter().copied())
            .map(String::from)
            .collect()
    }

    // B590 (b), the rename's security second pass: an older identity forwards its argv to the running
    // one joined with '|' (previous_instance.rs) and the receiver splits it again, so a link that
    // carries '|' arrives as several arguments. A link launch stays a link launch: no --spawn, no
    // --resume rides in on it, and only a well-formed focus link focuses.
    #[test]
    fn b590_a_pipe_split_link_carries_no_command() {
        let forwarded = r#"C:pp\mizar.exe|mizar://open?x=1|--spawn|{"agent_id":"alpha"}|--resume|0f3c5a8e-1b2c-4d5e-8f90-123456789abc"#;
        let a: Vec<String> = forwarded.split('|').map(str::to_string).collect();
        assert_eq!(parse_argv(&a), None);
        let legacy = r#"C:pp\mizar.exe|coorbit://x|--spawn={"agent_id":"alpha"}"#;
        let b: Vec<String> = legacy.split('|').map(str::to_string).collect();
        assert_eq!(parse_argv(&b), None);
    }

    #[test]
    fn reads_the_shell_quoted_form() {
        let a = argv(&["--spawn", r#"{"agent_id":"alpha"}"#]);
        assert_eq!(
            parse_argv(&a),
            Some(ControlCommand::Spawn(r#"{"agent_id":"alpha"}"#.to_string()))
        );
    }

    #[test]
    fn reads_the_equals_form_windows_shortcuts_produce() {
        let a = argv(&[r#"--spawn={"agent_id":"alpha"}"#]);
        assert_eq!(
            parse_argv(&a),
            Some(ControlCommand::Spawn(r#"{"agent_id":"alpha"}"#.to_string()))
        );
    }

    // B623: the command Claude Code's exit hint names in a Mizar pane - only a session id is taken
    #[test]
    fn b623_resume_takes_a_session_id() {
        let id = "13e9603d-4a07-47c2-b6fa-18106429c30c";
        assert_eq!(
            parse_argv(&argv(&["--resume", id])),
            Some(ControlCommand::Resume(id.to_string()))
        );
        assert_eq!(
            parse_argv(&argv(&[&format!("--resume={id}")])),
            Some(ControlCommand::Resume(id.to_string()))
        );
        assert_eq!(parse_argv(&argv(&["--resume", "not-a-session"])), None);
        assert_eq!(parse_argv(&argv(&["--resume"])), None);
    }

    #[test]
    fn a_plain_launch_carries_no_command() {
        assert_eq!(parse_argv(&argv(&[])), None);
        assert_eq!(parse_argv(&argv(&["--version"])), None);
    }

    #[test]
    fn a_dangling_spawn_flag_is_not_a_command() {
        // Better to refuse than to open a GUI that quietly did nothing it was asked to do.
        assert_eq!(parse_argv(&argv(&["--spawn"])), None);
    }

    #[test]
    fn the_command_may_follow_other_flags() {
        let a = argv(&["--some-future-flag", "--spawn", "{}"]);
        assert_eq!(parse_argv(&a), Some(ControlCommand::Spawn("{}".to_string())));
    }

    #[test]
    fn focus_by_flag_and_by_link() {
        assert_eq!(
            parse_argv(&argv(&["--focus", "3"])),
            Some(ControlCommand::Focus("3".into()))
        );
        assert_eq!(
            parse_argv(&argv(&["--focus=abc"])),
            Some(ControlCommand::Focus("abc".into()))
        );
        assert_eq!(
            parse_argv(&argv(&["coorbit://focus/2"])),
            Some(ControlCommand::Focus("2".into()))
        );
        assert_eq!(parse_argv(&argv(&["--focus"])), None);
        assert_eq!(parse_argv(&argv(&["--focus="])), None);
    }

    // B419 (8b): a link launch can only focus. The attack: a crafted `coorbit:` link whose quote
    // splits `"<exe>" "%1"` into extra arguments, `--spawn` among them.
    #[test]
    fn b419_a_link_launch_never_spawns() {
        let attack = argv(&["coorbit://x", "--spawn", r#"{"agent_id":"alpha"}"#]);
        assert_eq!(parse_argv(&attack), None);
        let attack = argv(&[r#"--spawn={"agent_id":"alpha"}"#, "COORBIT:whatever"]);
        assert_eq!(parse_argv(&attack), None);
        let attack = argv(&["coorbit://focus/2", "--spawn", "{}"]);
        assert_eq!(parse_argv(&attack), Some(ControlCommand::Focus("2".into())));
        // `--focus` from the same argv is ignored too: only the link itself may name the target.
        let attack = argv(&["coorbit://other", "--focus", "3"]);
        assert_eq!(parse_argv(&attack), None);
    }

    // B590: the new `mizar:` scheme gets the same focus-only rule as the old one.
    #[test]
    fn b590_the_new_scheme_is_a_link_launch_too() {
        let attack = argv(&["mizar://x", "--spawn", r#"{"agent_id":"alpha"}"#]);
        assert_eq!(parse_argv(&attack), None);
        let attack = argv(&[r#"--spawn={"agent_id":"alpha"}"#, "MIZAR:whatever"]);
        assert_eq!(parse_argv(&attack), None);
        assert_eq!(
            parse_argv(&argv(&["mizar://focus/2", "--spawn", "{}"])),
            Some(ControlCommand::Focus("2".into()))
        );
        assert_eq!(
            parse_argv(&argv(&["--spawn", "{}", "mizarx"])),
            Some(ControlCommand::Spawn("{}".into()))
        );
        // the statusline shim (handled in `main` before Tauri) is skipped for a link launch
        assert!(super::argv_carries_app_link(&argv(&[
            "mizar:x",
            crate::SHIM_FLAG,
            "abc"
        ])));
        assert!(!super::argv_carries_app_link(&argv(&[crate::SHIM_FLAG, "abc"])));
        assert!(!crate::ui_driver::driver_armed(
            &argv(&["--audit-driver", "mizar://x"]),
            None
        ));
    }

    #[test]
    fn b419_the_normal_launches_still_work() {
        assert_eq!(
            parse_argv(&argv(&["Mizar://focus/abc-123/"])),
            Some(ControlCommand::Focus("abc-123".into()))
        );
        assert_eq!(
            parse_argv(&argv(&["--spawn", "{}"])),
            Some(ControlCommand::Spawn("{}".into()))
        );
        // A word that merely starts with the scheme's letters is no link.
        assert_eq!(
            parse_argv(&argv(&["--spawn", "{}", "coorbitx"])),
            Some(ControlCommand::Spawn("{}".into()))
        );
        assert_eq!(
            parse_argv(&argv(&["--focus", "2"])),
            Some(ControlCommand::Focus("2".into()))
        );
    }

    // B419 (2): the macOS single-instance socket (the channel this argv arrives on) lives in the
    // per-user $TMPDIR, not the shared /tmp (the patched plugin, src-tauri/vendor). Pure, so it runs
    // on every platform.
    #[test]
    fn b419_the_macos_single_instance_socket_is_per_user() {
        use std::ffi::OsStr;
        use std::path::PathBuf;
        use tauri_plugin_single_instance::socket_path_in;
        let name = "app_coorbit_si.sock";
        let user_temp = OsStr::new("/var/folders/ab/xyz/T/");
        let sandboxed_tmpdir = OsStr::new("/private/tmp/claude-sandbox");
        // The per-user folder from confstr wins over whatever $TMPDIR says (a sandbox, sudo).
        assert_eq!(
            socket_path_in(&[Some(user_temp), Some(sandboxed_tmpdir)], name),
            (PathBuf::from("/var/folders/ab/xyz/T/app_coorbit_si.sock"), 0)
        );
        // No confstr answer: $TMPDIR.
        assert_eq!(
            socket_path_in(&[None, Some(user_temp)], name),
            (PathBuf::from("/var/folders/ab/xyz/T/app_coorbit_si.sock"), 1)
        );
        // Nothing usable (absent, relative, too long for a socket address): upstream's /tmp, index 2.
        let fallback = (PathBuf::from("/tmp").join(name), 2);
        let long = format!("/{}", "d".repeat(120));
        assert_eq!(socket_path_in(&[None, None], name), fallback);
        assert_eq!(
            socket_path_in(&[Some(OsStr::new("relative/dir")), Some(OsStr::new(&long))], name),
            fallback
        );
    }

    #[test]
    fn argv_zero_is_never_mistaken_for_a_command() {
        // The executable path itself can contain anything; skipping argv[0] is not optional.
        let a: Vec<String> = vec!["C:/tmp/--spawn=oops/claude-launcher.exe".into()];
        assert_eq!(parse_argv(&a), None);
    }
}
