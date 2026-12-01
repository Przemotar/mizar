// T1746 items 15 + 9 (s832): a relative link in a WORKTREE session must resolve in the worktree.
use super::{
    base64_encode, image_mime_for_path, not_found_message, read_image_candidates,
    resolve_preview_candidates_labeled, IMAGE_UNSUPPORTED, PREVIEW_NOT_FOUND, ROOT_ABSOLUTE, ROOT_AGENT,
    ROOT_SESSION_CWD,
};
use std::path::{Path, PathBuf};

#[test]
fn the_session_cwd_is_tried_before_the_agent_root() {
    let cands = resolve_preview_candidates_labeled(
        "notes/leads.md",
        Some(Path::new("/tmp/worktree")),
        Some(Path::new("/tmp/registry")),
    );
    assert_eq!(cands[0].0, PathBuf::from("/tmp/worktree/notes/leads.md"));
    assert_eq!(cands[0].1, ROOT_SESSION_CWD);
    assert_eq!(cands[1].0, PathBuf::from("/tmp/registry/notes/leads.md"));
    assert_eq!(cands[1].1, ROOT_AGENT);
}

/// B365: Claude Code's screen abbreviates the home folder; the streaming reply's picture is read
/// from that spelling, either slash.
#[test]
fn b365_a_home_abbreviated_path_resolves_under_home() {
    let home = dirs::home_dir().expect("a home folder");
    for p in ["~/work/shots/a.png", "~\\work\\shots\\a.png"] {
        let cands = resolve_preview_candidates_labeled(p, Some(Path::new("/tmp/worktree")), None);
        assert_eq!(cands.len(), 1, "{p}");
        assert_eq!(cands[0].1, ROOT_ABSOLUTE);
        assert!(cands[0].0.starts_with(&home), "{p}");
        assert!(cands[0].0.ends_with("a.png"), "{p}");
    }
    // a bare `~name` folder is a relative name, not home
    let cands = resolve_preview_candidates_labeled("~notes/a.png", Some(Path::new("/tmp/worktree")), None);
    assert_eq!(cands[0].0, PathBuf::from("/tmp/worktree/~notes/a.png"));
    // review 2026-10-27: a network path behind the tilde is never a candidate (the B273 leak)
    for p in [
        "~\\\\host\\share\\a.png",
        "~///host/share/a.png",
        "~//host/share/a.png",
        "~\\\\?\\UNC\\host\\a.png",
    ] {
        assert!(
            resolve_preview_candidates_labeled(p, Some(Path::new("/tmp/worktree")), None).is_empty(),
            "{p}"
        );
    }
}

/// B273: a UNC / device path from a reply is never a candidate, so nothing stats it (an SMB
/// probe leaks the NTLM hash on render); a relative path under a session cwd still resolves.
#[test]
fn b273_network_paths_yield_no_candidates() {
    for bad in [
        "\\\\attacker\\s\\a.txt",
        "//attacker/s/a.txt",
        "\\\\?\\UNC\\h\\s\\a",
    ] {
        assert!(
            resolve_preview_candidates_labeled(bad, Some(Path::new("/opt/w")), None).is_empty(),
            "{bad:?}"
        );
        assert!(!super::path_exists_at(bad, Some("/opt/w")), "{bad:?}");
    }
    assert!(!resolve_preview_candidates_labeled("a.txt", Some(Path::new("/opt/w")), None).is_empty());
}

/// s847 T1785: on Windows a drive letter, not a leading slash, is absolute; asserting the
/// Windows shape keeps this case measuring something there.
#[cfg(windows)]
const AN_ABSOLUTE_PATH: &str = r"C:\Windows\System32\drivers\etc\hosts";
#[cfg(not(windows))]
const AN_ABSOLUTE_PATH: &str = "/etc/hosts";

#[test]
fn an_absolute_path_is_its_own_root_and_nothing_else_is_tried() {
    let cands = resolve_preview_candidates_labeled(
        AN_ABSOLUTE_PATH,
        Some(Path::new("/tmp/worktree")),
        Some(Path::new("/tmp/registry")),
    );
    assert_eq!(cands.len(), 1);
    assert_eq!(cands[0].1, ROOT_ABSOLUTE);
}

#[test]
fn without_a_session_cwd_the_old_order_is_unchanged() {
    let cands = resolve_preview_candidates_labeled("a.md", None, Some(Path::new("/tmp/registry")));
    assert_eq!(cands[0].0, PathBuf::from("/tmp/registry/a.md"));
    assert_eq!(cands[0].1, ROOT_AGENT);
}

#[test]
fn the_not_found_message_is_typed_and_names_every_root_it_tried() {
    let msg = not_found_message("x.md", &[(PathBuf::from("/tmp/worktree/x.md"), ROOT_SESSION_CWD)]);
    assert!(msg.starts_with(PREVIEW_NOT_FOUND), "{msg}");
    assert!(msg.contains("/tmp/worktree/x.md (session cwd)"), "{msg}");
}

#[test]
fn the_image_mime_comes_from_an_extension_allowlist_not_from_the_bytes() {
    assert_eq!(image_mime_for_path("/a/b.PNG"), Some("image/png"));
    assert_eq!(image_mime_for_path("/a/b.jpeg"), Some("image/jpeg"));
    assert_eq!(image_mime_for_path("/a/b.webp"), Some("image/webp"));
    assert_eq!(image_mime_for_path("/a/b.svg"), None);
    assert_eq!(image_mime_for_path("/a/b"), None);
}

#[test]
fn base64_matches_the_rfc_vectors_including_both_pad_lengths() {
    assert_eq!(base64_encode(b""), "");
    assert_eq!(base64_encode(b"f"), "Zg==");
    assert_eq!(base64_encode(b"fo"), "Zm8=");
    assert_eq!(base64_encode(b"foo"), "Zm9v");
    assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    // A real PNG header — the bytes the webview must get back byte-exact.
    assert_eq!(base64_encode(&[0x89, 0x50, 0x4E, 0x47]), "iVBORw==");
}

#[test]
fn a_real_png_on_disk_comes_back_as_base64_with_its_root_label() {
    let dir = std::env::temp_dir().join(format!("lc-img-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("shot.png");
    std::fs::write(&file, [0x89, 0x50, 0x4E, 0x47]).unwrap();
    let out = read_image_candidates("shot.png", &[(file.clone(), ROOT_SESSION_CWD)]).unwrap();
    assert_eq!(out.mime, "image/png");
    assert_eq!(out.data, "iVBORw==");
    assert_eq!(out.root, ROOT_SESSION_CWD);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn a_non_image_extension_is_refused_rather_than_guessed() {
    let dir = std::env::temp_dir().join(format!("lc-img-bad-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("notes.md");
    std::fs::write(&file, b"# hello").unwrap();
    let err = read_image_candidates("notes.md", &[(file.clone(), ROOT_SESSION_CWD)]).unwrap_err();
    assert!(err.starts_with(IMAGE_UNSUPPORTED), "{err}");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn a_missing_image_answers_the_typed_not_found_never_an_empty_payload() {
    let err = read_image_candidates(
        "gone.png",
        &[(PathBuf::from("/nonexistent/gone.png"), ROOT_SESSION_CWD)],
    )
    .unwrap_err();
    assert!(err.starts_with(PREVIEW_NOT_FOUND), "{err}");
}

/// B36: a linked PDF used to surface `stream did not contain valid UTF-8`.
#[test]
fn a_pdf_is_answered_as_typed_binary_not_as_a_utf8_error() {
    let dir = std::env::temp_dir().join(format!("lc-bin-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("doc.pdf");
    let mut bytes = b"%PDF-1.7\n%".to_vec();
    bytes.extend_from_slice(&[0xE2, 0xE3, 0xCF, 0xD3, b'\n']);
    std::fs::write(&file, &bytes).unwrap();
    let out = super::preview_candidate(&file, ROOT_SESSION_CWD).unwrap();
    assert_eq!(out.contents, "");
    assert_eq!(
        out.binary,
        Some(super::BinaryInfo {
            size: bytes.len() as u64,
            mime: Some("application/pdf".into())
        })
    );
    // The same file is served as bytes for the drawer's PDF viewer.
    let payload = read_image_candidates("doc.pdf", &[(file.clone(), ROOT_SESSION_CWD)]).unwrap();
    assert_eq!(payload.mime, "application/pdf");
    std::fs::remove_dir_all(&dir).ok();
}

/// B60: an mp4 is described as a typed binary and served as bytes for the drawer's player.
#[test]
fn a_video_is_typed_binary_and_served_as_bytes_for_the_player() {
    let dir = std::env::temp_dir().join(format!("lc-vid-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("take.mp4");
    // an ISO BMFF head: size, `ftyp`, brand - and a NUL, as every real mp4 has
    let bytes = [
        0, 0, 0, 0x18, b'f', b't', b'y', b'p', b'i', b's', b'o', b'm', 0, 0, 2, 0,
    ];
    std::fs::write(&file, bytes).unwrap();
    let out = super::preview_candidate(&file, ROOT_SESSION_CWD).unwrap();
    assert_eq!(
        out.binary,
        Some(super::BinaryInfo {
            size: bytes.len() as u64,
            mime: Some("video/mp4".into())
        })
    );
    let payload = read_image_candidates("take.mp4", &[(file.clone(), ROOT_SESSION_CWD)]).unwrap();
    assert_eq!(payload.mime, "video/mp4");
    assert_eq!(super::video_mime_for_path("C:/clips/A.WEBM"), Some("video/webm"));
    assert_eq!(super::video_mime_for_path("song.mp3"), None);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn text_stays_text_and_a_nul_byte_or_an_unknown_blob_is_binary() {
    let dir = std::env::temp_dir().join(format!("lc-bin2-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let text = dir.join("notes.md");
    std::fs::write(&text, "naïve café — über\n").unwrap();
    let out = super::preview_candidate(&text, ROOT_SESSION_CWD).unwrap();
    assert!(out.binary.is_none());
    assert!(out.contents.starts_with("na"));
    let blob = dir.join("data.bin");
    std::fs::write(&blob, [b'a', 0, b'b']).unwrap();
    let out = super::preview_candidate(&blob, ROOT_SESSION_CWD).unwrap();
    assert_eq!(out.binary, Some(super::BinaryInfo { size: 3, mime: None }));
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn a_multibyte_char_cut_by_the_sample_end_is_not_binary() {
    assert!(!super::head_is_binary(&[b'a', 0xC5]));
    assert!(super::head_is_binary(&[b'a', 0xFF, b'b']));
}
