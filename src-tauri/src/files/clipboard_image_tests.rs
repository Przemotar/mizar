// s827 (C8): a module's tests live with the module, not in lib.rs.
use super::{image_extension, write_clipboard_image};

#[test]
fn the_extension_comes_from_the_mime_allowlist_never_from_free_text() {
    assert_eq!(image_extension("image/png"), "png");
    assert_eq!(image_extension("image/jpeg"), "jpg");
    assert_eq!(image_extension("IMAGE/GIF"), "gif");
    assert_eq!(image_extension("image/webp"), "webp");
    // Anything unknown — including an attempt to steer the file name — lands on png.
    assert_eq!(image_extension("image/../../evil.exe"), "png");
    assert_eq!(image_extension(""), "png");
}

#[test]
fn a_pasted_image_lands_on_disk_and_the_path_comes_back() {
    // A 1x1 PNG (the smallest real file this can be asked to keep).
    let png: Vec<u8> = vec![
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    ];
    let path = write_clipboard_image(png.clone(), "image/png".into()).expect("saved");
    assert!(path.ends_with(".png"), "extension in the returned path: {path}");
    let back = std::fs::read(&path).expect("read back");
    assert_eq!(
        back, png,
        "bytes must round-trip — a truncated image is worse than none"
    );
    let _ = std::fs::remove_file(&path);
}

#[test]
fn an_empty_clipboard_image_is_an_error_not_a_zero_byte_file() {
    assert!(write_clipboard_image(Vec::new(), "image/png".into()).is_err());
}

// B696 (security review 27.11): pasted screenshots and the mod's session logs no longer pile up for
// good - plain files older than the keep time go, folders and fresh files stay.
#[test]
fn b696_old_files_are_pruned_and_fresh_ones_kept() {
    let dir = std::env::temp_dir().join(format!("lc-b696-prune-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    std::fs::write(dir.join("clipboard-1.png"), b"x").unwrap();
    std::fs::write(dir.join("clipboard-2.png"), b"y").unwrap();
    assert_eq!(
        crate::file_prune::prune_older_than(&dir, std::time::Duration::from_secs(3600)),
        0,
        "fresh files stay"
    );
    assert_eq!(
        crate::file_prune::prune_older_than(&dir, std::time::Duration::ZERO),
        2,
        "files past the keep time go"
    );
    assert!(dir.join("sub").is_dir(), "folders are never pruned");
    assert_eq!(
        crate::file_prune::prune_older_than(&dir.join("missing"), std::time::Duration::ZERO),
        0
    );
    let _ = std::fs::remove_dir_all(&dir);
}
