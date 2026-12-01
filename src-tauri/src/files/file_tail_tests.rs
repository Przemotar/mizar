use super::{read_tail_at, TAIL_BYTE_CAP};

fn temp_file(name: &str, body: &[u8]) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("lc-tail-{}-{name}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join("task.output");
    std::fs::write(&f, body).unwrap();
    f
}

#[test]
fn a_short_file_comes_back_whole() {
    let f = temp_file("short", b"one\ntwo\n");
    let t = read_tail_at(&f, 1024).unwrap();
    assert_eq!(t.text, "one\ntwo\n");
    assert_eq!(t.size, 8);
    assert!(!t.truncated);
}

#[test]
fn a_long_file_returns_its_tail_from_a_line_boundary() {
    let f = temp_file("long", b"aaaa\nbbbb\ncccc\n");
    // a 7-byte window is "bb\ncccc\n" minus one byte of the head: the partial line is dropped
    let t = read_tail_at(&f, 7).unwrap();
    assert!(t.truncated);
    assert_eq!(t.text, "cccc\n");
    assert_eq!(t.size, 15);
}

#[test]
fn the_window_is_capped() {
    let body = vec![b'x'; (TAIL_BYTE_CAP + 10) as usize];
    let f = temp_file("cap", &body);
    let t = read_tail_at(&f, u64::MAX).unwrap();
    assert!(t.truncated);
    assert_eq!(
        t.text.len() as u64,
        TAIL_BYTE_CAP,
        "no newline in the window: kept whole"
    );
}

#[test]
fn a_missing_file_a_relative_path_and_a_directory_are_errors() {
    let missing = std::env::temp_dir().join("lc-tail-definitely-missing.output");
    assert!(read_tail_at(&missing, 10).is_err());
    assert!(read_tail_at(std::path::Path::new("relative.output"), 10).is_err());
    assert!(read_tail_at(&std::env::temp_dir(), 10).is_err());
}
