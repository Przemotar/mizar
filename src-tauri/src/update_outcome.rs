//! B614: a failed update apply is reported. On Windows the installer runs after Mizar has exited, so
//! an installer that fails (a file in use, a cancelled UAC prompt, a full disk) used to leave the old
//! copy running with nothing said. `update_apply` notes the version it hands to the installer; the
//! next start's first update check compares it with the running version and, when they differ, the
//! Updates section says the update did not install (release_update.rs `failed_install`).

use std::path::{Path, PathBuf};

const FILE: &str = "update-attempt.txt";

fn marker(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

/// Before the installer runs: the version it should leave behind.
pub(crate) fn note_attempt(dir: &Path, version: &str) {
    let _ = std::fs::create_dir_all(dir);
    if let Err(e) = std::fs::write(marker(dir), version) {
        log::warn!("update attempt note not written: {e}");
    }
}

/// At the first check after a restart: the version that did not land, if one did not. The note is
/// read once and removed either way.
pub(crate) fn take_failed(dir: &Path, running: &str) -> Option<String> {
    let wanted = std::fs::read_to_string(marker(dir)).ok()?;
    let _ = std::fs::remove_file(marker(dir));
    let wanted = wanted.trim().to_string();
    (!wanted.is_empty() && wanted != running).then(|| {
        log::warn!("release update: {wanted} was handed to the installer but {running} is running");
        wanted
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mizar-b614-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn e18_an_installer_that_did_not_finish_is_reported_once() {
        let d = dir("failed");
        note_attempt(&d, "0.2.1");
        assert_eq!(take_failed(&d, "0.2.0").as_deref(), Some("0.2.1"));
        assert_eq!(take_failed(&d, "0.2.0"), None, "said once, then forgotten");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn e18_an_update_that_landed_or_none_tried_says_nothing() {
        let d = dir("landed");
        note_attempt(&d, "0.2.1");
        assert_eq!(take_failed(&d, "0.2.1"), None);
        assert_eq!(take_failed(&d, "0.2.1"), None);
        let _ = std::fs::remove_dir_all(&d);
    }
}
