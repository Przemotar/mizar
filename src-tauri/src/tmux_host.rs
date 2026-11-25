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

/// `'…'` for a POSIX shell: inside single quotes every byte is literal (newline, `$`, backtick,
/// `\`), and a `'` itself is closed, escaped and reopened.
fn sh_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// A name `export` takes: `[A-Za-z_][A-Za-z0-9_]*`.
fn is_sh_name(key: &str) -> bool {
    let mut chars = key.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// B334: the env file's text, one `export K='V'` per variable, `TERM` forced last (tmux would set
/// it, `env -i` wipes it). Returns the text and the keys it LEFT OUT (names only, for the log): a
/// key a shell cannot export, a bash-readonly one, `TMUX*` (it would tell the child it is inside
/// the tmux it is in fact hosted by). A NUL in a key or value cannot be in an environment at all.
pub(crate) fn env_file_text(env: &[(String, String)]) -> Result<(String, Vec<String>), String> {
    let mut text = String::from("# Written by Mizar (B334); removed by the pane once read.\n");
    let mut skipped = Vec::new();
    for (key, value) in env {
        if key.contains('\0') || value.contains('\0') {
            return Err(format!("environment variable {key:?} carries a NUL byte"));
        }
        if !is_sh_name(key) || key.starts_with("TMUX") || SH_READONLY.contains(&key.as_str()) {
            skipped.push(key.clone());
            continue;
        }
        text.push_str(&format!("export {key}={}\n", sh_single_quote(value)));
    }
    text.push_str(&format!("export TERM={}\n", sh_single_quote(PANE_TERM)));
    Ok((text, skipped))
}

/// B334: one pane's env file. Dropping it removes the file (a spawn that failed, or a pane that
/// never read it); a pane that started has removed it itself.
#[derive(Debug)]
pub(crate) struct EnvFile {
    path: PathBuf,
}

impl EnvFile {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    /// The pane read it (and removed it).
    pub(crate) fn consumed(&self) -> bool {
        std::fs::symlink_metadata(&self.path).is_err()
    }
}

impl Drop for EnvFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// B334: the env dir must belong to this user: a directory someone else owns (and so can read or
/// swap files in) is refused, and the spawn falls back to the direct host.
fn check_env_dir_owner(dir: &Path, meta: &std::fs::Metadata) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let me = unsafe { libc::getuid() };
        if meta.uid() != me {
            return Err(format!(
                "tmux env dir {} belongs to uid {}, not to this user (uid {me})",
                dir.display(),
                meta.uid()
            ));
        }
    }
    #[cfg(not(unix))]
    let _ = (dir, meta);
    Ok(())
}

/// B334: remove the env files in `dir` older than `STALE_ENV_FILE` (a spawn that never finished).
/// Only in a directory this user owns.
fn sweep_stale_env_files_in(dir: &Path) {
    match std::fs::symlink_metadata(dir) {
        Ok(meta) if meta.is_dir() && check_env_dir_owner(dir, &meta).is_ok() => {}
        _ => return,
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let stale = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > STALE_ENV_FILE);
            if stale && entry.file_name().to_string_lossy().ends_with(".env") {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

/// B334: at launcher start, the files a launcher killed mid-spawn left behind (cheap: one
/// `read_dir` of a directory that is normally empty or absent).
pub(crate) fn sweep_stale_env_files() {
    if let Some(dir) = default_config_path().and_then(|c| c.parent().map(|p| p.join(ENV_DIR))) {
        sweep_stale_env_files_in(&dir);
    }
}

/// B334: the env files' directory, beside the tmux config.
const ENV_DIR: &str = "tmux-env";

/// B334: the 0700 directory the env files live in. A symlink, a non-directory or a directory of
/// another user is refused; an existing directory is put back to 0700. Files left by a spawn that
/// never finished are removed.
fn ensure_env_dir(dir: &Path) -> Result<(), String> {
    match std::fs::symlink_metadata(dir) {
        Ok(meta) if meta.is_dir() => check_env_dir_owner(dir, &meta)?,
        Ok(_) => return Err(format!("tmux env dir {} is not a directory", dir.display())),
        Err(_) => {
            let mut builder = std::fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder
                .create(dir)
                .map_err(|e| format!("tmux env dir {}: {e}", dir.display()))?;
            let meta =
                std::fs::symlink_metadata(dir).map_err(|e| format!("tmux env dir {}: {e}", dir.display()))?;
            check_env_dir_owner(dir, &meta)?;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("tmux env dir {}: {e}", dir.display()))?;
    }
    sweep_stale_env_files_in(dir);
    Ok(())
}

/// B334: `env` reads an argument with `=` as an assignment, so such a program path would never
/// run (and its tail would become a variable). Refused: the spawn falls back to the direct host.
pub(crate) fn check_program(program: &Path) -> Result<(), String> {
    if program.to_string_lossy().contains('=') {
        return Err(format!(
            "the claude path {} contains '=', which /usr/bin/env would read as a variable",
            program.display()
        ));
    }
    Ok(())
}

/// B334: write `text` to a NEW file in `dir`, readable only by this user from its first byte
/// (`create_new` + mode 0600 in one step: no moment of a wider mode, and a file or symlink planted
/// at the name is refused).
pub(crate) fn write_env_file(dir: &Path, name: &str, text: &str) -> Result<EnvFile, String> {
    ensure_env_dir(dir)?;
    let path = dir.join(format!("{name}-{}.env", uuid::Uuid::new_v4().simple()));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(&path)
        .map_err(|e| format!("tmux env file {}: {e}", path.display()))?;
    // The guard exists before the first byte: a failed write removes what it left.
    let guard = EnvFile { path };
    std::io::Write::write_all(&mut file, text.as_bytes())
        .map_err(|e| format!("tmux env file {}: {e}", guard.path.display()))?;
    Ok(guard)
}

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
            bin: which::which("tmux").ok()?,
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
mod tests {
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
}

#[cfg(test)]
mod listed_sessions_tests {
    //! B385: macOS listed no background sessions (only the Windows host answered); tmux's listing
    //! now feeds "Running in background".
    use super::*;

    #[test]
    fn the_listing_asks_for_the_six_fields_on_the_launcher_socket() {
        let args = listed_sessions_args("claude-launcher", Path::new("/mock/tmux.conf"));
        assert!(args.windows(2).any(|w| w[0] == "-L" && w[1] == "claude-launcher"));
        assert_eq!(args[args.len() - 2], "-F");
        assert_eq!(
            args[args.len() - 1],
            "#{session_name}\t#{session_created}\t#{pane_pid}\t#{pid}\t#{pane_dead}\t#{pane_current_path}"
        );
    }

    #[test]
    fn launcher_sessions_are_read_and_anything_else_is_left_out() {
        let listing = [
            "lc-1b2c3d4e-0000-4000-8000-000000000001\t1761400000\t4242\t900\t0\t/mock/alpha",
            "lc-1b2c3d4e-0000-4000-8000-000000000002\t1761300000\t4343\t900\t1\t",
            "scratch\t1761400000\t1\t900\t0\t/mock",
            "lc-not-a-uuid\t1761400000\t1\t900\t0\t/mock",
            "lc-1b2c3d4e-0000-4000-8000-000000000003\tnot-a-time\t1\t900\t0\t/mock",
            "",
        ]
        .join("\n");
        let got = parse_listed_sessions(&listing);
        assert_eq!(got.len(), 2);
        assert_eq!(
            got[0],
            ListedSession {
                uuid: "1b2c3d4e-0000-4000-8000-000000000001".into(),
                created_s: 1_761_400_000,
                pane_pid: Some(4242),
                server_pid: Some(900),
                dead: false,
                cwd: Some("/mock/alpha".into()),
            }
        );
        assert!(got[1].dead);
        assert_eq!(got[1].cwd, None);
    }
}
