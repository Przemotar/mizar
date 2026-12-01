//! T1856 row 3 (s850 pre-release gap list): the one way the launcher writes a file the USER owns
//! (`~/.claude/settings.json`, `agents-config.yaml`, `projects-root.txt`, a file saved from the
//! editor). A plain `fs::write` truncates first and then writes; a crash, a full disk or a killed
//! process in between leaves the operator's live Claude Code config empty or half-written.
//!
//! Here the bytes go to a temp file in the SAME directory (so the rename cannot cross a volume),
//! are flushed to disk (`sync_all`), and only then replace the target by rename. Any failure before
//! the rename leaves the old file exactly as it was and removes the temp file.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static SEQ: AtomicU64 = AtomicU64::new(0);

/// Write `bytes` to `path` atomically: the reader sees the old content or the new one, never a
/// mix, and a failed write changes nothing.
pub(crate) fn write_atomic(path: &Path, bytes: impl AsRef<[u8]>) -> io::Result<()> {
    write_atomic_via(path, |f| f.write_all(bytes.as_ref()))
}

/// Same contract, with the filling step supplied by the caller (tests use it to fail mid-write).
pub(crate) fn write_atomic_via(
    path: &Path,
    fill: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    let target = resolve_link(path);
    let dir = match target.parent() {
        Some(d) if !d.as_os_str().is_empty() => d.to_path_buf(),
        _ => PathBuf::from("."),
    };
    let name = target
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no file name"))?
        .to_string_lossy()
        .into_owned();
    let tmp = dir.join(format!(
        ".{name}.{}-{}.tmp",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    // B696 (security review 27.11): the replacement keeps the old file's permissions - a 0600 file
    // (a credential, ~/.claude.json) must not come back world-readable under the umask's 0644.
    let old_perms = fs::metadata(&target).ok().map(|m| m.permissions());
    let result = (|| {
        let mut f = File::create(&tmp)?;
        if let Some(p) = &old_perms {
            f.set_permissions(p.clone())?;
        }
        fill(&mut f)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, &target)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// A symlinked config (dotfiles repos do this with `settings.json`) is written THROUGH the link:
/// renaming over the link itself would silently replace it with a plain file.
fn resolve_link(path: &Path) -> PathBuf {
    match fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()),
        _ => path.to_path_buf(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// B696: a 0600 file stays 0600 after an atomic write (Unix; Windows has no mode bits to keep).
    #[cfg(unix)]
    #[test]
    fn b696_the_old_files_mode_is_kept() {
        use std::os::unix::fs::PermissionsExt;
        let d = scratch("b696-mode");
        let f = d.join("secret.json");
        fs::write(&f, "{}").unwrap();
        fs::set_permissions(&f, fs::Permissions::from_mode(0o600)).unwrap();
        write_atomic(&f, "{\"a\":1}").unwrap();
        assert_eq!(fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
    }

    /// B696: the permissions carried over never stop the write (Windows: the read-only flag aside).
    #[test]
    fn b696_a_rewrite_keeps_working_with_permissions_carried() {
        let d = scratch("b696-rw");
        let f = d.join("plain.txt");
        fs::write(&f, "old").unwrap();
        write_atomic(&f, "new").unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "new");
    }

    fn scratch(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("lc-atomic-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn leftovers(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".tmp"))
            .collect()
    }

    #[test]
    fn replaces_the_content_and_leaves_no_temp_file() {
        let d = scratch("ok");
        let p = d.join("settings.json");
        fs::write(&p, "{\"old\":1}").unwrap();
        write_atomic(&p, "{\"new\":2}").unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "{\"new\":2}");
        assert!(leftovers(&d).is_empty());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_write_that_fails_midway_leaves_the_old_file_intact() {
        let d = scratch("fail");
        let p = d.join("agents-config.yaml");
        fs::write(&p, "agents: [old]\n").unwrap();
        let err = write_atomic_via(&p, |f| {
            f.write_all(b"agents: [ha")?; // half the new content, then the disk is full
            Err(io::Error::other("disk full"))
        });
        assert!(err.is_err());
        assert_eq!(fs::read_to_string(&p).unwrap(), "agents: [old]\n");
        assert!(leftovers(&d).is_empty(), "the temp file is cleaned up");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn creates_a_file_that_did_not_exist() {
        let d = scratch("new");
        let p = d.join("projects-root.txt");
        write_atomic(&p, "C:/work").unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "C:/work");
        let _ = fs::remove_dir_all(&d);
    }
}
