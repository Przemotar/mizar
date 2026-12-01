//! Perf A (27.11, his running exe): every Recent sweep re-read about a thousand transcripts (head,
//! tail and up to 800 lines for the title) across ~29 folders, a sweep each time a pane opened or
//! closed or the sidebar remounted. What a scan reads from a transcript only changes when the file
//! does: each answer is kept beside the file's length and modified time, and a sweep of unchanged
//! files is a `stat` per file.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::SystemTime;

/// A file's identity for the cache: its length and modified time.
type Stamp = (u64, SystemTime);

/// Past this many entries a table starts over (a machine with more transcripts than this pays a
/// cold sweep once in a while, never unbounded memory).
const MAX_ENTRIES: usize = 20_000;

pub(crate) struct Memo<T> {
    table: OnceLock<parking_lot::Mutex<HashMap<PathBuf, (Stamp, T)>>>,
}

impl<T: Clone> Memo<T> {
    pub(crate) const fn new() -> Self {
        Self {
            table: OnceLock::new(),
        }
    }

    /// `read(path)`'s answer, from the table while the file's stamp is unchanged. A file that
    /// cannot be stat'ed is read every time (nothing to key on).
    pub(crate) fn get(&self, path: &Path, read: impl FnOnce(&Path) -> T) -> T {
        let Some(stamp) = stamp(path) else {
            return read(path);
        };
        let table = self.table.get_or_init(|| parking_lot::Mutex::new(HashMap::new()));
        if let Some((s, v)) = table.lock().get(path) {
            if *s == stamp {
                return v.clone();
            }
        }
        let v = read(path);
        let mut t = table.lock();
        if t.len() >= MAX_ENTRIES {
            t.clear();
        }
        t.insert(path.to_path_buf(), (stamp, v.clone()));
        v
    }
}

fn stamp(path: &Path) -> Option<Stamp> {
    let m = std::fs::metadata(path).ok()?;
    Some((m.len(), m.modified().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn an_unchanged_file_is_read_once_and_a_grown_one_again() {
        let dir = std::env::temp_dir().join(format!("lc-scan-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("a.jsonl");
        std::fs::write(&f, "one\n").unwrap();
        let memo: Memo<usize> = Memo::new();
        let reads = Cell::new(0);
        let read = |p: &Path| {
            reads.set(reads.get() + 1);
            std::fs::read_to_string(p).unwrap().lines().count()
        };
        assert_eq!(memo.get(&f, read), 1);
        assert_eq!(memo.get(&f, read), 1);
        assert_eq!(reads.get(), 1, "an unchanged file is not read again");
        std::fs::write(&f, "one\ntwo\n").unwrap();
        assert_eq!(memo.get(&f, read), 2, "a grown file is read again");
        assert_eq!(reads.get(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
