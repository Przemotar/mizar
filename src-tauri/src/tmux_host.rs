//! T1753: the detached **tmux host** for launcher sessions (`pty_host: tmux`). On the direct host
//! `claude` is a child of the launcher's PTY, so closing the launcher (or its rebuild) ends the
//! session and its subagents. Here `claude` runs in a detached tmux session and the launcher's PTY
//! runs `tmux attach-session`: closing the launcher kills only the CLIENT.
//!
//! * **The parsers win.** The hidden xterm assumes a fixed grid (`PARSER_COLS` × `PARSER_ROWS`,
//!   `PTY_TRANSPORT.md`): the window is created at it, `window-size manual` keeps a client from
//!   changing it, `status off` keeps a status bar out of the bytes, and `pty_resize` resizes the
//!   window to the same grid.
//! * **Launcher sessions are isolated.** A dedicated socket (`-L`) and a launcher-written config
//!   (`-f`, which REPLACES `~/.tmux.conf`): a user's own tmux and dotfile can never change them, nor
//!   be killed by us.
//!
//! Every argv is composed by a pure function (pinned by tests); the functions that run tmux are thin.

use std::path::{Path, PathBuf};
use std::process::Command;

/// Socket for launcher-owned sessions — never the user's default socket. B340: keyed by the app
/// identity (`app_identity`): `claude-launcher` for the shipped copy, `claude-launcher-audit` for
/// the audit twin, so the twin never lists or kills the main copy's sessions.
pub(crate) fn socket() -> String {
    crate::app_identity::tmux_socket()
}
/// The shipped identity's socket, which the argv tests pin.
#[cfg(test)]
pub(crate) const SOCKET: &str = "claude-launcher";
/// Session-name prefix. Also the cleanup filter: we only ever kill sessions we named.
pub(crate) const SESSION_PREFIX: &str = "lc-";
/// The grid the hidden-xterm parsers assume (`PTY_TRANSPORT.md § Interactive prompts`).
pub(crate) const PARSER_COLS: u16 = 200;
pub(crate) const PARSER_ROWS: u16 = 50;
/// The pane command runs under `env -i`, so the child's environment is EXACTLY the plan's (never the
/// tmux server's inherited one), and the CC-nesting scrub (T1415) holds on this path too.
const ENV_BIN: &str = "/usr/bin/env";
/// B334: the shell that turns the env file into the pane's environment.
const SH_BIN: &str = "/bin/sh";
/// B334: the pane command's script. The tmux server keeps the argv of the client that started it
/// for its whole life (MEASURED: 8 days, readable by any local process through `ps`), so the
/// environment's VALUES never ride on an argv: `$1` is a 0600 file of `export K='V'` lines, sourced
/// and removed at once; the rest is the claude argv. What the shell adds itself (`PWD`, `OLDPWD`,
/// `SHLVL`) is unset first and `SHLVL` dropped at the exec (bash re-creates it there), so claude's
/// environment is the file's and nothing else. `$1` is not a variable the file can overwrite.
/// `/bin/rm`, never the session's PATH (exported by then): a `rm` wrapper earlier on it (a trash
/// script) would keep the token file, and a PATH without `/bin` would leave it.
const PANE_SCRIPT: &str = "unset PWD OLDPWD SHLVL; . \"$1\"; /bin/rm -f \"$1\"; shift; \
                           exec /usr/bin/env -u SHLVL \"$@\"";
/// B334: variables bash (`/bin/sh` on macOS) keeps READONLY (an `export` of one ends a POSIX shell,
/// so the session would never start), and `SHLVL`, which bash rewrites at the exec anyway. Claude
/// Code's own shells set them for themselves.
const SH_READONLY: [&str; 7] = [
    "BASHOPTS",
    "BASH_VERSINFO",
    "EUID",
    "PPID",
    "SHELLOPTS",
    "SHLVL",
    "UID",
];
/// B334: an env file older than this was never read (a launcher killed mid-spawn): removed.
const STALE_ENV_FILE: std::time::Duration = std::time::Duration::from_secs(60);
/// The terminal type the launcher's PTY IS (xterm.js reads the bytes). `env -i` wipes tmux's pane
/// `TERM`, so it is forced last in the pane argv; the ATTACH CLIENT needs it too (with `TERM=dumb`
/// tmux refuses to attach: "terminal does not support clear"). s842: the direct host declares it as
/// well (without it a whole boot was drawn with zero colour, MEASURED).
pub(crate) const PANE_TERM: &str = "xterm-256color";

/// The launcher-owned tmux config. Every line is here because the parsers, not taste, require it.
pub(crate) const TMUX_CONF: &str = "\
# Written by Mizar (T1753). Do not edit — it is overwritten on every spawn.
set -g default-terminal \"xterm-256color\"
set -g window-size manual
setw -g aggressive-resize off
set -g status off
set -g escape-time 0
set -g mouse off
set -g history-limit 50000
set -g remain-on-exit off
set -g destroy-unattached off
set -g exit-empty off
";

/// `lc-<uuid>`, with what tmux treats specially (`.`, `:`, whitespace) folded to `-`.
pub(crate) fn session_name(session_uuid: &str) -> String {
    let safe: String = session_uuid
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    format!("{SESSION_PREFIX}{safe}")
}

fn base_args(socket: &str, config: &Path) -> Vec<String> {
    vec![
        // s842 point 1: `-u` states "this terminal IS UTF-8". MEASURED: the attach client fell back
        // to tmux's ACS alphabet (the box rule came as `qqqqqqq…`, the caret `❯` as `_`), the trust
        // drive found no caret and the session sat on the dialog. tmux infers UTF-8 from the locale,
        // which a Finder-launched `.app` does not have. On EVERY invocation: the flag also decides how
        // the server records the session's character set.
        "-u".into(),
        "-L".into(),
        socket.into(),
        "-f".into(),
        config.to_string_lossy().into_owned(),
    ]
}

/// `new-session -d` for a launcher session: detached, pinned geometry, the claude argv under
/// `env -i`, its environment read from `env_file` (B334: never a value on this argv).
// allow(too_many_arguments): this mirrors `tmux new-session`'s own argument set one-to-one;
// bundling it into a struct would hide which tmux flag each value becomes.
#[allow(clippy::too_many_arguments)]
pub(crate) fn new_session_args(
    socket: &str,
    config: &Path,
    name: &str,
    cols: u16,
    rows: u16,
    cwd: &str,
    program: &Path,
    program_args: &[String],
    env_file: &Path,
) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend([
        "new-session".into(),
        "-d".into(),
        "-s".into(),
        name.into(),
        "-x".into(),
        cols.to_string(),
        "-y".into(),
        rows.to_string(),
        "-c".into(),
        cwd.into(),
        "--".into(),
        ENV_BIN.into(),
        "-i".into(),
        SH_BIN.into(),
        "-c".into(),
        PANE_SCRIPT.into(),
        "sh".into(),
        env_file.to_string_lossy().into_owned(),
    ]);
    args.push(program.to_string_lossy().into_owned());
    args.extend(program_args.iter().cloned());
    args
}

mod env_file;
pub(crate) use env_file::*;
// The tests reach the two helpers the glob above leaves out (they are not the crate's API); without
// this `cargo test --lib` did not compile on the Mac, the platform this module builds on.
#[cfg(all(test, unix))]
use env_file::{check_env_dir_owner, sweep_stale_env_files_in};

pub(crate) fn attach_args(socket: &str, config: &Path, name: &str) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend(["attach-session".into(), "-t".into(), name.into()]);
    args
}

pub(crate) fn has_session_args(socket: &str, config: &Path, name: &str) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend(["has-session".into(), "-t".into(), name.into()]);
    args
}

pub(crate) fn kill_session_args(socket: &str, config: &Path, name: &str) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend(["kill-session".into(), "-t".into(), name.into()]);
    args
}

/// B378: the text to submit, into a named buffer of its own (the user's buffers stay untouched).
pub(crate) fn set_buffer_args(socket: &str, config: &Path, buffer: &str, text: &str) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend([
        "set-buffer".into(),
        "-b".into(),
        buffer.into(),
        "--".into(),
        text.into(),
    ]);
    args
}

/// B378: the pane of session `name` by EXACT session name (`=name:` - a bare name also matches a
/// session whose name merely starts with it).
pub(crate) fn exact_pane(name: &str) -> String {
    format!("={name}:")
}

/// B378: the pane's visible screen as text, with its attributes (`-e`: DIM tells a composer
/// placeholder from a draft), read before anything is typed.
pub(crate) fn capture_screen_args(socket: &str, config: &Path, name: &str) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend([
        "capture-pane".into(),
        "-p".into(),
        "-e".into(),
        "-t".into(),
        exact_pane(name),
    ]);
    args
}

/// B378: paste that buffer into the session's pane and delete it. `-p` wraps it in the paste
/// markers when the pane asked for bracketed paste, which is how a pane's submit reaches Claude
/// Code on a Unix PTY (T1897: one bracketed write).
pub(crate) fn paste_buffer_args(socket: &str, config: &Path, buffer: &str, name: &str) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend([
        "paste-buffer".into(),
        "-d".into(),
        "-p".into(),
        "-b".into(),
        buffer.into(),
        "-t".into(),
        exact_pane(name),
    ]);
    args
}

/// B378: the Enter that submits the paste, sent on its own after the gap.
pub(crate) fn send_enter_args(socket: &str, config: &Path, name: &str) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend(["send-keys".into(), "-t".into(), exact_pane(name), "Enter".into()]);
    args
}

/// s842 point 2: end the whole server on this socket - only one hosting NO session (`empty_server`).
pub(crate) fn kill_server_args(socket: &str, config: &Path) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.push("kill-server".into());
    args
}

/// s842 point 2: did `list-sessions` say "no server here" (`no server running on …`)? With no
/// sessions it says `no sessions`; both exit 1 and need opposite treatment.
pub(crate) fn stderr_means_no_server(stderr: &str) -> bool {
    stderr.contains("no server running") || stderr.contains("error connecting to")
}

/// `session_name pane_dead` per line — everything `dead_session_names` needs and nothing else.
pub(crate) fn list_sessions_args(socket: &str, config: &Path) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend([
        "list-sessions".into(),
        "-F".into(),
        "#{session_name} #{pane_dead}".into(),
    ]);
    args
}

/// B385: one launcher session as `list-sessions` describes it, for macOS's "Running in background"
/// (the Windows host answers HELLO; tmux answers a listing).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ListedSession {
    pub uuid: String,
    /// Epoch seconds the session was created.
    pub created_s: u64,
    /// The pane's process (claude).
    pub pane_pid: Option<u32>,
    /// The tmux server's pid.
    pub server_pid: Option<u32>,
    pub dead: bool,
    pub cwd: Option<String>,
}

/// B385: name, creation time, pane pid, server pid, dead flag and the pane's folder, tab-separated.
pub(crate) fn listed_sessions_args(socket: &str, config: &Path) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend([
        "list-sessions".into(),
        "-F".into(),
        "#{session_name}\t#{session_created}\t#{pane_pid}\t#{pid}\t#{pane_dead}\t#{pane_current_path}".into(),
    ]);
    args
}

/// B385: the launcher's sessions in a `listed_sessions_args` listing; other names (a session a user
/// made on this socket by hand) and malformed rows are left out. Pure.
pub(crate) fn parse_listed_sessions(listing: &str) -> Vec<ListedSession> {
    listing
        .lines()
        .filter_map(|line| {
            let mut f = line.split('\t');
            let name = f.next()?.trim();
            let uuid = name.strip_prefix(SESSION_PREFIX)?;
            if !crate::host_protocol::is_session_uuid(uuid) {
                return None;
            }
            let created_s = f.next()?.trim().parse().ok()?;
            let pane_pid = f.next().and_then(|v| v.trim().parse().ok());
            let server_pid = f.next().and_then(|v| v.trim().parse().ok());
            let dead = f.next().map(|v| v.trim() == "1").unwrap_or(false);
            let cwd = f.next().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
            Some(ListedSession {
                uuid: uuid.to_string(),
                created_s,
                pane_pid,
                server_pid,
                dead,
                cwd,
            })
        })
        .collect()
}

pub(crate) fn resize_window_args(
    socket: &str,
    config: &Path,
    name: &str,
    cols: u16,
    rows: u16,
) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend([
        "resize-window".into(),
        "-t".into(),
        name.into(),
        "-x".into(),
        cols.to_string(),
        "-y".into(),
        rows.to_string(),
    ]);
    args
}

#[cfg(test)]
pub(crate) fn display_args(socket: &str, config: &Path, name: &str, format: &str) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend([
        "display-message".into(),
        "-p".into(),
        "-t".into(),
        name.into(),
        format.into(),
    ]);
    args
}

#[cfg(test)]
pub(crate) fn capture_pane_args(socket: &str, config: &Path, name: &str) -> Vec<String> {
    let mut args = base_args(socket, config);
    args.extend(["capture-pane".into(), "-p".into(), "-t".into(), name.into()]);
    args
}

/// Launcher sessions whose command EXITED but whose pane remains (an old `remain-on-exit`, a kill
/// mid-write). Only `lc-` names: the cleanup cannot touch a session the launcher did not create.
pub(crate) fn dead_session_names(listing: &str) -> Vec<String> {
    listing
        .lines()
        .filter_map(|line| {
            let (name, dead) = line.trim_end().rsplit_once(' ')?;
            (dead == "1" && name.starts_with(SESSION_PREFIX)).then(|| name.to_string())
        })
        .collect()
}

/// A resolved tmux host: which binary, which socket, which config file.
#[derive(Debug, Clone)]
pub(crate) struct TmuxHost {
    pub bin: PathBuf,
    pub socket: String,
    pub config: PathBuf,
}

/// `~/.claude-launcher/tmux.conf` — the identity's state directory (`app_identity`; B340).
fn default_config_path() -> Option<PathBuf> {
    Some(crate::app_identity::state_dir()?.join("tmux.conf"))
}

impl TmuxHost {
    /// `None` = no tmux on PATH, or no home directory to keep a config in. Both are "degrade to
    /// the direct host", never an error that fails a spawn.
    pub(crate) fn detect() -> Option<Self> {
        Some(Self {
            // B704: a PATH scan costs ~200 ms on Windows; one a minute, not one a spawn
            bin: crate::path::which_cached("tmux")?,
            socket: socket(),
            config: default_config_path()?,
        })
    }

    /// Rewrite the config from `TMUX_CONF` — the launcher owns this file, so the geometry cannot
    /// drift because an older version of it is still on disk.
    pub(crate) fn ensure_config(&self) -> Result<(), String> {
        if let Some(dir) = self.config.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("tmux config dir: {e}"))?;
        }
        std::fs::write(&self.config, TMUX_CONF).map_err(|e| format!("tmux config write: {e}"))
    }

    fn run(&self, args: &[String]) -> Result<std::process::Output, String> {
        let mut cmd = Command::new(&self.bin);
        cmd.args(args);
        // s842 point 2: the tmux SERVER inherits the cwd of the client that starts it, and a server
        // on a deleted cwd (a removed worktree) kills every later pane (MEASURED: `getcwd: cannot
        // access parent directories` despite an explicit `-c`). Every invocation runs from home.
        if let Some(home) = dirs::home_dir() {
            cmd.current_dir(home);
        }
        cmd.output().map_err(|e| format!("tmux {}: {e}", args.join(" ")))
    }

    fn run_ok(&self, args: &[String]) -> Result<String, String> {
        let out = self.run(args)?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
        } else {
            Err(format!(
                "tmux {} failed: {}",
                args.join(" "),
                String::from_utf8_lossy(&out.stderr).trim()
            ))
        }
    }

    /// s842 point 2: `Some(true)` = a server with zero sessions (only inherited state, it can only
    /// poison the next pane); `Some(false)` = a server with sessions, never touched; `None` = no
    /// server (the healthy cold state).
    pub(crate) fn empty_server(&self) -> Option<bool> {
        let out = self.run(&list_sessions_args(&self.socket, &self.config)).ok()?;
        if out.status.success() {
            let listing = String::from_utf8_lossy(&out.stdout);
            return Some(listing.trim().is_empty());
        }
        let stderr = String::from_utf8_lossy(&out.stderr);
        if stderr_means_no_server(&stderr) {
            None
        } else {
            Some(true) // "no sessions" — a server holding nothing
        }
    }

    /// Replace an EMPTY server: nothing is killed while it hosts a session; the next command starts
    /// a fresh server with a real cwd. Returns whether one was replaced.
    pub(crate) fn recycle_empty_server(&self) -> bool {
        if self.empty_server() != Some(true) {
            return false;
        }
        match self.run_ok(&kill_server_args(&self.socket, &self.config)) {
            Ok(_) => {
                log::info!(
                    "tmux_host: replaced an EMPTY tmux server on socket {} — an idle server keeps \
                     the working directory it was started in, and a deleted one kills every pane \
                     it opens afterwards",
                    self.socket
                );
                true
            }
            Err(e) => {
                log::warn!("tmux_host: could not replace the empty server: {e}");
                false
            }
        }
    }

    /// Is this session's pane already dead? (`list-sessions`, without attaching.) A pane dead in its
    /// first second is what a poisoned server produces.
    pub(crate) fn session_is_dead(&self, name: &str) -> bool {
        let Ok(out) = self.run(&list_sessions_args(&self.socket, &self.config)) else {
            return false;
        };
        if !out.status.success() {
            return false;
        }
        dead_session_names(&String::from_utf8_lossy(&out.stdout))
            .iter()
            .any(|n| n == name)
    }

    pub(crate) fn has_session(&self, name: &str) -> bool {
        self.run(&has_session_args(&self.socket, &self.config, name))
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    // allow(too_many_arguments): same reason as `new_session_args` above — this mirrors
    // `tmux new-session`'s own argument set one-to-one, and a struct would hide which tmux flag
    // each value becomes.
    #[allow(clippy::too_many_arguments)]
    /// B334: the env file goes to `<config dir>/tmux-env/`. The returned guard removes it when
    /// dropped: the caller keeps it until the pane has read it (`EnvFile::consumed`).
    pub(crate) fn create_session(
        &self,
        name: &str,
        cols: u16,
        rows: u16,
        cwd: &str,
        program: &Path,
        program_args: &[String],
        env: &[(String, String)],
    ) -> Result<EnvFile, String> {
        check_program(program)?;
        let (text, skipped) = env_file_text(env)?;
        if !skipped.is_empty() {
            log::info!("tmux_host: {name}: not exported to the pane: {skipped:?}");
        }
        let env_file = write_env_file(&self.env_dir(), name, &text)?;
        self.run_ok(&new_session_args(
            &self.socket,
            &self.config,
            name,
            cols,
            rows,
            cwd,
            program,
            program_args,
            env_file.path(),
        ))?;
        Ok(env_file)
    }

    /// `new-session` exits 0 once the pane exists, even if its command dies instantly. With
    /// `remain-on-exit off` the session goes with its command, so "still there a moment later" is
    /// the test, and the pane must have READ its env file (B334). On a timeout the session is
    /// KILLED: the caller falls back to the direct host, and a pane left alive could still start
    /// a second claude on the same session uuid.
    pub(crate) fn await_pane_start(
        &self,
        name: &str,
        env_file: &EnvFile,
        tries: u32,
        interval: std::time::Duration,
    ) -> Result<(), String> {
        let mut alive = false;
        for _ in 0..tries {
            std::thread::sleep(interval);
            alive = self.has_session(name) && !self.session_is_dead(name);
            if alive && env_file.consumed() {
                return Ok(());
            }
        }
        let _ = self.kill_session(name);
        let waited = interval * tries;
        Err(if alive {
            format!(
                "tmux session {name} did not read its env file within {waited:?}; the session was \
                 killed so the direct host cannot start a second claude beside it"
            )
        } else {
            format!(
                "tmux session {name} was created and was gone again within {waited:?} — the \
                 pane's command did not survive its own start-up (a server holding a deleted \
                 working directory does exactly this)"
            )
        })
    }

    fn env_dir(&self) -> PathBuf {
        self.config
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(ENV_DIR)
    }

    pub(crate) fn attach_argv(&self, name: &str) -> Vec<String> {
        attach_args(&self.socket, &self.config, name)
    }

    pub(crate) fn kill_session(&self, name: &str) -> Result<(), String> {
        self.run_ok(&kill_session_args(&self.socket, &self.config, name))
            .map(|_| ())
    }

    pub(crate) fn resize_window(&self, name: &str, cols: u16, rows: u16) -> Result<(), String> {
        self.run_ok(&resize_window_args(&self.socket, &self.config, name, cols, rows))
            .map(|_| ())
    }

    /// Read-only; the launcher never needs it, the tmux-gated tests read the real geometry and the
    /// real screen through it.
    #[cfg(test)]
    pub(crate) fn display(&self, name: &str, format: &str) -> Result<String, String> {
        self.run_ok(&display_args(&self.socket, &self.config, name, format))
    }

    #[cfg(test)]
    pub(crate) fn capture_pane(&self, name: &str) -> Result<String, String> {
        self.run_ok(&capture_pane_args(&self.socket, &self.config, name))
    }

    /// B385: every launcher session on this identity's socket; none when no server runs.
    #[cfg_attr(windows, allow(dead_code))] // macOS only (B385); Windows lists its hosts
    pub(crate) fn listed_sessions(&self) -> Vec<ListedSession> {
        match self.run(&listed_sessions_args(&self.socket, &self.config)) {
            Ok(out) if out.status.success() => parse_listed_sessions(&String::from_utf8_lossy(&out.stdout)),
            _ => Vec::new(),
        }
    }

    /// Kill every launcher session whose command already exited. Returns what it killed, for the
    /// log. A tmux server that is not running is not an error — there is simply nothing to clean.
    pub(crate) fn cleanup_dead_sessions(&self) -> Vec<String> {
        let listing = match self.run(&list_sessions_args(&self.socket, &self.config)) {
            Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).into_owned(),
            _ => return Vec::new(),
        };
        dead_session_names(&listing)
            .into_iter()
            .filter(|name| self.kill_session(name).is_ok())
            .collect()
    }
}

/// Best-effort: kill the session if tmux hosts it (`close_session`: closing a TAB ends the session,
/// closing the WINDOW only detaches). A no-op on the direct host.
pub(crate) fn kill_session_if_hosted(session_uuid: &str) -> bool {
    let Some(host) = TmuxHost::detect() else {
        return false;
    };
    let name = session_name(session_uuid);
    if !host.has_session(&name) {
        return false;
    }
    match host.kill_session(&name) {
        Ok(()) => {
            log::info!("tmux_host: killed session {name}");
            true
        }
        Err(e) => {
            log::warn!("tmux_host: kill {name} failed: {e}");
            false
        }
    }
}

/// B378: the quiet check on tmux - two captures `QUIET_WINDOW` apart must be identical (a running
/// turn's spinner changes the screen many times a second; an idle composer never does).
pub(crate) fn screens_settled(first: &str, second: &str) -> Result<(), String> {
    if first == second {
        Ok(())
    } else {
        Err("the screen is still changing (two captures differ)".into())
    }
}

/// B378 (owner's pick 2026-10-26): submit `text` into a detached session the way a pane does - the
/// paste, then Enter after `enter_gap` - and never kill it. `look` judges the pane's screen
/// (`capture-pane -p -e`) first, and a second capture after `host_client::QUIET_WINDOW` must be
/// the same screen; nothing is typed otherwise. `false` = tmux does not host the session, its pane
/// is dead, `look` refused, the screen changed, or a tmux command failed.
pub(crate) fn submit_if_hosted(
    session_uuid: &str,
    text: &str,
    enter_gap: std::time::Duration,
    look: impl FnOnce(&str) -> Result<(), String>,
    still_free: impl Fn() -> bool,
) -> bool {
    let Some(host) = TmuxHost::detect() else {
        return false;
    };
    let name = session_name(session_uuid);
    if !host.has_session(&name) || host.session_is_dead(&name) {
        return false;
    }
    let buffer = format!("{name}-submit");
    let capture = || host.run_ok(&capture_screen_args(&host.socket, &host.config, &name));
    let typed = capture()
        .and_then(|first| look(&first).map(|_| first))
        .and_then(|first| {
            // Quiet: a second look after the window must see the very same screen.
            std::thread::sleep(crate::host_client::QUIET_WINDOW);
            screens_settled(&first, &capture()?)
        })
        // review 2026-10-27: a pane may have opened this session during the quiet wait
        .and_then(|_| {
            if still_free() {
                Ok(())
            } else {
                Err("a pane opened the session meanwhile".to_string())
            }
        })
        .and_then(|_| host.run_ok(&set_buffer_args(&host.socket, &host.config, &buffer, text)))
        .and_then(|_| host.run_ok(&paste_buffer_args(&host.socket, &host.config, &buffer, &name)))
        .and_then(|_| {
            std::thread::sleep(enter_gap);
            host.run_ok(&send_enter_args(&host.socket, &host.config, &name))
        });
    match typed {
        Ok(_) => {
            log::info!("tmux_host: submitted {text:?} into {name}");
            true
        }
        Err(e) => {
            log::info!("tmux_host: nothing submitted into {name}: {e}");
            false
        }
    }
}

/// Keep the tmux window at the launcher's PTY size (`pty_resize`), so the parsers read real frames.
pub(crate) fn resize_if_hosted(session_uuid: &str, cols: u16, rows: u16) {
    let Some(host) = TmuxHost::detect() else {
        return;
    };
    let name = session_name(session_uuid);
    if !host.has_session(&name) {
        return;
    }
    match host.resize_window(&name, cols, rows) {
        Ok(()) => log::info!("tmux_host: resized {name} to {cols}x{rows}"),
        Err(e) => log::warn!("tmux_host: resize {name} failed: {e}"),
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod listed_sessions_tests;
