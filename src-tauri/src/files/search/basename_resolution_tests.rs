use super::*;

#[test]
fn a_bare_name_is_recognised_and_a_path_is_not() {
    assert!(is_bare_basename("ops.md"));
    assert!(is_bare_basename("SKILL.md"));
    assert!(!is_bare_basename("preferences/ops.md"));
    assert!(!is_bare_basename("/srv/x/ops.md"));
    assert!(!is_bare_basename("./ops.md"));
    assert!(!is_bare_basename(".."));
    assert!(!is_bare_basename(""));
}

#[test]
fn a_trailing_line_number_is_split_off_and_a_colon_in_a_name_is_not() {
    assert_eq!(split_line_suffix("core.md:12"), ("core.md", Some(12)));
    assert_eq!(split_line_suffix("src/lib.rs:4"), ("src/lib.rs", Some(4)));
    assert_eq!(split_line_suffix("ops.md"), ("ops.md", None));
    assert_eq!(split_line_suffix("weird:name.md"), ("weird:name.md", None));
    assert_eq!(split_line_suffix("core.md:"), ("core.md:", None));
}

/// The file is NOT at the root, and a second name is carried by two files: one must resolve,
/// the other must offer a choice.
#[test]
fn a_bare_name_resolves_through_the_project_file_list() {
    let root = std::env::temp_dir().join(format!("cl-basename-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("preferences")).unwrap();
    std::fs::create_dir_all(root.join("skills/alpha")).unwrap();
    std::fs::create_dir_all(root.join("skills/beta")).unwrap();
    std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
    std::fs::write(root.join("preferences/ops.md"), "ops").unwrap();
    std::fs::write(root.join("skills/alpha/SKILL.md"), "a").unwrap();
    std::fs::write(root.join("skills/beta/SKILL.md"), "b").unwrap();
    std::fs::write(root.join("node_modules/pkg/ops.md"), "vendored").unwrap();

    // exactly one — and the vendored copy under node_modules is never a candidate
    let hits = find_by_basename(&root, "ops.md");
    assert_eq!(hits.len(), 1, "got {hits:?}");
    assert!(hits[0].ends_with("preferences/ops.md"), "got {hits:?}");

    // ambiguous by design — two skills, both legitimate
    let many = find_by_basename(&root, "SKILL.md");
    assert_eq!(many.len(), 2, "got {many:?}");
    let msg = ambiguous_message("SKILL.md", &many);
    assert!(msg.starts_with(PREVIEW_AMBIGUOUS), "{msg}");
    // s847 T1785: the message names both candidates with enough parent to tell them apart, in
    // the machine's own separator.
    let sep = std::path::MAIN_SEPARATOR;
    assert!(
        msg.contains(&format!("alpha{sep}SKILL.md")) && msg.contains(&format!("beta{sep}SKILL.md")),
        "{msg}"
    );

    // a name nothing carries stays a miss, so the caller's FILE_NOT_FOUND still applies
    assert!(find_by_basename(&root, "nope.md").is_empty());

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn search_roots_are_nearest_first_and_deduplicated() {
    let dir = std::env::temp_dir();
    let roots = basename_search_roots(Some(&dir), Some(&dir));
    assert_eq!(roots.len(), 1, "the same directory twice is one root: {roots:?}");
    assert!(basename_search_roots(None, None).is_empty());
    assert!(
        basename_search_roots(Some(Path::new("/definitely/not/here")), None).is_empty(),
        "a root that does not exist is not searched"
    );
}
