//! B696 (security review 27.11): files Mizar leaves behind (pasted screenshots in the temp folder,
//! the mod's per-session logs) are dropped once they are a week old.

/// B696: how long a pasted image or a mod log is kept (Claude Code reads a pasted image when the
/// message is sent; a week covers a resend).
pub(crate) const KEEP_PASTED_FOR: std::time::Duration = std::time::Duration::from_secs(7 * 24 * 3600);

/// B696: delete the plain files in `dir` (not its folders) last changed more than `max_age` ago;
/// returns how many went. Best effort: a file that cannot be read or removed stays.
pub(crate) fn prune_older_than(dir: &std::path::Path, max_age: std::time::Duration) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let now = std::time::SystemTime::now();
    entries
        .flatten()
        .filter(|e| {
            e.metadata().is_ok_and(|m| {
                m.is_file()
                    && m.modified()
                        .is_ok_and(|t| now.duration_since(t).unwrap_or_default() >= max_age)
            })
        })
        .filter(|e| std::fs::remove_file(e.path()).is_ok())
        .count()
}
