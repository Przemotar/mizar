use super::path_exists_at;

// s837 point 6: the predicate behind "Deleted".
#[test]
fn a_file_that_exists_and_one_that_does_not() {
    let dir = std::env::temp_dir().join(format!("lc-path-exists-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("recreated.txt");
    std::fs::write(&file, b"1").unwrap();

    assert!(path_exists_at(file.to_str().unwrap(), None));
    assert!(path_exists_at("recreated.txt", dir.to_str()));
    assert!(!path_exists_at("never-written.txt", dir.to_str()));

    std::fs::remove_file(&file).unwrap();
    assert!(!path_exists_at(file.to_str().unwrap(), None));
    let _ = std::fs::remove_dir_all(&dir);
}
