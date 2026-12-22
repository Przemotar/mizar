//! B696 (security review 27.11): files Mizar leaves behind (pasted screenshots in the temp folder,
//! the mod's per-session logs) are dropped once they are a week old.

/// B696: how long a pasted image or a mod log is kept (Claude Code reads a pasted image when the
/// message is sent; a week covers a resend).
pub(crate) const KEEP_PASTED_FOR: std::time::Duration = std::time::Duration::from_secs(7 * 24 * 3600);

/// B903: at the app's start: each kind went only when the next of its kind was saved, so the last pasted
/// pictures and saved screens stayed for good. `in_use`: the files a parked, queued or unsent message still
/// names; they count as new again.
#[tauri::command]
pub(crate) async fn prune_left_files(in_use: Vec<String>) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if let Some(state) = crate::app_identity::state_dir() {
            prune_left(&state, &std::env::temp_dir(), &in_use);
        }
    })
    .await;
}

fn prune_left(state: &std::path::Path, temp: &std::path::Path, in_use: &[String]) {
    let sent_from = [state.join("drops"), temp.join("claude-launcher-images")];
    for file in in_use.iter().map(std::path::Path::new) {
        if sent_from.iter().any(|d| file.parent() == Some(d)) {
            if let Ok(f) = std::fs::File::options().append(true).open(file) {
                let _ = f.set_modified(std::time::SystemTime::now());
            }
        }
    }
    for dir in sent_from.iter().chain(&[state.join("captures")]) {
        prune_older_than(dir, KEEP_PASTED_FOR);
    }
}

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

#[cfg(test)]
mod tests {
    #[test]
    fn b903_what_is_a_week_old_goes_at_the_start() {
        let root = std::env::temp_dir().join(format!("lc-b903-{}", uuid::Uuid::new_v4()));
        let (state, temp) = (root.join("state"), root.join("temp"));
        let old = std::time::SystemTime::now() - super::KEEP_PASTED_FOR - std::time::Duration::from_secs(60);
        let mut files = Vec::new();
        for dir in [
            state.join("captures"),
            state.join("drops"),
            temp.join("claude-launcher-images"),
        ] {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("new"), "x").unwrap();
            std::fs::write(dir.join("old"), "x").unwrap();
            let f = std::fs::File::options()
                .write(true)
                .open(dir.join("old"))
                .unwrap();
            f.set_modified(old).unwrap();
            files.push(dir);
        }
        let parked = temp.join("claude-launcher-images").join("parked");
        std::fs::write(&parked, "x").unwrap();
        let f = std::fs::File::options().write(true).open(&parked).unwrap();
        f.set_modified(old).unwrap();
        drop(f);
        super::prune_left(&state, &temp, &[parked.to_string_lossy().into_owned()]);
        assert!(parked.exists(), "a parked message still names it");
        for dir in files {
            assert!(dir.join("new").exists() && !dir.join("old").exists(), "{dir:?}");
        }
        std::fs::remove_dir_all(&root).unwrap();
    }
}
