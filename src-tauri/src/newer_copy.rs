//! B933 (D0100): a newer copy of this app stands on the disk (a build put in place while this one
//! runs, `pnpm build:exe`), and nothing said so: a fault already mended was reported again from the
//! old copy. The start remembers the app's own file; asked later, a file written after that is a
//! newer copy waiting for a restart. While a build has the file moved aside there is none.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime};

static STARTED: OnceLock<Option<(PathBuf, SystemTime)>> = OnceLock::new();

/// A file this young may still be being written.
const SETTLED: Duration = Duration::from_secs(10);

fn written(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).ok()?.modified().ok()
}

/// Remember the file this process started from (first thing in the app's setup).
pub(crate) fn remember() {
    STARTED.get_or_init(|| {
        let path = std::env::current_exe().ok()?;
        let at = written(&path)?;
        Some((path, at))
    });
}

fn waits(started: SystemTime, now_on_disk: Option<SystemTime>, now: SystemTime) -> bool {
    now_on_disk.is_some_and(|w| w > started && now.duration_since(w).is_ok_and(|age| age >= SETTLED))
}

/// A newer copy of the app is in place; the next start runs it.
#[tauri::command]
pub(crate) async fn newer_copy_waits() -> bool {
    let Some(Some((path, at))) = STARTED.get() else {
        return false;
    };
    waits(*at, written(path), SystemTime::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b933_only_a_settled_file_written_after_the_start_waits() {
        let start = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        let later = |s| start + Duration::from_secs(s);
        assert!(waits(start, Some(later(60)), later(70)));
        assert!(!waits(start, Some(later(60)), later(65)), "still being written");
        assert!(!waits(start, Some(start), later(70)), "the same file");
        assert!(!waits(start, None, later(70)), "moved aside while a build runs");
        assert!(
            !waits(start, Some(start - Duration::from_secs(5)), later(70)),
            "an older one put back"
        );
    }
}
