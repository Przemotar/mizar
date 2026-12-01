use super::*;

fn cfg() -> PathBuf {
    PathBuf::from("/srv/u/.claude-launcher/tmux.conf")
}

#[test]
fn session_name_is_prefixed_and_safe_for_tmux_addressing() {
    assert_eq!(session_name("abc-123"), "lc-abc-123");
    // `.` and `:` are tmux address separators — a name carrying them is unaddressable.
    assert_eq!(session_name("a.b:c d"), "lc-a-b-c-d");
    assert!(session_name("x").starts_with(SESSION_PREFIX));
}

/// s842 point 2: the two exit-1 answers of `list-sessions` mean opposite things.
#[test]
fn no_server_and_no_sessions_are_not_the_same_answer() {
    assert!(stderr_means_no_server(
        "no server running on /private/tmp/tmux-501/claude-launcher"
    ));
    assert!(stderr_means_no_server(
        "error connecting to /tmp/tmux-501/claude-launcher (No such file or directory)"
    ));
    // A server that is up and holds nothing — the state that must be REPLACED, not ignored.
    assert!(!stderr_means_no_server("no sessions"));
}

#[test]
fn kill_server_argv_stays_on_the_launcher_socket_and_config() {
    assert_eq!(
        kill_server_args(SOCKET, &cfg()),
        [
            "-u",
            "-L",
            "claude-launcher",
            "-f",
            "/srv/u/.claude-launcher/tmux.conf",
            "kill-server",
        ]
    );
}

fn env_path() -> PathBuf {
    PathBuf::from("/srv/u/.claude-launcher/tmux-env/lc-abc-0.env")
}

#[test]
fn new_session_argv_pins_socket_config_geometry_and_the_claude_command() {
    let args = new_session_args(
        SOCKET,
        &cfg(),
        "lc-abc",
        200,
        50,
        "/repo/project",
        Path::new("/usr/local/bin/claude"),
        &["--session-id".into(), "abc".into()],
        &env_path(),
    );
    assert_eq!(
        args,
        [
            "-u",
            "-L",
            "claude-launcher",
            "-f",
            "/srv/u/.claude-launcher/tmux.conf",
            "new-session",
            "-d",
            "-s",
            "lc-abc",
            "-x",
            "200",
            "-y",
            "50",
            "-c",
            "/repo/project",
            "--",
            "/usr/bin/env",
            "-i",
            "/bin/sh",
            "-c",
            PANE_SCRIPT,
            "sh",
            "/srv/u/.claude-launcher/tmux-env/lc-abc-0.env",
            "/usr/local/bin/claude",
            "--session-id",
            "abc",
        ]
    );
}

/// B334: the tmux server keeps its first client's argv for its whole life, readable by any
/// local process (`ps`). No environment VALUE may be on it - only the env file's path.
#[test]
fn no_env_value_reaches_the_tmux_argv() {
    let env = vec![
        ("ANTHROPIC_API_KEY".to_string(), "sk-test-PLANTED".to_string()),
        ("PATH".to_string(), "/opt/homebrew/bin".to_string()),
    ];
    let (text, _) = env_file_text(&env).unwrap();
    let args = new_session_args(
        SOCKET,
        &cfg(),
        "lc-abc",
        200,
        50,
        "/repo",
        Path::new("/bin/claude"),
        &["--session-id".into(), "abc".into()],
        &env_path(),
    );
    assert!(
        !args
            .iter()
            .any(|a| a.contains("sk-test-PLANTED") || a.contains("ANTHROPIC")),
        "an env value is on the tmux argv: {args:?}"
    );
    assert!(!args.iter().any(|a| a.contains("/opt/homebrew/bin")));
    // ... and it is in the file instead.
    assert!(text.contains("export ANTHROPIC_API_KEY='sk-test-PLANTED'\n"));
}

#[test]
fn the_pane_env_is_the_plans_env_and_nothing_else() {
    let (text, skipped) = env_file_text(&[
        ("PATH".into(), "/opt/homebrew/bin".into()),
        ("TMUX".into(), "/tmp/tmux-501/default,1,0".into()),
        ("TMUX_PANE".into(), "%3".into()),
        ("".into(), "junk".into()),
        ("BAD=KEY".into(), "junk".into()),
        ("a-b".into(), "junk".into()),
        ("1ABC".into(), "junk".into()),
        ("UID".into(), "501".into()),
        ("SHLVL".into(), "2".into()),
        ("CLAUDE_LAUNCHER_SESSION".into(), "1".into()),
    ])
    .unwrap();
    let exports: Vec<&str> = text.lines().filter(|l| l.starts_with("export ")).collect();
    assert_eq!(
        exports,
        [
            "export PATH='/opt/homebrew/bin'",
            "export CLAUDE_LAUNCHER_SESSION='1'",
            // TERM is forced last: tmux would have set it, `env -i` would have wiped it.
            "export TERM='xterm-256color'",
        ]
    );
    // The launcher's own tmux context must not reach a child hosted BY tmux; a name `export`
    // refuses or a bash-readonly one would end the pane's shell before claude starts.
    assert_eq!(
        skipped,
        ["TMUX", "TMUX_PANE", "", "BAD=KEY", "a-b", "1ABC", "UID", "SHLVL"]
    );
    // Everything else in the file is a comment.
    assert!(text
        .lines()
        .all(|l| l.starts_with("export ") || l.starts_with('#')));
}

#[test]
fn a_nul_byte_is_refused_not_truncated() {
    assert!(env_file_text(&[("A".into(), "x\0y".into())]).is_err());
    assert!(env_file_text(&[("A\0B".into(), "x".into())]).is_err());
}

#[test]
fn single_quoting_survives_every_shell_metacharacter() {
    assert_eq!(sh_single_quote("plain"), "'plain'");
    assert_eq!(sh_single_quote("it's"), "'it'\\''s'");
    assert_eq!(sh_single_quote(""), "''");
}

fn scratch_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("lc-b334-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// B334: the file is 0600 from its creation in a 0700 dir, never overwrites a planted file, and
/// the guard removes it.
#[cfg(unix)]
#[test]
fn env_file_is_private_new_and_removed_by_its_guard() {
    use std::os::unix::fs::PermissionsExt;
    let root = scratch_dir("mode");
    let dir = root.join("tmux-env");
    let file = write_env_file(&dir, "lc-x", "export A='1'\n").unwrap();
    let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(file.path()), 0o600, "the env file must be the owner's alone");
    assert_eq!(mode(&dir), 0o700, "the env dir must be the owner's alone");
    assert_eq!(std::fs::read_to_string(file.path()).unwrap(), "export A='1'\n");
    assert!(!file.consumed());
    let path = file.path().to_path_buf();
    drop(file);
    assert!(!path.exists(), "the guard must remove the file");

    // An existing dir with a wider mode is put back to 0700.
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    let again = write_env_file(&dir, "lc-x", "").unwrap();
    assert_eq!(mode(&dir), 0o700);
    drop(again);

    // A symlink in the dir's place is refused, not followed.
    let link = root.join("link-env");
    std::os::unix::fs::symlink(&root, &link).unwrap();
    assert!(write_env_file(&link, "lc-x", "").is_err());
    let _ = std::fs::remove_dir_all(&root);
}

/// B334: a file older than a minute (a spawn that never finished) is swept; a fresh one stays.
#[cfg(unix)]
#[test]
fn a_stale_env_file_is_swept_on_the_next_spawn() {
    let root = scratch_dir("stale");
    let dir = root.join("tmux-env");
    let old = write_env_file(&dir, "lc-old", "export A='1'\n").unwrap();
    let old_path = old.path().to_path_buf();
    std::mem::forget(old); // a launcher killed mid-spawn: no guard ran
    let two_minutes_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(120);
    std::fs::File::options()
        .write(true)
        .open(&old_path)
        .unwrap()
        .set_modified(two_minutes_ago)
        .unwrap();
    let fresh = write_env_file(&dir, "lc-new", "").unwrap();
    assert!(!old_path.exists(), "a stale env file must be swept");
    assert!(fresh.path().exists(), "a fresh one must stay");
    // The launcher-start sweep (review 4) is the same pass, without a spawn.
    let other = dir.join("lc-other-0.env");
    std::fs::write(&other, "").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&other)
        .unwrap()
        .set_modified(two_minutes_ago)
        .unwrap();
    sweep_stale_env_files_in(&dir);
    assert!(!other.exists(), "the start-up sweep must remove a stale env file");
    assert!(fresh.path().exists(), "the start-up sweep must keep a fresh one");
    drop(fresh);
    let _ = std::fs::remove_dir_all(&root);
}

/// B334: what the pane's shell makes of the file IS the environment claude gets: every byte of
/// a hostile value comes through, the shell's own variables do not, and the file is gone.
#[cfg(unix)]
#[test]
fn the_pane_script_round_trips_the_env_and_removes_the_file() {
    let root = scratch_dir("sh");
    let hostile = "a'b\"c $HOME `id` $(id) \\n\nline2\ttab \u{1F600} '' end'";
    let env = vec![
        ("B334_HOSTILE".to_string(), hostile.to_string()),
        ("B334_EMPTY".to_string(), String::new()),
        ("PWD".to_string(), "/mock/launcher-cwd".to_string()),
        ("PATH".to_string(), "/usr/bin:/bin".to_string()),
    ];
    let (text, _) = env_file_text(&env).unwrap();
    let file = write_env_file(&root.join("tmux-env"), "lc-rt", &text).unwrap();
    // The pane argv after `--`, run directly (no tmux): `env -i /bin/sh -c SCRIPT sh FILE prog`.
    let args = new_session_args(
        SOCKET,
        &cfg(),
        "lc-rt",
        200,
        50,
        "/tmp",
        Path::new("/usr/bin/env"),
        &["-0".into()],
        file.path(),
    );
    let dash = args.iter().position(|a| a == "--").unwrap();
    let out = std::process::Command::new(&args[dash + 1])
        .args(&args[dash + 2..])
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let mut got: Vec<(String, String)> = String::from_utf8(out.stdout)
        .unwrap()
        .split('\0')
        .filter(|kv| !kv.is_empty())
        .map(|kv| {
            let (k, v) = kv.split_once('=').unwrap();
            (k.to_string(), v.to_string())
        })
        .collect();
    got.sort();
    let mut want = env.clone();
    want.push(("TERM".into(), PANE_TERM.into()));
    want.sort();
    assert_eq!(got, want, "the child env must be exactly the plan's");
    assert!(file.consumed(), "the pane must remove its env file");
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn attach_kill_has_list_resize_argv() {
    // The shared prefix `-u -L <socket> -f <config>` (s842: `-u` states UTF-8).
    const PREFIX: usize = 5;
    assert_eq!(attach_args(SOCKET, &cfg(), "lc-abc").last().unwrap(), "lc-abc");
    assert_eq!(
        attach_args(SOCKET, &cfg(), "lc-abc")[PREFIX..],
        ["attach-session", "-t", "lc-abc"]
    );
    assert_eq!(
        has_session_args(SOCKET, &cfg(), "lc-abc")[PREFIX..],
        ["has-session", "-t", "lc-abc"]
    );
    assert_eq!(
        kill_session_args(SOCKET, &cfg(), "lc-abc")[PREFIX..],
        ["kill-session", "-t", "lc-abc"]
    );
    assert_eq!(
        list_sessions_args(SOCKET, &cfg())[PREFIX..],
        ["list-sessions", "-F", "#{session_name} #{pane_dead}"]
    );
    assert_eq!(
        resize_window_args(SOCKET, &cfg(), "lc-abc", 120, 30)[PREFIX..],
        ["resize-window", "-t", "lc-abc", "-x", "120", "-y", "30"]
    );
    // B378: the `/exit` submit - a look at the screen, its own buffer, a bracketed paste that
    // deletes it, then Enter; every pane target by exact session name.
    assert_eq!(
        capture_screen_args(SOCKET, &cfg(), "lc-abc")[PREFIX..],
        ["capture-pane", "-p", "-e", "-t", "=lc-abc:"]
    );
    assert_eq!(
        set_buffer_args(SOCKET, &cfg(), "lc-abc-submit", "/exit")[PREFIX..],
        ["set-buffer", "-b", "lc-abc-submit", "--", "/exit"]
    );
    assert_eq!(
        paste_buffer_args(SOCKET, &cfg(), "lc-abc-submit", "lc-abc")[PREFIX..],
        [
            "paste-buffer",
            "-d",
            "-p",
            "-b",
            "lc-abc-submit",
            "-t",
            "=lc-abc:"
        ]
    );
    assert_eq!(
        send_enter_args(SOCKET, &cfg(), "lc-abc")[PREFIX..],
        ["send-keys", "-t", "=lc-abc:", "Enter"]
    );
    // The quiet check: the same screen twice, or nothing is typed.
    assert_eq!(screens_settled("❯\n", "❯\n"), Ok(()));
    assert!(screens_settled("✻ Pondering… (1s)\n❯\n", "✶ Pondering… (2s)\n❯\n").is_err());
    // Every command carries the dedicated socket, the launcher config and the UTF-8 flag.
    for args in [
        capture_screen_args(SOCKET, &cfg(), "lc-abc"),
        set_buffer_args(SOCKET, &cfg(), "lc-abc-submit", "/exit"),
        paste_buffer_args(SOCKET, &cfg(), "lc-abc-submit", "lc-abc"),
        send_enter_args(SOCKET, &cfg(), "lc-abc"),
        attach_args(SOCKET, &cfg(), "lc-abc"),
        kill_session_args(SOCKET, &cfg(), "lc-abc"),
        list_sessions_args(SOCKET, &cfg()),
        kill_server_args(SOCKET, &cfg()),
        new_session_args(
            SOCKET,
            &cfg(),
            "lc-abc",
            200,
            50,
            "/repo",
            Path::new("/bin/claude"),
            &[],
            &env_path(),
        ),
    ] {
        assert_eq!(args[0..3], ["-u", "-L", "claude-launcher"]);
        assert_eq!(args[3], "-f");
    }
}

#[test]
fn config_turns_off_everything_the_parsers_would_read_or_resize() {
    for line in [
        "set -g window-size manual",
        "setw -g aggressive-resize off",
        "set -g status off",
        "set -g destroy-unattached off",
        "set -g remain-on-exit off",
        "set -g default-terminal \"xterm-256color\"",
        "set -g history-limit 50000",
        "set -g escape-time 0",
        "set -g mouse off",
    ] {
        assert!(TMUX_CONF.contains(line), "missing tmux config line: {line}");
    }
}

#[test]
fn dead_sessions_are_only_our_own_and_only_the_dead_ones() {
    let listing = "lc-abc 0\nlc-def 1\nlc-ghi 1\nmy-own-work 1\n";
    assert_eq!(dead_session_names(listing), ["lc-def", "lc-ghi"]);
    assert!(dead_session_names("").is_empty());
    assert!(dead_session_names("garbage-without-a-field\n").is_empty());
}

/// The one test that runs tmux. Skips (loudly, as a pass) when tmux is not installed — the
/// host degrades to direct in exactly that case, so a red test here would be a lie.
#[test]
fn tmux_session_survives_its_client_being_killed() {
    let Some(bin) = which::which("tmux").ok() else {
        eprintln!("SKIP tmux_session_survives_its_client_being_killed: no tmux on PATH");
        return;
    };
    let dir = std::env::temp_dir().join(format!("lc-tmux-it-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let host = TmuxHost {
        bin,
        socket: format!("claude-launcher-test-{}", std::process::id()),
        config: dir.join("tmux.conf"),
    };
    host.ensure_config().unwrap();
    let name = session_name("integration-uuid");
    // B334: held until the end, so the pane's env file is removed on every path.
    let _env_file = host
        .create_session(
            &name,
            PARSER_COLS,
            PARSER_ROWS,
            "/tmp",
            Path::new("/bin/sh"),
            &["-c".into(), "printf 'MARKER-ALIVE\\n'; sleep 30".into()],
            &[],
        )
        .unwrap();
    assert!(host.has_session(&name), "session was not created");
    assert_eq!(
        host.display(&name, "#{window_width}x#{window_height}").unwrap(),
        format!("{PARSER_COLS}x{PARSER_ROWS}"),
        "geometry must be pinned at creation"
    );

    // Attach a real client through a PTY (what the launcher does), then kill it (what closing
    // the launcher does) and prove the session — and its command — are still there.
    let pair = portable_pty::native_pty_system()
        .openpty(portable_pty::PtySize {
            rows: PARSER_ROWS,
            cols: PARSER_COLS,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
    let mut cmd = portable_pty::CommandBuilder::new(&host.bin);
    for a in host.attach_argv(&name) {
        cmd.arg(a);
    }
    cmd.env("TERM", PANE_TERM);
    let mut client = pair.slave.spawn_command(cmd).unwrap();
    drop(pair.slave);
    // Keep the client's own output — when an attach fails (a terminfo the client cannot use,
    // a socket it cannot reach) tmux says so THERE and nowhere else.
    let client_out = std::sync::Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
    {
        let sink = std::sync::Arc::clone(&client_out);
        let mut reader = pair.master.try_clone_reader().unwrap();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = std::io::Read::read(&mut reader, &mut buf) {
                if n == 0 {
                    break;
                }
                sink.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        });
    }
    let mut attached = false;
    for _ in 0..50 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        if host.display(&name, "#{session_attached}").as_deref() == Ok("1") {
            attached = true;
            break;
        }
    }
    assert!(
        attached,
        "client never attached; tmux said: {}",
        String::from_utf8_lossy(&client_out.lock().unwrap())
    );
    client.kill().unwrap();
    let _ = client.wait();
    drop(pair.master);

    std::thread::sleep(std::time::Duration::from_millis(500));
    assert!(host.has_session(&name), "session died with its client");
    let screen = host.capture_pane(&name).unwrap();
    assert!(
        screen.contains("MARKER-ALIVE"),
        "reattached screen lost its scrollback: {screen:?}"
    );

    host.kill_session(&name).unwrap();
    assert!(!host.has_session(&name), "explicit kill left the session alive");
    let _ = host.run(&{
        let mut a = base_args(&host.socket, &host.config);
        a.push("kill-server".into());
        a
    });
    let _ = std::fs::remove_dir_all(&dir);
}

/// Review 1: the pane removes its file with `/bin/rm`, not the `rm` the session's PATH finds
/// first (a trash wrapper, or none at all).
#[cfg(unix)]
#[test]
fn the_env_file_is_removed_whatever_rm_the_session_path_finds() {
    use std::os::unix::fs::PermissionsExt;
    let root = scratch_dir("rm");
    let fake_bin = root.join("bin");
    std::fs::create_dir_all(&fake_bin).unwrap();
    let fake_rm = fake_bin.join("rm");
    std::fs::write(&fake_rm, "#!/bin/sh\nexit 0\n").unwrap();
    std::fs::set_permissions(&fake_rm, std::fs::Permissions::from_mode(0o755)).unwrap();
    for path in [
        fake_bin.to_string_lossy().into_owned(),
        "/nonexistent".to_string(),
    ] {
        let (text, _) = env_file_text(&[("PATH".into(), path.clone())]).unwrap();
        let file = write_env_file(&root.join("tmux-env"), "lc-rm", &text).unwrap();
        let args = new_session_args(
            SOCKET,
            &cfg(),
            "lc-rm",
            200,
            50,
            "/tmp",
            Path::new("/usr/bin/true"),
            &[],
            file.path(),
        );
        let dash = args.iter().position(|a| a == "--").unwrap();
        let out = std::process::Command::new(&args[dash + 1])
            .args(&args[dash + 2..])
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(file.consumed(), "PATH={path}: the env file stayed");
    }
    let _ = std::fs::remove_dir_all(&root);
}

/// Review 5: `env` would read a program path with `=` as an assignment.
#[test]
fn a_program_path_with_an_equals_sign_is_refused() {
    assert!(check_program(Path::new("/opt/a=b/claude")).is_err());
    assert!(check_program(Path::new("/opt/claude/bin/claude")).is_ok());
    let host = TmuxHost {
        bin: PathBuf::from("/nonexistent/tmux"),
        socket: "unused".into(),
        config: std::env::temp_dir().join("lc-b334-unused").join("tmux.conf"),
    };
    let err = host
        .create_session("lc-x", 200, 50, "/tmp", Path::new("/opt/a=b/claude"), &[], &[])
        .unwrap_err();
    assert!(err.contains("'='"), "{err}");
}

/// Review 3: a directory another user owns is refused before anything is written to it.
#[cfg(unix)]
#[test]
fn an_env_dir_of_another_user_is_refused() {
    if unsafe { libc::getuid() } == 0 {
        eprintln!("SKIP an_env_dir_of_another_user_is_refused: running as root");
        return;
    }
    let root_owned = Path::new("/");
    let meta = std::fs::symlink_metadata(root_owned).unwrap();
    let err = check_env_dir_owner(root_owned, &meta).unwrap_err();
    assert!(err.contains("belongs to uid 0"), "{err}");
    // Our own directory passes.
    let mine = scratch_dir("owner");
    let meta = std::fs::symlink_metadata(&mine).unwrap();
    assert!(check_env_dir_owner(&mine, &meta).is_ok());
    let _ = std::fs::remove_dir_all(&mine);
}

/// B334 against a real tmux: a planted token reaches the pane's environment, appears in no
/// process's command line (`ps`), and its env file is gone once the pane started. Skips without
/// tmux.
#[test]
fn a_planted_token_reaches_the_pane_but_no_command_line() {
    let Some(bin) = which::which("tmux").ok() else {
        eprintln!("SKIP a_planted_token_reaches_the_pane_but_no_command_line: no tmux");
        return;
    };
    let dir = scratch_dir("tmux-ps");
    let host = TmuxHost {
        bin,
        socket: format!("claude-launcher-b334-{}", std::process::id()),
        config: dir.join("tmux.conf"),
    };
    host.ensure_config().unwrap();
    let name = session_name("b334-uuid");
    // Unique per run: the shell that started this test may carry the literal prefix itself.
    let token = format!("sk-test-PLANTED-{}", uuid::Uuid::new_v4().simple());
    let env_file = host
        .create_session(
            &name,
            PARSER_COLS,
            PARSER_ROWS,
            "/tmp",
            Path::new("/bin/sh"),
            &[
                "-c".into(),
                "printf 'SEEN=%s\\n' \"$B334_PLANTED\"; sleep 30".into(),
            ],
            &[
                ("B334_PLANTED".into(), token.clone()),
                ("PATH".into(), "/usr/bin:/bin".into()),
            ],
        )
        .unwrap();
    let mut seen = String::new();
    for _ in 0..50 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        seen = host.capture_pane(&name).unwrap_or_default();
        if seen.contains("SEEN=") {
            break;
        }
    }
    let ps = std::process::Command::new("ps")
        .args(["-axww", "-o", "command"])
        .output()
        .unwrap();
    let ps = String::from_utf8_lossy(&ps.stdout);
    let consumed = env_file.consumed();
    host.kill_session(&name).unwrap();
    let _ = host.run(&kill_server_args(&host.socket, &host.config));
    let _ = std::fs::remove_dir_all(&dir);

    assert!(
        seen.contains(&format!("SEEN={token}")),
        "the pane did not get the variable: {seen:?}"
    );
    assert!(
        ps.contains(&host.socket),
        "ps did not list the test's tmux server"
    );
    assert!(
        !ps.contains(&token),
        "the token is on a command line: {:?}",
        ps.lines().filter(|l| l.contains(&token)).collect::<Vec<_>>()
    );
    assert!(consumed, "the pane must remove its env file once read");
}

/// Review 2 against a real tmux: a pane that is alive but never read its env file is KILLED
/// on the timeout, so the direct-host fallback cannot run a second claude beside it. Skips
/// without tmux.
#[test]
fn a_pane_that_never_read_its_env_file_is_killed_on_the_timeout() {
    let Some(bin) = which::which("tmux").ok() else {
        eprintln!("SKIP a_pane_that_never_read_its_env_file_is_killed_on_the_timeout: no tmux");
        return;
    };
    let dir = scratch_dir("tmux-timeout");
    let host = TmuxHost {
        bin,
        socket: format!("claude-launcher-b334t-{}", std::process::id()),
        config: dir.join("tmux.conf"),
    };
    host.ensure_config().unwrap();
    let name = session_name("b334-timeout");
    // A pane that stays up and never touches the file (not the launcher's pane script).
    let mut args = base_args(&host.socket, &host.config);
    args.extend(
        [
            "new-session",
            "-d",
            "-s",
            &name,
            "-x",
            "200",
            "-y",
            "50",
            "--",
            "/bin/sleep",
            "30",
        ]
        .map(String::from),
    );
    host.run_ok(&args).unwrap();
    let env_file = write_env_file(&dir.join("tmux-env"), &name, "export A='1'\n").unwrap();
    let result = host.await_pane_start(&name, &env_file, 3, std::time::Duration::from_millis(100));
    let still_there = host.has_session(&name);
    let _ = host.kill_session(&name);
    let _ = host.run(&kill_server_args(&host.socket, &host.config));
    drop(env_file);
    let _ = std::fs::remove_dir_all(&dir);

    let err = result.unwrap_err();
    assert!(err.contains("did not read its env file"), "{err}");
    assert!(!still_there, "the timed-out session must be killed");
}

/// The parser grid: the window is created at it, FOLLOWS the launcher's PTY (`pty_resize` ->
/// `resize_if_hosted`), and an attaching client never moves it (`window-size manual`). Skips
/// without tmux.
#[test]
fn window_geometry_is_pinned_and_follows_only_the_launcher() {
    let Some(bin) = which::which("tmux").ok() else {
        eprintln!("SKIP window_geometry_is_pinned_and_follows_only_the_launcher: no tmux");
        return;
    };
    let dir = std::env::temp_dir().join(format!("lc-tmux-geo-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let host = TmuxHost {
        bin,
        socket: format!("claude-launcher-geo-{}", std::process::id()),
        config: dir.join("tmux.conf"),
    };
    host.ensure_config().unwrap();
    let name = session_name("geometry-uuid");
    // B334: held until the end, so the pane's env file is removed on every path.
    let _env_file = host
        .create_session(
            &name,
            PARSER_COLS,
            PARSER_ROWS,
            "/tmp",
            Path::new("/bin/sh"),
            &["-c".into(), "sleep 30".into()],
            &[],
        )
        .unwrap();
    let size = |what: &str| {
        let g = host.display(&name, "#{window_width}x#{window_height}").unwrap();
        println!("GEOMETRY {what}: {g}");
        g
    };
    assert_eq!(size("at creation"), "200x50");

    // A client at a DIFFERENT size attaches: the window must not move.
    let pair = portable_pty::native_pty_system()
        .openpty(portable_pty::PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
    let mut cmd = portable_pty::CommandBuilder::new(&host.bin);
    for a in host.attach_argv(&name) {
        cmd.arg(a);
    }
    cmd.env("TERM", PANE_TERM);
    let mut client = pair.slave.spawn_command(cmd).unwrap();
    drop(pair.slave);
    for _ in 0..50 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        if host.display(&name, "#{session_attached}").as_deref() == Ok("1") {
            break;
        }
    }
    assert_eq!(size("with an 80x24 client attached"), "200x50");

    // The launcher resizes its PTY → the window follows, one size of truth.
    host.resize_window(&name, 120, 30).unwrap();
    assert_eq!(size("after pty_resize to 120x30"), "120x30");

    // The launcher closes; on the next attach the spawn path puts the window back on the grid
    // the freshly opened PTY has (what `host_the_session` does).
    client.kill().unwrap();
    let _ = client.wait();
    drop(pair.master);
    std::thread::sleep(std::time::Duration::from_millis(500));
    assert_eq!(size("after the client was killed"), "120x30");
    host.resize_window(&name, PARSER_COLS, PARSER_ROWS).unwrap();
    assert_eq!(size("after re-attach"), "200x50");

    host.kill_session(&name).unwrap();
    let _ = host.run(&{
        let mut a = base_args(&host.socket, &host.config);
        a.push("kill-server".into());
        a
    });
    let _ = std::fs::remove_dir_all(&dir);
}

// ---------------------------------------------------------------------
// The survival probe: a REAL `claude` in a real tmux session. `#[ignore]`: it costs quota and
// needs a logged-in `claude` on PATH:
//     cargo test --lib -- --ignored --nocapture tmux_survival_probe
// "Close the launcher" is done on what matters, the PTY client attached to the session.
// ---------------------------------------------------------------------

struct AttachedClient {
    child: Box<dyn portable_pty::Child + Send + Sync>,
    master: Box<dyn portable_pty::MasterPty + Send>,
    pid: u32,
}

#[cfg(test)]
fn attach_client(host: &TmuxHost, name: &str) -> AttachedClient {
    let pair = portable_pty::native_pty_system()
        .openpty(portable_pty::PtySize {
            rows: PARSER_ROWS,
            cols: PARSER_COLS,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
    let mut cmd = portable_pty::CommandBuilder::new(&host.bin);
    for a in host.attach_argv(name) {
        cmd.arg(a);
    }
    cmd.env("TERM", PANE_TERM);
    let child = pair.slave.spawn_command(cmd).unwrap();
    drop(pair.slave);
    let pid = child.process_id().unwrap();
    for _ in 0..80 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        if host.display(name, "#{session_attached}").as_deref() == Ok("1") {
            break;
        }
    }
    AttachedClient {
        child,
        master: pair.master,
        pid,
    }
}

#[test]
#[ignore = "starts a real claude session (costs quota); run with --ignored"]
fn tmux_survival_probe() {
    let bin = which::which("tmux").expect("tmux");
    let claude = which::which("claude").expect("claude on PATH");
    let dir = std::env::temp_dir().join(format!("lc-survival-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let host = TmuxHost {
        bin,
        socket: format!("claude-launcher-survival-{}", std::process::id()),
        config: dir.join("tmux.conf"),
    };
    host.ensure_config().unwrap();
    let uuid = uuid::Uuid::new_v4().to_string();
    let name = session_name(&uuid);
    // Run from a Claude Code session, the env would mark the child nested (T1415); scrubbed.
    // B357: vars_os - `vars()` panics on a non-UTF-8 entry (B344); such an entry is skipped.
    let env: Vec<(String, String)> = std::env::vars_os()
        .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
        .filter(|(k, _)| !k.starts_with("CLAUDE"))
        .collect();
    // A folder `claude` already trusts, or the probe's first screen is the trust dialog.
    let cwd = std::env::var("LC_SURVIVAL_CWD")
        .unwrap_or_else(|_| std::env::var("HOME").unwrap_or_else(|_| "/tmp".into()));
    // B334: held until the end, so the pane's env file is removed on every path.
    let _env_file = host
        .create_session(
            &name,
            PARSER_COLS,
            PARSER_ROWS,
            &cwd,
            &claude,
            &[
                "--session-id".into(),
                uuid.clone(),
                "--dangerously-skip-permissions".into(),
                "--model".into(),
                "haiku".into(),
            ],
            &env,
        )
        .unwrap();

    let mut client = attach_client(&host, &name);
    // Boot + one prompt, typed into the pane the way the launcher types into its PTY.
    std::thread::sleep(std::time::Duration::from_secs(12));
    let marker = "SURVIVAL-MARKER-1753";
    {
        let mut w = client.master.take_writer().unwrap();
        use std::io::Write;
        w.write_all(format!("reply with exactly {marker}\r").as_bytes())
            .unwrap();
        w.flush().unwrap();
    }
    let mut answered = false;
    for _ in 0..60 {
        std::thread::sleep(std::time::Duration::from_secs(1));
        if host
            .capture_pane(&name)
            .unwrap_or_default()
            .matches(marker)
            .count()
            >= 2
        {
            answered = true;
            break;
        }
    }
    let pane_pid = host.display(&name, "#{pane_pid}").unwrap();
    println!("PROBE setup: session={name} pane_pid={pane_pid} answered={answered}");

    for round in 1..=2 {
        for (label, hard) in [("a", false), ("c", true)] {
            if hard {
                let out = std::process::Command::new("kill")
                    .args(["-9", &client.pid.to_string()])
                    .output()
                    .unwrap();
                assert!(out.status.success() || !out.stderr.is_empty());
            } else {
                client.child.kill().unwrap();
            }
            let _ = client.child.wait();
            std::thread::sleep(std::time::Duration::from_secs(2));
            let alive = host.has_session(&name);
            let pid_now = host.display(&name, "#{pane_pid}").unwrap_or_default();
            client = attach_client(&host, &name);
            std::thread::sleep(std::time::Duration::from_secs(2));
            let screen = host.capture_pane(&name).unwrap_or_default();
            let kept = screen.contains(marker);
            println!(
                "SURVIVAL {label}{round} ({}): session_alive={alive} claude_pid={pid_now} \
                 (was {pane_pid}) screen_kept_marker={kept} -> {}",
                if hard {
                    "kill -9 of the launcher process"
                } else {
                    "launcher close (PTY client ends)"
                },
                if alive && pid_now == pane_pid && kept {
                    "PASS"
                } else {
                    "FAIL"
                }
            );
            assert!(alive && pid_now == pane_pid);
        }
        println!(
            "SURVIVAL b{round} (⟳ relaunch path): DON'T-KNOW — the launcher's single-instance \
             guard blocks a second GUI while the owner's launcher runs, so the rebuild-relaunch \
             leg was not exercised here"
        );
    }

    let _ = client.child.kill();
    host.kill_session(&name).unwrap();
    let _ = host.run(&{
        let mut a = base_args(&host.socket, &host.config);
        a.push("kill-server".into());
        a
    });
    let _ = std::fs::remove_dir_all(&dir);
}
