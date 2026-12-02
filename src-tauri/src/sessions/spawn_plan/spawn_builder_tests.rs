//! T1753: these pin the claude argv / env exactly (a dropped `--resume` or a leaked `-p` was
//! once visible only at runtime); no `pty_host` may move a byte of it.
use super::{
    build_claude_spawn, default_pty_host, effective_pty_host, is_append_mode, parse_pty_host,
    parse_pty_host_on, system_prompt_flag, trust_confirm_window, PtyHost, SpawnInputs, IDLE_COMPACT_ENV,
    SESSION_HOST_UNAVAILABLE, TMUX_HOST_UNAVAILABLE, TRUST_OBSERVE_WINDOW,
};
use std::path::PathBuf;

/// B344: a non-UTF-8 entry (a name or a value) is left out; the rest of the snapshot stands.
#[test]
fn a_non_utf8_env_entry_is_skipped_not_panicked_on() {
    use std::ffi::OsString;
    #[cfg(unix)]
    let bad = || {
        use std::os::unix::ffi::OsStringExt;
        OsString::from_vec(vec![b'x', 0xff, 0xfe])
    };
    #[cfg(windows)]
    let bad = || {
        use std::os::windows::ffi::OsStringExt;
        // An unpaired surrogate: valid UTF-16 to the OS, not valid UTF-8.
        OsString::from_wide(&[0x78, 0xD800])
    };
    let vars = vec![
        (OsString::from("PATH"), OsString::from("/usr/bin")),
        (OsString::from("BAD_VALUE"), bad()),
        (bad(), OsString::from("value")),
        (OsString::from("HOME"), OsString::from("/mock/home")),
    ];
    assert_eq!(
        super::utf8_env_snapshot(vars),
        vec![
            ("PATH".to_string(), "/usr/bin".to_string()),
            ("HOME".to_string(), "/mock/home".to_string()),
        ]
    );
}

fn base() -> SpawnInputs {
    SpawnInputs {
        claude_path: PathBuf::from("/usr/local/bin/claude"),
        resuming: false,
        session_uuid: "abc-123".into(),
        permission: "on".into(),
        cli_model: None,
        cli_effort: None,
        cli_fallback_model: None,
        system_prompt_file: None,
        system_prompt_append: false,
        working_dir: PathBuf::from("/repo/project"),
        parent_env: Vec::new(),
        path_override: None,
        shim_exe: None,
        attach_job: None,
        remote_control: None,
        protected_files: Default::default(),
        lock_bypass: false,
        mod_dir: None,
        resume_hint: None,
        drops_dir: None,
        setting_sources: None,
    }
}

// B49 (MEASURED on 2.1.287): a background session's resume is `claude attach <job>` and nothing
// else; `--resume` exits 1, `attach` opens it and a bracketed paste + CR submits into it.
#[test]
fn b49_a_background_session_is_attached_not_resumed() {
    let plan = build_claude_spawn(&SpawnInputs {
        resuming: true,
        cli_model: Some("opus".into()),
        shim_exe: Some("/x/launcher".into()),
        attach_job: Some("977dd82a".into()),
        remote_control: Some("alpha".into()),
        ..base()
    });
    assert_eq!(plan.args, ["attach", "977dd82a"]);
    assert!(plan.env.iter().any(|(k, _)| k == "CLAUDE_LAUNCHER_SESSION"));
}

#[test]
fn b186_idle_compaction_starts_at_400k_unless_he_set_it() {
    let plan = build_claude_spawn(&base());
    assert!(plan
        .env
        .iter()
        .any(|(k, v)| k == IDLE_COMPACT_ENV && v == "400000"));
    let own = build_claude_spawn(&SpawnInputs {
        parent_env: vec![(IDLE_COMPACT_ENV.into(), "300000".into())],
        ..base()
    });
    let values: Vec<&str> = own
        .env
        .iter()
        .filter(|(k, _)| k == IDLE_COMPACT_ENV)
        .map(|(_, v)| v.as_str())
        .collect();
    assert_eq!(values, ["300000"], "his own value stays, once");
}

#[test]
fn b104_remote_control_is_named_on_fresh_and_resumed_spawns() {
    let fresh = build_claude_spawn(&SpawnInputs {
        remote_control: Some("alpha".into()),
        ..base()
    });
    assert_eq!(
        fresh.args,
        [
            "--session-id",
            "abc-123",
            "--dangerously-skip-permissions",
            "--remote-control",
            "alpha"
        ]
    );
    let resumed = build_claude_spawn(&SpawnInputs {
        resuming: true,
        remote_control: Some("alpha".into()),
        ..base()
    });
    assert_eq!(&resumed.args[..2], ["--resume", "abc-123"]);
    assert!(resumed
        .args
        .windows(2)
        .any(|w| w == ["--remote-control", "alpha"]));
    // off, or an empty name: no flag (the optional value would swallow the next token)
    for rc in [None, Some(String::new()), Some("  ".into())] {
        let plan = build_claude_spawn(&SpawnInputs {
            remote_control: rc,
            ..base()
        });
        assert!(!plan.args.iter().any(|x| x == "--remote-control"));
    }
}

#[test]
fn fresh_session_argv() {
    let plan = build_claude_spawn(&base());
    assert_eq!(plan.program, PathBuf::from("/usr/local/bin/claude"));
    assert_eq!(
        plan.args,
        ["--session-id", "abc-123", "--dangerously-skip-permissions"]
    );
    assert_eq!(plan.cwd, "/repo/project");
}

// s842 obs 23 (MEASURED with the raw tap): a direct-host boot had ZERO SGR colour sequences, a
// tmux one 132 - only the tmux path declared a TERM. The plan owns it for every host.
#[test]
fn the_plan_declares_the_terminal_the_launcher_actually_is() {
    let plan = build_claude_spawn(&base());
    let term: Vec<&String> = plan
        .env
        .iter()
        .filter(|(k, _)| k == "TERM")
        .map(|(_, v)| v)
        .collect();
    assert_eq!(term, vec![&crate::tmux_host::PANE_TERM.to_string()]);
}

#[test]
fn an_inherited_terminal_type_does_not_win_over_ours() {
    // From a `TERM=dumb` shell that reached Claude Code; ours must come last (env applied in order).
    let plan = build_claude_spawn(&SpawnInputs {
        parent_env: vec![("TERM".into(), "dumb".into())],
        ..base()
    });
    let last_term = plan
        .env
        .iter()
        .rfind(|(k, _)| k == "TERM")
        .map(|(_, v)| v.clone());
    assert_eq!(last_term.as_deref(), Some(crate::tmux_host::PANE_TERM));
}

#[test]
fn resume_session_argv() {
    let plan = build_claude_spawn(&SpawnInputs {
        resuming: true,
        ..base()
    });
    assert_eq!(
        plan.args,
        ["--resume", "abc-123", "--dangerously-skip-permissions"]
    );
}

#[test]
fn permission_modes_reach_the_argv() {
    let off = build_claude_spawn(&SpawnInputs {
        permission: "off".into(),
        ..base()
    });
    assert_eq!(off.args, ["--session-id", "abc-123"]);
    let plan_mode = build_claude_spawn(&SpawnInputs {
        permission: "plan".into(),
        ..base()
    });
    assert_eq!(
        plan_mode.args,
        ["--session-id", "abc-123", "--permission-mode", "plan"]
    );
}

#[test]
fn every_optional_flag_in_its_current_order() {
    // The ORDER is the contract: identity → permission → model → effort → fallback → system
    // prompt; a diff of this vector proves a refactor changed nothing.
    let plan = build_claude_spawn(&SpawnInputs {
        resuming: true,
        cli_model: Some("opus".into()),
        cli_effort: Some("high".into()),
        cli_fallback_model: Some("sonnet".into()),
        system_prompt_file: Some("/repo/prompt.md".into()),
        ..base()
    });
    assert_eq!(
        plan.args,
        [
            "--resume",
            "abc-123",
            "--dangerously-skip-permissions",
            "--model",
            "opus",
            "--effort",
            "high",
            "--fallback-model",
            "sonnet",
            "--system-prompt-file",
            "/repo/prompt.md",
        ]
    );
}

#[test]
fn interactive_spawn_never_carries_p() {
    // Fence ①: the PTY transport must stay off `-p`. Every optional input switched on.
    let plan = build_claude_spawn(&SpawnInputs {
        resuming: true,
        cli_model: Some("opus".into()),
        cli_effort: Some("high".into()),
        cli_fallback_model: Some("sonnet".into()),
        system_prompt_file: Some("/repo/prompt.md".into()),
        ..base()
    });
    for forbidden in ["-p", "--print", "--input-format", "--output-format"] {
        assert!(
            !plan.args.iter().any(|a| a == forbidden),
            "{forbidden} leaked into the interactive argv: {:?}",
            plan.args
        );
    }
}

#[test]
fn missing_system_prompt_is_the_callers_call() {
    // The builder never touches the filesystem: `None` = the caller already found the file
    // missing and logged it, so no flag is emitted.
    let plan = build_claude_spawn(&SpawnInputs {
        system_prompt_file: None,
        ..base()
    });
    assert!(!plan.args.iter().any(|a| a == "--system-prompt-file"));
}

// T1902: Append adds the file to CC's own prompt instead of replacing it; one flag per mode.
#[test]
fn append_mode_spawns_with_the_append_flag_only() {
    let plan = build_claude_spawn(&SpawnInputs {
        system_prompt_file: Some("/repo/design-session.md".into()),
        system_prompt_append: true,
        ..base()
    });
    assert_eq!(
        &plan.args[plan.args.len() - 2..],
        ["--append-system-prompt-file", "/repo/design-session.md"]
    );
    assert!(!plan.args.iter().any(|a| a == "--system-prompt-file"));
}

#[test]
fn replace_mode_is_unchanged_and_never_carries_the_append_flag() {
    let plan = build_claude_spawn(&SpawnInputs {
        system_prompt_file: Some("/repo/prompt.md".into()),
        ..base()
    });
    assert_eq!(
        &plan.args[plan.args.len() - 2..],
        ["--system-prompt-file", "/repo/prompt.md"]
    );
    assert!(!plan.args.iter().any(|a| a == "--append-system-prompt-file"));
}

#[test]
fn a_missing_file_in_append_mode_emits_no_prompt_flag() {
    let plan = build_claude_spawn(&SpawnInputs {
        system_prompt_file: None,
        system_prompt_append: true,
        ..base()
    });
    assert!(!plan
        .args
        .iter()
        .any(|a| a == "--system-prompt-file" || a == "--append-system-prompt-file"));
}

#[test]
fn only_an_explicit_append_mode_appends() {
    // A saved config from before T1902 carries no mode: it stays Replace.
    assert!(!is_append_mode(None));
    assert!(!is_append_mode(Some("replace")));
    assert!(!is_append_mode(Some("")));
    assert!(!is_append_mode(Some("APPEND ")));
    assert!(is_append_mode(Some("append")));
    assert_eq!(system_prompt_flag(false), "--system-prompt-file");
    assert_eq!(system_prompt_flag(true), "--append-system-prompt-file");
}

#[test]
fn cc_nesting_env_is_removed_and_filtered() {
    // T1415: env_remove unsets what portable-pty inherits; the filter stops the forwarding loop
    // re-adding the scrubbed keys.
    let plan = build_claude_spawn(&SpawnInputs {
        parent_env: vec![
            ("CLAUDECODE".into(), "1".into()),
            ("CLAUDE_CODE_SESSION_ID".into(), "parent".into()),
            ("ANTHROPIC_API_KEY".into(), "k".into()),
            ("HOME".into(), "/fakehome".into()),
        ],
        ..base()
    });
    assert!(plan.env_remove.contains(&"CLAUDECODE".to_string()));
    assert!(plan.env_remove.contains(&"CLAUDE_CODE_SESSION_ID".to_string()));
    assert_eq!(plan.env_remove.len(), 10); // B590: + MIZAR_CDP_PORT
    assert!(!plan.env.iter().any(|(k, _)| k == "CLAUDECODE"));
    assert!(!plan.env.iter().any(|(k, _)| k == "CLAUDE_CODE_SESSION_ID"));
    assert!(plan.env.contains(&("ANTHROPIC_API_KEY".into(), "k".into())));
    assert!(plan.env.contains(&("HOME".into(), "/fakehome".into())));
}

#[test]
fn b418_the_launchers_own_switches_never_reach_the_child() {
    // B418 (7): the arming switch LC_AUDIT_DRIVER is removed from what portable-pty inherits
    // and never forwarded by the copy loop. LC_HOOK_PORT stays (review: tools inside a session
    // may find the server through it; a port is no secret), as does an unrelated LC_ name.
    let plan = build_claude_spawn(&SpawnInputs {
        parent_env: vec![
            ("LC_AUDIT_DRIVER".into(), "1".into()),
            ("LC_HOOK_PORT".into(), "47123".into()),
            ("LC_ALL".into(), "C.UTF-8".into()),
        ],
        ..base()
    });
    assert!(plan.env_remove.contains(&"LC_AUDIT_DRIVER".to_string()));
    assert!(!plan.env.iter().any(|(key, _)| key == "LC_AUDIT_DRIVER"));
    for k in ["LC_HOOK_PORT", "LC_ALL"] {
        assert!(!plan.env_remove.contains(&k.to_string()), "{k} must stay");
        assert!(plan.env.iter().any(|(key, _)| key == k), "{k} must be forwarded");
    }
}

// T1773: a resume is `--resume <uuid>` and nothing that could carry a prompt or press Enter
// (MEASURED: no resume-time auto-write; "Continue from where you left off" is a literal inside
// `claude` 2.1.278).
#[test]
fn a_resume_writes_nothing_into_the_session() {
    let plan = build_claude_spawn(&SpawnInputs {
        resuming: true,
        session_uuid: "2b9f1c60-0000-4000-8000-000000000001".into(),
        ..base()
    });
    let i = plan
        .args
        .iter()
        .position(|a| a == "--resume")
        .expect("--resume present");
    assert_eq!(plan.args[i + 1], "2b9f1c60-0000-4000-8000-000000000001");
    // Nothing that makes Claude Code answer: no one-shot prompt, no prompt file, no text.
    for flag in ["-p", "--print", "--prompt", "--append-system-prompt"] {
        assert!(!plan.args.iter().any(|a| a == flag), "resume argv carries {flag}");
    }
    assert!(!plan.args.iter().any(|a| a.contains("Continue from where")));
    assert!(!plan.args.iter().any(|a| a.contains('\r')));
}

// T1775: every interactive spawn carries the statusline shim; dropping it puts the bar back on the
// endpoint, silently.
#[test]
fn the_spawn_points_claude_codes_statusline_at_the_shim() {
    let plan = build_claude_spawn(&SpawnInputs {
        shim_exe: Some("/opt/launcher".into()),
        ..base()
    });
    let i = plan
        .args
        .iter()
        .position(|a| a == "--settings")
        .expect("--settings present");
    let json = &plan.args[i + 1];
    let v: serde_json::Value = serde_json::from_str(json).expect("valid JSON");
    assert_eq!(v["statusLine"]["type"], "command");
    assert_eq!(
        v["statusLine"]["command"],
        format!(
            "{} --statusline-shim abc-123",
            crate::statusline_shim::quote_shim_exe("/opt/launcher")
        )
    );
    // Without a known exe the flag is absent rather than broken.
    assert!(!build_claude_spawn(&base()).args.iter().any(|a| a == "--settings"));
}

// B419 (4) + review 2/3: a spawned session is denied the whole config folder (tokens, the
// setting, the mode ledger), in the same per-spawn settings object as the statusline shim; an
// outside spawn while the setting is off also gets the bypass lock.
#[test]
fn b419_every_spawn_denies_the_config_folder() {
    let files = crate::spawn_policy::protected_files_in(&[std::path::Path::new("/opt/cfg")]);
    let settings_of = |plan: &super::SpawnPlan| -> serde_json::Value {
        let i = plan
            .args
            .iter()
            .position(|a| a == "--settings")
            .expect("--settings present");
        assert_eq!(plan.args.iter().filter(|a| *a == "--settings").count(), 1);
        serde_json::from_str(&plan.args[i + 1]).expect("valid JSON")
    };
    let plan = build_claude_spawn(&SpawnInputs {
        shim_exe: Some("/opt/launcher".into()),
        protected_files: files.clone(),
        ..base()
    });
    let v = settings_of(&plan);
    assert_eq!(v["statusLine"]["type"], "command");
    assert_eq!(v["permissions"]["deny"][0], "Read(//opt/cfg)");
    assert_eq!(v["permissions"]["deny"][3], "Edit(//opt/cfg/**)");
    assert_eq!(v["sandbox"]["filesystem"]["denyRead"][0], "/opt/cfg");
    assert!(v["permissions"].get("disableBypassPermissionsMode").is_none());
    let locked = build_claude_spawn(&SpawnInputs {
        permission: String::new(),
        protected_files: files,
        lock_bypass: true,
        ..base()
    });
    let v = settings_of(&locked);
    assert_eq!(v["permissions"]["disableBypassPermissionsMode"], "disable");
}

#[test]
fn b789_the_qa_runner_isolates_the_twin_only() {
    assert_eq!(
        super::qa_setting_sources(false, Some("project,local")).as_deref(),
        Some("project,local")
    );
    assert_eq!(
        super::qa_setting_sources(true, Some("project,local")),
        None,
        "never the shipped Mizar"
    );
    assert_eq!(super::qa_setting_sources(false, Some("project,--settings")), None);
    assert_eq!(super::qa_setting_sources(false, None), None);
    let plan = build_claude_spawn(&SpawnInputs {
        setting_sources: Some("project,local".into()),
        ..base()
    });
    let at = plan
        .args
        .iter()
        .position(|a| a == "--setting-sources")
        .expect("flag");
    assert_eq!(plan.args[at + 1], "project,local");
    let bg = super::background_start_args(&plan.args, false);
    assert!(
        bg.windows(2)
            .any(|w| w[0] == "--setting-sources" && w[1] == "project,local"),
        "kept in the background start"
    );
}

#[test]
fn b780_dropped_copies_are_readable_by_a_rule_not_an_added_dir() {
    let dir = if cfg!(windows) {
        "C:\\state\\drops"
    } else {
        "/state/drops"
    };
    let plan = build_claude_spawn(&SpawnInputs {
        drops_dir: Some(dir.into()),
        ..base()
    });
    assert!(
        !plan.args.iter().any(|a| a == "--add-dir"),
        "no --add-dir (it asks at every start)"
    );
    let at = plan
        .args
        .iter()
        .position(|a| a == "--settings")
        .expect("--settings");
    let v: serde_json::Value = serde_json::from_str(&plan.args[at + 1]).unwrap();
    let rule = format!("Read({}/**)", crate::spawn_policy::rule_path(dir));
    assert_eq!(v["permissions"]["allow"], serde_json::json!([rule]));
}

#[test]
fn b618_a_new_session_loads_mizars_mod_and_its_background_start_keeps_it() {
    let plan = build_claude_spawn(&SpawnInputs {
        mod_dir: Some("/mock/state/mod".into()),
        ..base()
    });
    let at = plan
        .args
        .iter()
        .position(|a| a == "--plugin-dir")
        .expect("--plugin-dir");
    assert_eq!(plan.args[at + 1], "/mock/state/mod");
    let bg = crate::sessions::spawn_plan::background_start_args(&plan.args, false);
    let at = bg.iter().position(|a| a == "--plugin-dir").expect("kept by --bg");
    assert_eq!(bg[at + 1], "/mock/state/mod");
    // no mod: no flag; an attach takes the id only (the background session keeps its own flags)
    assert!(!build_claude_spawn(&base())
        .args
        .iter()
        .any(|a| a == "--plugin-dir"));
    let attach = build_claude_spawn(&SpawnInputs {
        mod_dir: Some("/mock/state/mod".into()),
        attach_job: Some("job1".into()),
        ..base()
    });
    assert_eq!(attach.args, vec!["attach".to_string(), "job1".to_string()]);
}

#[test]
fn path_override_wins_over_the_inherited_path() {
    // The enriched PATH comes AFTER the forwarded one (s703: a Finder .app has no node / claude
    // on PATH).
    let plan = build_claude_spawn(&SpawnInputs {
        parent_env: vec![("PATH".into(), "/usr/bin".into())],
        path_override: Some("/opt/homebrew/bin:/usr/bin".into()),
        ..base()
    });
    let last_path = plan.env.iter().rfind(|(k, _)| k == "PATH").expect("PATH present");
    assert_eq!(last_path.1, "/opt/homebrew/bin:/usr/bin");
}

#[test]
fn launcher_marker_is_always_set() {
    let plan = build_claude_spawn(&base());
    assert_eq!(
        plan.env.last(),
        Some(&("CLAUDE_LAUNCHER_SESSION".to_string(), "1".to_string()))
    );
}

/// s842 point 1: the tmux host boots measurably slower (cold server, pane, `claude`: the dialog
/// came 5.0 s after the attach client's first bytes, past the direct host's 8 s under load).
#[test]
fn the_trust_confirm_window_is_wider_on_the_slower_host() {
    assert_eq!(trust_confirm_window(PtyHost::Direct).as_secs(), 8);
    assert!(trust_confirm_window(PtyHost::Tmux) > trust_confirm_window(PtyHost::Direct));
    // The observe window must outlast BOTH, or the expiry warning can never be written and the
    // miss goes silent again — which is the defect, not the clock.
    assert!(TRUST_OBSERVE_WINDOW > trust_confirm_window(PtyHost::Tmux));
    assert!(TRUST_OBSERVE_WINDOW > trust_confirm_window(PtyHost::Host));
}

#[test]
fn pty_host_parses_and_defaults_to_the_session_host_on_windows() {
    for windows in [false, true] {
        assert_eq!(parse_pty_host_on(Some("tmux"), windows), PtyHost::Tmux);
        assert_eq!(parse_pty_host_on(Some(" tmux "), windows), PtyHost::Tmux);
        assert_eq!(parse_pty_host_on(Some("host"), windows), PtyHost::Host);
        // `direct` stays selectable on both.
        assert_eq!(parse_pty_host_on(Some("direct"), windows), PtyHost::Direct);
    }
    // T1819: absent / empty / unknown = the platform default (Windows: the host; else direct).
    for raw in [None, Some(""), Some("TMUX"), Some("HOST")] {
        assert_eq!(parse_pty_host_on(raw, true), PtyHost::Host, "{raw:?} on Windows");
        assert_eq!(
            parse_pty_host_on(raw, false),
            PtyHost::Direct,
            "{raw:?} off Windows"
        );
    }
    // `parse_pty_host` is the same function on this build's platform.
    assert_eq!(parse_pty_host(None), default_pty_host(cfg!(windows)));
}

#[test]
fn t1819_a_defaulted_config_gets_the_host_where_it_can_run_and_direct_where_it_cannot() {
    use super::pty_host_status_of;
    let win_default = parse_pty_host_on(None, true);
    // Host available: detached, so the "sessions end with the launcher" banner does not show.
    let s = pty_host_status_of(win_default, false, true, false);
    assert!(s.detached && !s.degraded);
    // Host not available (no exe beside the launcher, a job that forbids breakaway): direct,
    // with the log line; the spawn never fails.
    assert_eq!(
        effective_pty_host(win_default, false, false),
        (PtyHost::Direct, Some(SESSION_HOST_UNAVAILABLE))
    );
    // Off Windows the default is direct and silent whatever is installed (tmux stays opt-in).
    for (tmux, host) in [(false, false), (true, true)] {
        assert_eq!(
            effective_pty_host(parse_pty_host_on(None, false), tmux, host),
            (PtyHost::Direct, None)
        );
    }
}

#[test]
fn t1819_the_session_host_is_used_only_when_configured_and_available() {
    // An explicit `direct` keeps the host out of the spawn, whatever this machine could do.
    for (tmux, host) in [(false, false), (true, true), (false, true)] {
        assert_eq!(
            effective_pty_host(parse_pty_host(Some("direct")), tmux, host),
            (PtyHost::Direct, None)
        );
    }
    assert_eq!(
        effective_pty_host(PtyHost::Host, false, true),
        (PtyHost::Host, None)
    );
    // Asked for and not available (macOS, no binary, a job that forbids breakaway): direct, loudly.
    assert_eq!(
        effective_pty_host(PtyHost::Host, true, false),
        (PtyHost::Direct, Some(SESSION_HOST_UNAVAILABLE))
    );
    // tmux availability is not the session host's.
    assert_eq!(
        effective_pty_host(PtyHost::Tmux, false, true),
        (PtyHost::Direct, Some(TMUX_HOST_UNAVAILABLE))
    );
}

#[test]
fn t1819_a_resume_of_a_hosted_session_attaches_whatever_the_key_says() {
    use super::host_for_spawn;
    // The rollback (key removed) with a session still running in its host: attach, never a
    // second claude beside it.
    assert_eq!(host_for_spawn(PtyHost::Direct, true), PtyHost::Host);
    assert_eq!(host_for_spawn(PtyHost::Tmux, true), PtyHost::Host);
    // No live host for the uuid: the configured host, untouched (the no-op guarantee).
    for h in [PtyHost::Direct, PtyHost::Tmux, PtyHost::Host] {
        assert_eq!(host_for_spawn(h, false), h);
    }
}

#[test]
fn t1819_the_banner_hides_on_the_session_host_and_stays_after_a_fallback() {
    use super::pty_host_status_of;
    let s = pty_host_status_of(PtyHost::Host, false, true, false);
    assert!(s.detached && !s.degraded, "host in effect: no banner");
    let s = pty_host_status_of(PtyHost::Host, false, true, true);
    assert!(
        !s.detached && s.degraded,
        "a spawn fell back to direct: the banner stays on"
    );
    let s = pty_host_status_of(PtyHost::Host, false, false, false);
    assert!(!s.detached && s.degraded, "asked for, not available");
    // A direct host is untouched by a fallback flag it never set.
    let s = pty_host_status_of(PtyHost::Direct, false, true, true);
    assert!(!s.detached && !s.degraded);
}

#[test]
fn tmux_host_falls_back_to_direct_with_a_log_line() {
    // No tmux binary at spawn time → direct, loudly. Both `direct` cases stay silent.
    assert_eq!(
        effective_pty_host(PtyHost::Direct, false, false),
        (PtyHost::Direct, None)
    );
    assert_eq!(
        effective_pty_host(PtyHost::Direct, true, true),
        (PtyHost::Direct, None)
    );
    assert_eq!(
        effective_pty_host(PtyHost::Tmux, false, true),
        (PtyHost::Direct, Some(TMUX_HOST_UNAVAILABLE))
    );
    assert_eq!(
        TMUX_HOST_UNAVAILABLE,
        "pty_host=tmux requested but tmux host not available; using direct"
    );
}

#[test]
fn pty_host_status_reports_detached_only_when_tmux_is_in_effect() {
    use super::pty_host_status_of;
    // Direct (explicit, or the default off Windows; the T1818 banner case): not degraded.
    let s = pty_host_status_of(PtyHost::Direct, false, false, false);
    assert!(!s.detached && !s.degraded);
    // tmux asked for, tmux missing: direct AND degraded.
    let s = pty_host_status_of(PtyHost::Tmux, false, false, false);
    assert!(!s.detached && s.degraded);
    let s = pty_host_status_of(PtyHost::Tmux, true, false, false);
    assert!(s.detached && !s.degraded);
}

#[test]
fn t1818_banner_offers_the_host_only_where_it_can_run() {
    use super::pty_host_status_of;
    assert!(pty_host_status_of(PtyHost::Direct, false, true, false).host_available);
    assert!(!pty_host_status_of(PtyHost::Direct, false, false, false).host_available);
}

#[test]
fn t1818_enable_host_sets_the_key_and_keeps_every_other_line() {
    use super::with_pty_host_host;
    // No key yet: added as the first line; the agents list and its comment survive verbatim.
    let body = "# my launcher\nagents:\n  - id: a\n    label: A\n";
    assert_eq!(
        with_pty_host_host(body),
        "pty_host: host\n# my launcher\nagents:\n  - id: a\n    label: A\n"
    );
    // An existing top-level value is replaced, not duplicated; CRLF files stay CRLF.
    let crlf = "pty_host: direct\r\nagents: []\r\n";
    assert_eq!(with_pty_host_host(crlf), "pty_host: host\r\nagents: []\r\n");
    // An INDENTED `pty_host:` belongs to something else and is left alone.
    let nested = "agents:\n  - id: a\n    pty_host: direct\n";
    assert_eq!(
        with_pty_host_host(nested),
        "pty_host: host\nagents:\n  - id: a\n    pty_host: direct\n"
    );
    // An empty / missing file becomes just the key.
    assert_eq!(with_pty_host_host(""), "pty_host: host\n");
    // The written text parses to the host the spawn will use.
    let parsed: serde_yaml::Value = serde_yaml::from_str(&with_pty_host_host(body)).unwrap();
    assert_eq!(parse_pty_host(parsed["pty_host"].as_str()), PtyHost::Host);
}

#[test]
fn tmux_host_is_used_only_when_configured_and_available() {
    // The flag is the ONLY way in: an installed tmux changes nothing on the default host.
    for windows in [false, true] {
        assert_ne!(
            effective_pty_host(parse_pty_host_on(None, windows), true, true).0,
            PtyHost::Tmux
        );
    }
    assert_eq!(
        effective_pty_host(parse_pty_host(Some("tmux")), true, true),
        (PtyHost::Tmux, None)
    );
}

#[test]
fn the_flag_cannot_change_the_argv() {
    // `pty_host` is not an input of the builder: the tmux host wraps this same plan.
    let plan = build_claude_spawn(&base());
    for available in [false, true] {
        let (_host, _note) = effective_pty_host(parse_pty_host(Some("tmux")), available, available);
        assert_eq!(plan, build_claude_spawn(&base()));
    }
    assert_eq!(
        plan.args,
        ["--session-id", "abc-123", "--dangerously-skip-permissions"]
    );
}
