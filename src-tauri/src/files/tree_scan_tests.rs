use super::*;
use std::path::Path;

// T569 #3 - preview path resolution (absolute + multi-root).
#[test]
fn preview_candidates_absolute_passes_through() {
    let abs = if cfg!(windows) {
        "C:/Windows/notepad.exe"
    } else {
        "/etc/hosts"
    };
    let c = resolve_preview_candidates(abs, None);
    assert_eq!(c.len(), 1, "absolute path → single direct candidate");
    assert_eq!(c[0], PathBuf::from(abs));
}

#[test]
fn preview_candidates_relative_tries_agent_root_first_then_more() {
    let agent_root = Path::new(if cfg!(windows) {
        "C:/repo/projects/beta"
    } else {
        "/repo/projects/beta"
    });
    let c = resolve_preview_candidates("game_mechanics.md", Some(agent_root));
    // First candidate = agent_root/<path> (in-project files still resolve here).
    assert_eq!(c[0], agent_root.join("game_mechanics.md"));
    // Plus repo-root (+ cwd) fallbacks for files referenced outside the agent root.
    assert!(c.len() >= 2, "relative path → agent-root + repo-root fallbacks");
}

#[test]
fn preview_candidates_relative_without_agent_still_has_repo_fallback() {
    let c = resolve_preview_candidates("results/foo.md", None);
    assert!(
        !c.is_empty(),
        "relative path always has at least a repo-root candidate"
    );
    assert!(c.iter().all(|p| p.is_absolute() || p.components().count() > 0));
}

#[test]
fn scan_tree_rejects_nothing_valid() {
    // Scanning this crate's src dir must yield a TreeNode with children.
    let cwd = std::env::current_dir().unwrap();
    let src = cwd.join("src");
    assert!(src.is_dir(), "expected src/ relative to cargo cwd");
    let node = scan_tree(&src, &cwd, true).expect("scan_tree");
    assert!(node.is_dir);
    assert!(node.has_children);
    let children = node.children.as_ref().expect("children populated");
    assert!(!children.is_empty());
}

// s825 F6 - the palette listed NESTED repos' `.git` internals; walkers prune the `.git` /
// `node_modules` NAMES while `.hidden(false)` keeps dotfiles like `.claude/`.
#[test]
fn list_files_prunes_nested_git_but_keeps_dotfiles() {
    let base = std::env::temp_dir().join(format!("s825-f6-{}-{}", std::process::id(), line!()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(base.join("a/.git/hooks")).expect("create nested .git");
    std::fs::create_dir_all(base.join("a/src")).expect("create src");
    std::fs::create_dir_all(base.join(".claude")).expect("create .claude");
    std::fs::create_dir_all(base.join("node_modules/pkg")).expect("create node_modules");
    std::fs::write(base.join("a/.git/HEAD"), "ref: refs/heads/main").expect("write HEAD");
    std::fs::write(base.join("a/.git/hooks/pre-commit.sample"), "#!/bin/sh").expect("write hook");
    std::fs::write(base.join("a/src/x.ts"), "export {};").expect("write x.ts");
    std::fs::write(base.join(".claude/settings.json"), "{}").expect("write settings");
    std::fs::write(base.join("node_modules/pkg/index.js"), "0;").expect("write dep");

    let out = list_files_in(&base);

    assert!(
        out.contains(&"a/src/x.ts".to_string()),
        "src file listed: {out:?}"
    );
    assert!(
        out.contains(&".claude/settings.json".to_string()),
        "dotfile dirs stay visible: {out:?}"
    );
    assert!(
        !out.iter().any(|p| p.contains("/.git/")),
        "nested .git internals pruned: {out:?}"
    );
    assert!(
        !out.iter().any(|p| p.starts_with("node_modules/")),
        "node_modules pruned: {out:?}"
    );
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn backslash_normalization_in_scan_tree() {
    // TreeNode.path uses forward slashes so the frontend keys off it on every OS.
    let cwd = std::env::current_dir().unwrap();
    let node = scan_tree(Path::new(&cwd), &cwd, true).expect("scan_tree");
    assert!(!node.path.contains('\\'));
    for child in node.children.as_ref().unwrap_or(&vec![]) {
        assert!(
            !child.path.contains('\\'),
            "child path has backslash: {}",
            child.path
        );
    }
}

// Compile-time invariant: the file-list cap protects the UI from loading 100k paths
// in huge repos, while staying loose enough to cover typical agent roots.
const _: () = assert!(LIST_FILES_LIMIT >= 1000 && LIST_FILES_LIMIT <= 50_000);

/// s839 - the REAL stdout of the JXA reader after a Finder copy of two files (spaces, `·`, `&`
/// in the names), captured verbatim so the test fails if the output contract changes.
const REAL_PASTEBOARD_STDOUT: &str = concat!(
    r#"["/tmp/scratch/dir with space/Zoë Müller · Agent systems & engineering.html","#,
    r#""/tmp/scratch/plain.md"]"#,
    "\n"
);

#[test]
fn a_real_finder_copy_yields_both_absolute_paths() {
    let paths = parse_pasteboard_paths(REAL_PASTEBOARD_STDOUT).expect("parse");
    assert_eq!(
        paths,
        vec![
            "/tmp/scratch/dir with space/Zoë Müller · Agent systems & engineering.html".to_string(),
            "/tmp/scratch/plain.md".to_string(),
        ]
    );
}

/// s847 T1785 — the absoluteness rule belongs to the pasteboard, not to the build host.
#[test]
fn absoluteness_is_decided_by_the_string_on_every_os() {
    assert!(is_absolute_file_path("/tmp/real.md"));
    assert!(is_absolute_file_path(r"C:\Work\u\note.md"));
    assert!(is_absolute_file_path("D:/data/note.md"));
    assert!(is_absolute_file_path(r"\\nas\share\note.md"));
    assert!(!is_absolute_file_path("report.html"));
    assert!(!is_absolute_file_path("./report.html"));
    assert!(!is_absolute_file_path("C:"));
    assert!(!is_absolute_file_path(""));
}

/// T1874 - an Explorer copy is a `DROPFILES` block (CF_HDROP), laid out here exactly as Explorer
/// does (20-byte header, wide, double-NUL list); the live clipboard is never touched.
#[cfg(windows)]
#[test]
fn an_explorer_file_copy_yields_every_absolute_path() {
    use windows_sys::Win32::Foundation::GlobalFree;
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GMEM_FIXED, GMEM_ZEROINIT};
    let files = [r"C:\Work\u\dir with space\Zoë · notes.md", r"D:\data\plain.txt"];
    let mut list: Vec<u16> = Vec::new();
    for f in files {
        list.extend(f.encode_utf16());
        list.push(0);
    }
    list.push(0);
    let header = 20usize; // DROPFILES: pFiles u32, pt (2 x i32), fNC i32, fWide i32
    let size = header + list.len() * 2;
    unsafe {
        let mem = GlobalAlloc(GMEM_FIXED | GMEM_ZEROINIT, size) as *mut u8;
        assert!(!mem.is_null());
        (mem as *mut u32).write_unaligned(header as u32);
        (mem.add(16) as *mut i32).write_unaligned(1); // fWide
        std::ptr::copy_nonoverlapping(list.as_ptr() as *const u8, mem.add(header), list.len() * 2);
        let paths = super::hdrop_paths(mem as _);
        GlobalFree(mem as _);
        assert_eq!(paths, files.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    }
}

#[test]
fn an_empty_pasteboard_is_an_empty_list_not_an_error() {
    assert_eq!(
        parse_pasteboard_paths("[]\n").expect("parse"),
        Vec::<String>::new()
    );
}

#[test]
fn a_relative_entry_is_dropped_rather_than_passed_off_as_a_path() {
    // Never hand the composer something that READS like a path and is not one (bare basenames).
    let paths = parse_pasteboard_paths(r#"["report.html","/tmp/real.md"]"#).expect("parse");
    assert_eq!(paths, vec!["/tmp/real.md".to_string()]);
}

#[test]
fn non_json_output_is_an_error_carrying_what_was_printed() {
    let err = parse_pasteboard_paths("execution error: boom").unwrap_err();
    assert!(err.contains("boom"), "error must quote the output: {err}");
}

/// B161: four Finder-copied files came back as "no file path". The real reader runs against a
/// private named pasteboard holding four file URLs.
#[cfg(target_os = "macos")]
#[test]
fn the_reader_returns_every_file_url_on_a_pasteboard() {
    let dir = std::env::temp_dir().join(format!("lc-b161-{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("mkdir");
    let names = ["alpha.pdf", "beta.pdf", "gamma with space.pdf", "delta.pdf"];
    let files: Vec<String> = names
        .iter()
        .map(|n| {
            let p = dir.join(n);
            std::fs::write(&p, "x").expect("write");
            p.to_string_lossy().into_owned()
        })
        .collect();
    let board = format!("lc-b161-test-{}", std::process::id());
    let writer = format!(
        "ObjC.import('AppKit'); var pb = $.NSPasteboard.pasteboardWithName($('{board}')); \
         pb.clearContents; pb.writeObjects($({}.map(function (p) {{ return $.NSURL.fileURLWithPath(p); }}))); 'ok';",
        serde_json::to_string(&files).expect("json")
    );
    let wrote = std::process::Command::new("osascript")
        .args(["-l", "JavaScript", "-e", &writer])
        .output()
        .expect("osascript");
    assert!(
        wrote.status.success(),
        "writer: {}",
        String::from_utf8_lossy(&wrote.stderr)
    );
    let read = super::read_pasteboard_paths_with(&format!("board={board}")).expect("read");
    let canon = |p: &str| std::fs::canonicalize(p).expect("canonicalize");
    assert_eq!(
        read.iter().map(|p| canon(p)).collect::<Vec<_>>(),
        files.iter().map(|p| canon(p)).collect::<Vec<_>>()
    );
    let _ = std::fs::remove_dir_all(&dir);
}
