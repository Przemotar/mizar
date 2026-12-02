//! B654 (2): the env file a hosted session reads its environment from: written private, swept when stale.
use super::*;

/// `'…'` for a POSIX shell: inside single quotes every byte is literal (newline, `$`, backtick,
/// `\`), and a `'` itself is closed, escaped and reopened.
pub(super) fn sh_single_quote(value: &str) -> String {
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
pub(super) fn check_env_dir_owner(dir: &Path, meta: &std::fs::Metadata) -> Result<(), String> {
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
pub(super) fn sweep_stale_env_files_in(dir: &Path) {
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
pub(super) const ENV_DIR: &str = "tmux-env";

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
