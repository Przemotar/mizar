//! What the user's login shell knows and an app opened from Finder, the Dock or a desktop menu does
//! not: `PATH` with nvm, fnm, Volta or an npm prefix, and the variables Claude Code is set up with
//! (`ANTHROPIC_BASE_URL`, `CLAUDE_CODE_USE_BEDROCK`, `AWS_PROFILE`, a proxy). launchd starts an app with
//! neither, so `claude` from npm was "not found" and a provider set in `~/.zshrc` was not used, while
//! the same Mizar opened from a terminal had both.
//!
//! The shell runs once per start, in the user's home folder and beside the rest of the start; whoever
//! needs `claude` waits for it. It asks this very program for its environment (`--print-env`), so
//! nothing the profile prints is taken for a variable. `MIZAR_RESOLVING_ENVIRONMENT=1` is set
//! meanwhile, for a profile that starts something of its own (tmux, a prompt). Nothing is stored.

/// `<app> --print-env`: the environment, NUL-separated, after [`MARK`].
pub const PRINT_FLAG: &str = "--print-env";
#[cfg(unix)]
const MARK: &str = "\0MIZAR-ENV\0";

#[cfg(unix)]
pub fn print() {
    use std::io::Write;
    use std::os::unix::ffi::OsStrExt;
    let mut out = MARK.as_bytes().to_vec();
    for (k, v) in std::env::vars_os() {
        out.extend_from_slice(k.as_bytes());
        out.push(b'=');
        out.extend_from_slice(v.as_bytes());
        out.push(0);
    }
    let _ = std::io::stdout().write_all(&out);
}
#[cfg(not(unix))]
pub fn print() {}

/// The login shell's answer: its `PATH`, and the variables this process does not have.
#[cfg(unix)]
#[derive(Debug, Default, PartialEq)]
pub(crate) struct LoginEnv {
    pub path: Option<String>,
    pub vars: Vec<(String, String)>,
}

#[cfg(unix)]
mod unix {
    use super::{LoginEnv, MARK, PRINT_FLAG};
    use std::path::Path;
    use std::sync::{Condvar, Mutex, OnceLock};
    use std::time::Duration;

    /// The shell is stopped after this long; a start waits for it no longer either.
    const SHELL_MAX: Duration = Duration::from_secs(6);

    static ANSWER: OnceLock<LoginEnv> = OnceLock::new();
    static PENDING: Mutex<bool> = Mutex::new(false);
    static DONE: Condvar = Condvar::new();
    /// What came of it, for the log: the shell is often done before the app has a log.
    static SAID: OnceLock<String> = OnceLock::new();
    static LOGGED: std::sync::Once = std::sync::Once::new();

    /// The shell's own state, or this lookup's: never handed to a session.
    fn is_shell_state(key: &str) -> bool {
        matches!(
            key,
            "PATH" | "PWD" | "OLDPWD" | "SHLVL" | "_" | "LINES" | "COLUMNS"
        ) || key.starts_with("TERM")
            || key.starts_with("MIZAR_")
    }

    /// What the printed text says, less what this process has already (its own value wins). Pure.
    pub(super) fn parse(text: &str, has: &dyn Fn(&str) -> bool) -> Option<LoginEnv> {
        let (_, vars) = text.split_once(MARK)?;
        let mut env = LoginEnv::default();
        for (k, v) in vars.split('\0').filter_map(|l| l.split_once('=')) {
            if k == "PATH" && !v.is_empty() {
                env.path = Some(v.into());
            } else if !k.is_empty() && !is_shell_state(k) && !has(k) {
                env.vars.push((k.into(), v.into()));
            }
        }
        Some(env)
    }

    /// The flags that make a shell read its profile and its rc file; None for one that has no such flags.
    pub(super) fn shell_args(shell: &Path) -> Option<[&'static str; 3]> {
        let name = shell.file_name()?.to_str()?;
        matches!(name, "zsh" | "bash" | "fish" | "ksh" | "sh" | "dash").then_some(["-i", "-l", "-c"])
    }

    /// Opened from a terminal (or by a script) the environment is the shell's already.
    pub(super) fn opened_from_desktop(has: &dyn Fn(&str) -> bool) -> bool {
        !has("SHLVL") && !has("TERM")
    }

    pub(super) fn ask(shell: &Path, exe: &Path, home: &Path, has: &dyn Fn(&str) -> bool) -> Option<LoginEnv> {
        let args = shell_args(shell)?;
        let mut cmd = crate::silent_command(&shell.to_string_lossy());
        cmd.args(args)
            .arg(format!("\"$MIZAR_ENV_EXE\" {PRINT_FLAG}"))
            .env("MIZAR_ENV_EXE", exe)
            .env("MIZAR_RESOLVING_ENVIRONMENT", "1")
            .current_dir(home);
        crate::sessions::scrub_child_env(&mut cmd);
        let out = crate::github_clone::run_text_tracked(cmd, SHELL_MAX, &crate::github_clone::OTHER_QUERIES);
        match out {
            Ok((_, text, _)) => parse(&text, has),
            Err(_) => None,
        }
    }

    /// From `run`, before anything asks for `claude`.
    pub(crate) fn start() {
        let has = |k: &str| std::env::var_os(k).is_some();
        if !opened_from_desktop(&has) {
            return;
        }
        let (Ok(exe), Some(home)) = (std::env::current_exe(), crate::path::user_home()) else {
            return;
        };
        let shell = std::env::var_os("SHELL").unwrap_or_else(|| "/bin/zsh".into());
        *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = true;
        std::thread::spawn(move || {
            let from = std::time::Instant::now();
            let answer = ask(Path::new(&shell), &exe, &home, &has);
            let ms = from.elapsed().as_millis();
            let said = match &answer {
                Some(e) => format!("its PATH and {} variable(s) more, in {ms} ms", e.vars.len()),
                None => format!(
                    "{shell:?} gave no environment in {ms} ms; claude is looked for in the known places"
                ),
            };
            let _ = SAID.set(said);
            if let Some(e) = answer {
                let _ = ANSWER.set(e);
            }
            *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = false;
            DONE.notify_all();
        });
    }

    /// The answer if it is there; never waits.
    pub(crate) fn known() -> Option<&'static LoginEnv> {
        ANSWER.get()
    }

    /// The answer, waited for while the shell still runs. Not for the main thread.
    pub(crate) fn wait() -> Option<&'static LoginEnv> {
        let pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
        drop(DONE.wait_timeout_while(pending, SHELL_MAX, |p| *p));
        if let Some(said) = SAID.get() {
            LOGGED.call_once(|| log::info!("login shell: {said}"));
        }
        ANSWER.get()
    }
}

#[cfg(unix)]
pub(crate) use unix::{known, start, wait};

/// This process's environment, and what the login shell adds to it: what a session starts from.
pub(crate) fn all_vars() -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut vars: Vec<_> = std::env::vars_os().collect();
    #[cfg(unix)]
    if let Some(login) = known() {
        vars.extend(login.vars.iter().map(|(k, v)| (k.into(), v.into())));
    }
    vars
}

/// A command as the user's shell would run it: `claude` from npm looks for `node` in `PATH`, and asks
/// the provider the profile names. Nothing changes when the app was opened from a terminal.
#[cfg(unix)]
pub(crate) fn give(cmd: &mut std::process::Command) {
    let Some(login) = known() else { return };
    cmd.envs(login.vars.iter().map(|(k, v)| (k, v)));
    let own = std::env::var("PATH").unwrap_or_default();
    cmd.env(
        "PATH",
        crate::path::enrich_path(&own, crate::path::user_home().as_deref(), false),
    );
}
#[cfg(not(unix))]
pub(crate) fn give(_cmd: &mut std::process::Command) {}

/// Windows gives every process the user's own environment.
#[cfg(not(unix))]
pub(crate) fn start() {}

#[cfg(all(test, unix))]
mod tests {
    use super::unix::{ask, opened_from_desktop, parse, shell_args};
    use super::{LoginEnv, MARK};
    use std::path::Path;

    #[test]
    fn takes_what_the_app_lacks_and_none_of_the_shells_own_state() {
        let text = format!(
            "Last login: today\nFAKE=1\n{MARK}PATH=/n/v22/bin:/usr/bin\0ANTHROPIC_BASE_URL=https://x/?a=b\0HOME=/other\0SHLVL=1\0TERM_PROGRAM=x\0MIZAR_ENV_EXE=/m\0KEY=two\nlines\0"
        );
        let env = parse(&text, &|k| k == "HOME").unwrap();
        assert_eq!(env.path.as_deref(), Some("/n/v22/bin:/usr/bin"));
        assert_eq!(
            env.vars,
            [
                ("ANTHROPIC_BASE_URL".to_string(), "https://x/?a=b".to_string()),
                ("KEY".to_string(), "two\nlines".to_string())
            ]
        );
        assert_eq!(parse("a shell that printed only its greeting", &|_| false), None);
    }

    #[test]
    fn only_a_start_from_the_desktop_asks_and_only_a_known_shell() {
        assert!(opened_from_desktop(&|_| false));
        assert!(!opened_from_desktop(&|k| k == "TERM"));
        assert!(!opened_from_desktop(&|k| k == "SHLVL"));
        assert!(shell_args(Path::new("/opt/homebrew/bin/fish")).is_some());
        assert_eq!(shell_args(Path::new("/bin/tcsh")), None);
    }

    // the whole way through a real shell whose profile sets a variable and prints a greeting
    #[test]
    fn a_real_shell_reads_its_profile() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("mizar-login-env-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join(".profile"),
            "echo hello\nexport FROM_PROFILE=yes\nPATH=/only/here:$PATH\n",
        )
        .unwrap();
        let exe = dir.join("a program");
        std::fs::write(
            &exe,
            "#!/bin/sh\nprintf '\\0MIZAR-ENV\\0PATH=%s\\0FROM_PROFILE=%s\\0' \"$PATH\" \"$FROM_PROFILE\"\n",
        )
        .unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        // `sh` finds its profile by HOME: a wrapper named like a shell sets it for this test alone
        let shell = dir.join("sh");
        std::fs::write(
            &shell,
            format!("#!/bin/sh\nHOME='{}' exec /bin/sh -l -c \"$4\"\n", dir.display()),
        )
        .unwrap();
        std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o755)).unwrap();
        let env = ask(&shell, &exe, &dir, &|_| false).unwrap();
        assert!(
            env.path.as_deref().unwrap_or_default().starts_with("/only/here:"),
            "{env:?}"
        );
        assert_eq!(env.vars, [("FROM_PROFILE".to_string(), "yes".to_string())]);
        assert_ne!(env, LoginEnv::default());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
