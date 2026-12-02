use super::*;

/// The one watcher scaffold (I0022) on a real folder: the kept paths arrive, each once per
/// batch, and a path `keep` refuses never does.
#[test]
fn watch_folder_hands_over_each_kept_path_once_per_batch() {
    let dir = std::env::temp_dir().join(format!("i0022-watch-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    // FSEvents names the real path: on macOS the temp folder sits behind the /var -> /private/var link.
    let dir = std::fs::canonicalize(&dir).unwrap();
    let (tx, rx) = std::sync::mpsc::channel::<Vec<PathBuf>>();
    watch_folder(
        "i0022-test",
        &dir,
        notify::RecursiveMode::NonRecursive,
        std::time::Duration::from_millis(200),
        |p| p.extension().is_some_and(|x| x == "jsonl"),
        move |batch| {
            let _ = tx.send(batch);
        },
    )
    .unwrap();
    let (a, b, c) = (dir.join("a.jsonl"), dir.join("b.txt"), dir.join("c.jsonl"));
    std::fs::write(&a, "1\n").unwrap();
    std::fs::write(&a, "1\n2\n").unwrap();
    std::fs::write(&b, "x").unwrap();
    std::fs::write(&c, "1\n").unwrap();
    let mut seen: Vec<PathBuf> = Vec::new();
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !(seen.contains(&a) && seen.contains(&c)) {
        let left = until.saturating_duration_since(std::time::Instant::now());
        let Ok(batch) = rx.recv_timeout(left) else { break };
        let mut once = batch.clone();
        once.dedup();
        assert_eq!(once.len(), batch.len(), "a path twice in one batch: {batch:?}");
        assert!(!batch.contains(&b), "a refused path came through: {batch:?}");
        seen.extend(batch);
    }
    assert!(
        seen.contains(&a) && seen.contains(&c),
        "kept paths not handed over: {seen:?}"
    );
    let _ = std::fs::remove_dir_all(&dir);
}
