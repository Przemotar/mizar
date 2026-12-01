use super::*;

// ---------------------------------------------------------------------------
// s842 obs 26 - a BARE file name in pane text. Every candidate joins the name onto a root, so a
// bare name only ever resolved at a root's top level; the project's own file list settles it.
// ---------------------------------------------------------------------------

/// Is this a bare basename — a name with no directory part at all? Only those go to the search;
/// anything carrying a separator already means a location and must not be second-guessed.
pub(crate) fn is_bare_basename(path: &str) -> bool {
    let p = path.trim();
    !p.is_empty()
        && !p.contains('/')
        && !p.contains('\\')
        && p != "."
        && p != ".."
        && Path::new(p).file_name().map(|f| f == p).unwrap_or(false)
}

/// `name.ext:123` → (`name.ext`, Some(123)). A colon that is not a trailing line number is left
/// alone, because a file name may legally contain one.
pub(crate) fn split_line_suffix(path: &str) -> (&str, Option<u32>) {
    match path.rsplit_once(':') {
        Some((head, tail))
            if !head.is_empty() && !tail.is_empty() && tail.chars().all(|c| c.is_ascii_digit()) =>
        {
            (head, tail.parse().ok())
        }
        _ => (path, None),
    }
}

/// Directories a bounded walk never descends into — build output and VCS internals hold thousands
/// of files and none of them is what an agent meant by a bare name.
const SEARCH_SKIP_DIRS: [&str; 8] = [
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".venv",
    "__pycache__",
    ".next",
];

/// How deep the fallback walk goes, and how many hits it collects before it stops. Both exist so a
/// click can never turn into a full-disk scan.
const SEARCH_MAX_DEPTH: usize = 8;
const SEARCH_MAX_HITS: usize = 25;

/// Every file in `root` whose basename is `name`, relative-path order, capped.
///
/// `git ls-files` first (respects `.gitignore`, milliseconds); a non-git root or a failing git
/// falls back to a bounded walk - never to nothing, which would read as "no such file".
pub(crate) fn find_by_basename(root: &Path, name: &str) -> Vec<PathBuf> {
    if let Some(hits) = git_ls_files_matching(root, name) {
        return hits;
    }
    walk_for_basename(root, name)
}

fn git_ls_files_matching(root: &Path, name: &str) -> Option<Vec<PathBuf>> {
    // B702: bounded like every local git read (a huge untracked tree must not hang the search)
    let out = crate::git_cmds::git_out(
        root,
        &["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    )
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let mut hits: Vec<PathBuf> = Vec::new();
    for rel in String::from_utf8_lossy(&out.stdout).split('\0') {
        if rel.is_empty() {
            continue;
        }
        if Path::new(rel).file_name().map(|f| f == name).unwrap_or(false) {
            hits.push(root.join(rel));
            if hits.len() >= SEARCH_MAX_HITS {
                break;
            }
        }
    }
    Some(hits)
}

fn walk_for_basename(root: &Path, name: &str) -> Vec<PathBuf> {
    let mut hits: Vec<PathBuf> = Vec::new();
    let mut queue: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    while let Some((dir, depth)) = queue.pop() {
        if hits.len() >= SEARCH_MAX_HITS || depth > SEARCH_MAX_DEPTH {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(ft) = entry.file_type() else { continue };
            let file_name = entry.file_name();
            let file_name = file_name.to_string_lossy();
            if ft.is_dir() {
                if SEARCH_SKIP_DIRS.contains(&file_name.as_ref()) {
                    continue;
                }
                queue.push((path, depth + 1));
            } else if file_name == name {
                hits.push(path);
                if hits.len() >= SEARCH_MAX_HITS {
                    break;
                }
            }
        }
    }
    hits.sort();
    hits
}

/// The roots a bare name is searched in, nearest-first and de-duplicated.
pub(crate) fn basename_search_roots(session_cwd: Option<&Path>, agent_root: Option<&Path>) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    for cand in [session_cwd, agent_root].into_iter().flatten() {
        if cand.is_dir() && !roots.iter().any(|r| r == cand) {
            roots.push(cand.to_path_buf());
        }
    }
    roots
}

/// The message for a bare name several files answer to. The drawer turns it into a picker; the
/// paths are absolute so a pick needs no further resolution.
pub(crate) fn ambiguous_message(name: &str, hits: &[PathBuf]) -> String {
    let list = hits
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join("\n  - ");
    format!(
        "{PREVIEW_AMBIGUOUS} {name}\n{} files in the project carry this name:\n  - {list}",
        hits.len()
    )
}

/// Message for a path that matched no candidate root. Pure, so the "which roots were tried" list
/// is testable without a filesystem.
pub(crate) fn not_found_message(path: &str, candidates: &[(PathBuf, &'static str)]) -> String {
    let tried = candidates
        .iter()
        .map(|(p, label)| format!("{} ({label})", p.display()))
        .collect::<Vec<_>>()
        .join("\n  - ");
    format!("{PREVIEW_NOT_FOUND} {path}\nTried:\n  - {tried}")
}

#[cfg(test)]
mod basename_resolution_tests;
