//! B61 (owner request 2026-10-05, variant A picked on the canvas "Repo view options"): a read-only
//! view of the repository a session works in - branch, what is not pushed yet, the changed files
//! with their diff, the last 50 commits and the files of each.
//!
//! Not a git client: nothing here stages, commits, fetches or moves a ref. The owner's other
//! answers, taken as recommended (rule 5): "not pushed" is counted against what git already knows
//! about the upstream - no `git fetch`, no network; a new (untracked) file is listed as new; 50
//! commits, no branch graph; the panel reads on open, after a turn of a session in the project
//! ends, and on its refresh button - never on a timer, so a closed panel costs nothing.
//!
//! B369 (report 2026-10-25-0041, docs/redesign/b369/SPEC.md): the local branches, and the history
//! of any one of them - still read-only: nothing is checked out, nothing is fetched. A branch name
//! from the UI goes into argv only after `valid_branch`, fully qualified as `refs/heads/<name>`.
//!
//! Every git call goes through `git_diff::git_bounded`: no console window on Windows, a ceiling on
//! time, output drained while git runs. The parsers are pure and tested on git's own output shapes.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use crate::git_diff::{cap_lines, git_bounded, MAX_DIFF_LINES};

/// A whole-repository read (status, log) may take longer than one file's diff on a big checkout.
const REPO_TIMEOUT_SECS: u64 = 10;
/// How many commits the history lists.
pub const LOG_LIMIT: usize = 50;
/// The history's record shape (`parse_log`).
const LOG_FORMAT: &str = "--format=%H%x1f%h%x1f%an%x1f%ct%x1f%s%x1e";
/// B369: the Branches section's record shape (`parse_branches`).
const BRANCH_FORMAT: &str = "--format=%(refname)%1f%(HEAD)%1f%(upstream:short)%1f%(upstream:track)%1f%(committerdate:unix)%1f%(objectname:short)%1f%(contents:subject)%1e";

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct RepoChange {
    /// Path relative to the repository root, `/`-separated.
    pub path: String,
    /// A rename's or copy's source path.
    pub old_path: Option<String>,
    /// One letter: M modified, A added, D deleted, R renamed, C copied, T type changed,
    /// U unmerged (a conflict), ? new and not tracked.
    pub status: String,
    /// The change is in the index (staged).
    pub staged: bool,
    /// Lines added / removed; `None` for a binary file or when git gave no count.
    pub added: Option<u32>,
    pub removed: Option<u32>,
    pub binary: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct RepoCommit {
    pub hash: String,
    pub short: String,
    pub subject: String,
    pub author: String,
    /// Commit time, Unix seconds.
    pub time: i64,
    /// `Some(false)` = the upstream does not have it yet; `None` = no upstream to compare with.
    pub pushed: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct BranchInfo {
    /// `None` when HEAD is detached.
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// The upstream branch is gone (deleted on the remote).
    pub upstream_gone: bool,
    /// A repository with no commit yet.
    pub unborn: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct RepoOverview {
    /// The repository root, `/`-separated; empty when `reason` is set.
    pub root: String,
    pub head: BranchInfo,
    /// The short hash HEAD points at (a detached HEAD has no branch to name).
    pub head_short: Option<String>,
    pub changes: Vec<RepoChange>,
    pub commits: Vec<RepoCommit>,
    /// B369: how many local branches there are (the collapsed Branches row's count); the list
    /// itself is read only when that section is opened.
    pub branch_count: Option<usize>,
    /// Why there is nothing to show: not a repository, git missing or too slow. Never invented.
    pub reason: Option<String>,
}

/// B369: one local branch, as the Branches section lists it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct RepoBranch {
    /// The short name (`refs/heads/` stripped).
    pub name: String,
    /// HEAD's branch.
    pub current: bool,
    /// `origin/main`; `None` = no upstream configured.
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// The upstream is configured but gone on the remote (as of the last fetch).
    pub upstream_gone: bool,
    /// The last commit's time, Unix seconds.
    pub time: i64,
    pub short: String,
    pub subject: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct RepoDiff {
    pub diff: String,
    pub truncated: bool,
    pub reason: Option<String>,
}

/// `## main...origin/main [ahead 2, behind 1]` - the `--branch` header of `git status`.
pub(crate) fn parse_branch_header(line: &str) -> BranchInfo {
    let mut info = BranchInfo::default();
    let rest = line.strip_prefix("## ").unwrap_or(line).trim();
    if let Some(name) = rest
        .strip_prefix("No commits yet on ")
        .or_else(|| rest.strip_prefix("Initial commit on "))
    {
        info.branch = Some(name.trim().to_string());
        info.unborn = true;
        return info;
    }
    if rest.starts_with("HEAD (no branch)") {
        return info;
    }
    let (names, bracket) = match rest.find(" [") {
        Some(i) => (&rest[..i], Some(rest[i + 2..].trim_end_matches(']'))),
        None => (rest, None),
    };
    match names.split_once("...") {
        Some((local, upstream)) => {
            info.branch = Some(local.to_string());
            info.upstream = Some(upstream.to_string());
        }
        None => info.branch = Some(names.to_string()),
    }
    if let Some(b) = bracket {
        for part in b.split(',').map(str::trim) {
            if part == "gone" {
                info.upstream_gone = true;
            } else if let Some(n) = part.strip_prefix("ahead ") {
                info.ahead = n.parse().unwrap_or(0);
            } else if let Some(n) = part.strip_prefix("behind ") {
                info.behind = n.parse().unwrap_or(0);
            }
        }
    }
    info
}

/// `%(upstream:track)` of `git for-each-ref`: `[ahead 2, behind 1]`, `[gone]` or empty -> (ahead,
/// behind, gone).
pub(crate) fn parse_track(track: &str) -> (u32, u32, bool) {
    let (mut ahead, mut behind, mut gone) = (0, 0, false);
    let inner = track.trim().trim_start_matches('[').trim_end_matches(']');
    for part in inner.split(',').map(str::trim) {
        if part == "gone" {
            gone = true;
        } else if let Some(n) = part.strip_prefix("ahead ") {
            ahead = n.parse().unwrap_or(0);
        } else if let Some(n) = part.strip_prefix("behind ") {
            behind = n.parse().unwrap_or(0);
        }
    }
    (ahead, behind, gone)
}

/// B369: `git for-each-ref` with [`BRANCH_FORMAT`] - one record per local branch, in git's order
/// (newest commit first with `--sort=-committerdate`).
pub(crate) fn parse_branches(out: &str) -> Vec<RepoBranch> {
    out.split('\x1e')
        .map(|r| r.trim_start_matches(['\n', '\r']))
        .filter(|r| !r.is_empty())
        .filter_map(|r| {
            let f: Vec<&str> = r.split('\x1f').collect();
            if f.len() < 7 {
                return None;
            }
            let name = f[0].strip_prefix("refs/heads/")?.to_string();
            let upstream = Some(f[2].trim()).filter(|u| !u.is_empty()).map(str::to_string);
            let (ahead, behind, gone) = parse_track(f[3]);
            Some(RepoBranch {
                name,
                current: f[1].trim() == "*",
                upstream_gone: upstream.is_some() && gone,
                upstream,
                ahead,
                behind,
                time: f[4].trim().parse().unwrap_or(0),
                short: f[5].trim().to_string(),
                subject: f[6].trim_end().to_string(),
            })
        })
        .collect()
}

/// B369 (SPEC: "validated before it goes into argv - never a shell"): a branch name from the UI.
/// Stricter than `git check-ref-format --branch`: letters and digits (any script), `-`, `_`, `.`,
/// `/`, `+`; no leading `-` (an option), no `..`, no empty or dot-led path component, no `.lock`
/// ending, no `HEAD`. A real branch this refuses is still listed; only its history is not read.
pub(crate) fn valid_branch(name: &str) -> bool {
    if name.is_empty() || name.len() > 200 || name == "HEAD" {
        return false;
    }
    // B388: a name stored decomposed (macOS keeps "cafe" + U+0301 for the composed name) carries
    // combining marks, which are not alphanumeric; a mark is allowed right after a letter, a digit
    // or another mark, never to open a name or a path part.
    let mut after_word = false;
    for c in name.chars() {
        let mark = is_combining_mark(c);
        let ok = if mark {
            after_word
        } else {
            c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | '+')
        };
        if !ok {
            return false;
        }
        after_word = mark || c.is_alphanumeric();
    }
    if name.starts_with('-') || name.ends_with('.') || name.ends_with(".lock") || name.contains("..") {
        return false;
    }
    name.split('/')
        .all(|part| !part.is_empty() && !part.starts_with('.'))
}

/// B388: the combining-mark blocks (the diacritics a decomposed name carries after its letter).
fn is_combining_mark(c: char) -> bool {
    matches!(c as u32, 0x0300..=0x036F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0xFE20..=0xFE2F)
}

/// `git status --porcelain=v1 -z --branch --untracked-files=all`: NUL-separated records; a rename
/// or copy carries its source path as the NEXT record.
pub(crate) fn parse_status_z(out: &str) -> (BranchInfo, Vec<RepoChange>) {
    let mut head = BranchInfo::default();
    let mut changes = Vec::new();
    let mut records = out.split('\0').filter(|r| !r.is_empty());
    while let Some(rec) = records.next() {
        if rec.starts_with("## ") {
            head = parse_branch_header(rec);
            continue;
        }
        if rec.len() < 4 || !rec.is_char_boundary(3) {
            continue;
        }
        let mut codes = rec[..2].chars();
        let (x, y) = (codes.next().unwrap_or(' '), codes.next().unwrap_or(' '));
        let path = rec[3..].replace('\\', "/");
        let old_path = if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            records.next().map(|p| p.replace('\\', "/"))
        } else {
            None
        };
        let untracked = x == '?' && y == '?';
        let conflict = x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D');
        let status = if untracked {
            '?'
        } else if conflict {
            'U'
        } else if x != ' ' {
            x
        } else {
            y
        };
        changes.push(RepoChange {
            path,
            old_path,
            status: status.to_string(),
            staged: !untracked && x != ' ',
            added: None,
            removed: None,
            binary: false,
        });
    }
    (head, changes)
}

/// `git diff --numstat -z`: `added\tremoved\tpath\0`, a rename `added\tremoved\t\0old\0new\0`, a
/// binary file `-\t-\tpath`. Keyed by the (new) path.
pub(crate) fn parse_numstat_z(out: &str) -> HashMap<String, (Option<u32>, Option<u32>)> {
    let mut map = HashMap::new();
    let mut records = out.split('\0');
    while let Some(rec) = records.next() {
        if rec.is_empty() {
            continue;
        }
        let mut parts = rec.splitn(3, '\t');
        let (Some(a), Some(r), Some(path)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let path = if path.is_empty() {
            let _old = records.next();
            records.next().unwrap_or("").to_string()
        } else {
            path.to_string()
        };
        map.insert(path.replace('\\', "/"), (a.parse().ok(), r.parse().ok()));
    }
    map
}

/// `git show --name-status -z`: `M\0path\0`, `R100\0old\0new\0`.
pub(crate) fn parse_name_status_z(out: &str) -> Vec<RepoChange> {
    let mut changes = Vec::new();
    let mut records = out.split('\0').filter(|r| !r.is_empty());
    while let Some(code) = records.next() {
        let letter = code.chars().next().unwrap_or('M');
        if !letter.is_ascii_uppercase() {
            continue;
        }
        let (old_path, path) = if matches!(letter, 'R' | 'C') {
            let old = records.next().map(|p| p.replace('\\', "/"));
            (old, records.next())
        } else {
            (None, records.next())
        };
        let Some(path) = path else { break };
        changes.push(RepoChange {
            path: path.replace('\\', "/"),
            old_path,
            status: letter.to_string(),
            staged: false,
            added: None,
            removed: None,
            binary: false,
        });
    }
    changes
}

/// `git log --format=%H%x1f%h%x1f%an%x1f%ct%x1f%s%x1e`.
pub(crate) fn parse_log(out: &str, unpushed: Option<&HashSet<String>>) -> Vec<RepoCommit> {
    out.split('\x1e')
        .map(|r| r.trim_start_matches(['\n', '\r']))
        .filter(|r| !r.is_empty())
        .filter_map(|r| {
            let f: Vec<&str> = r.split('\x1f').collect();
            if f.len() < 5 {
                return None;
            }
            Some(RepoCommit {
                hash: f[0].to_string(),
                short: f[1].to_string(),
                author: f[2].to_string(),
                time: f[3].trim().parse().unwrap_or(0),
                subject: f[4].trim_end().to_string(),
                pushed: unpushed.map(|set| !set.contains(f[0])),
            })
        })
        .collect()
}

fn apply_counts(changes: &mut [RepoChange], counts: &HashMap<String, (Option<u32>, Option<u32>)>) {
    for c in changes.iter_mut() {
        if let Some(&(a, r)) = counts.get(&c.path) {
            c.added = a;
            c.removed = r;
            c.binary = a.is_none() && r.is_none();
        }
    }
}

/// A hash from the UI goes into argv: hex only.
fn valid_hash(h: &str) -> bool {
    (4..=40).contains(&h.len()) && h.chars().all(|c| c.is_ascii_hexdigit())
}

/// The repository root `cwd` belongs to, or why there is none.
fn repo_root(cwd: &Path) -> Result<PathBuf, String> {
    if !cwd.exists() {
        return Err("the session's working directory no longer exists".into());
    }
    match git_bounded(cwd, &["rev-parse", "--show-toplevel"], REPO_TIMEOUT_SECS) {
        None => Err("git is not available (or did not answer in time)".into()),
        Some((out, true)) if !out.trim().is_empty() => Ok(PathBuf::from(out.trim())),
        _ => Err("not a git repository".into()),
    }
}

pub fn overview(cwd: &Path) -> RepoOverview {
    let empty = |reason: String| RepoOverview {
        root: String::new(),
        head: BranchInfo::default(),
        head_short: None,
        changes: vec![],
        commits: vec![],
        branch_count: None,
        reason: Some(reason),
    };
    let root = match repo_root(cwd) {
        Ok(r) => r,
        Err(e) => return empty(e),
    };
    let Some((status, true)) = git_bounded(
        &root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--branch",
            "--untracked-files=all",
        ],
        REPO_TIMEOUT_SECS,
    ) else {
        return empty("git status did not answer (in time)".into());
    };
    let (head, mut changes) = parse_status_z(&status);
    if !head.unborn {
        if let Some((out, true)) = git_bounded(&root, &["diff", "HEAD", "--numstat", "-z"], REPO_TIMEOUT_SECS)
        {
            apply_counts(&mut changes, &parse_numstat_z(&out));
        }
    }
    let head_short = git_bounded(&root, &["rev-parse", "--short", "HEAD"], REPO_TIMEOUT_SECS)
        .filter(|(_, ok)| *ok)
        .map(|(o, _)| o.trim().to_string())
        .filter(|s| !s.is_empty());
    // "Not pushed" against what git knows of the upstream - no fetch.
    let unpushed: Option<HashSet<String>> = if head.upstream.is_some() && !head.upstream_gone {
        git_bounded(&root, &["rev-list", "@{upstream}..HEAD"], REPO_TIMEOUT_SECS)
            .filter(|(_, ok)| *ok)
            .map(|(o, _)| {
                o.lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect()
            })
    } else {
        None
    };
    let commits = if head.unborn {
        vec![]
    } else {
        let n = format!("--max-count={LOG_LIMIT}");
        git_bounded(&root, &["log", &n, "--no-color", LOG_FORMAT], REPO_TIMEOUT_SECS)
            .filter(|(_, ok)| *ok)
            .map(|(o, _)| parse_log(&o, unpushed.as_ref()))
            .unwrap_or_default()
    };
    // B369: the collapsed Branches row's count - one cheap ref listing, read with the rest.
    let branch_count = git_bounded(
        &root,
        &["for-each-ref", "--format=%(refname)", "refs/heads"],
        REPO_TIMEOUT_SECS,
    )
    .filter(|(_, ok)| *ok)
    .map(|(o, _)| o.lines().filter(|l| !l.trim().is_empty()).count());
    RepoOverview {
        root: root.to_string_lossy().replace('\\', "/"),
        head,
        head_short,
        changes,
        commits,
        branch_count,
        reason: None,
    }
}

/// B369: the local branches, newest commit first, each with its upstream and ahead / behind as of
/// the last fetch (no fetch here).
pub fn branches(cwd: &Path) -> Result<Vec<RepoBranch>, String> {
    let root = repo_root(cwd)?;
    git_bounded(
        &root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            BRANCH_FORMAT,
            "refs/heads",
        ],
        REPO_TIMEOUT_SECS,
    )
    .filter(|(_, ok)| *ok)
    .map(|(o, _)| parse_branches(&o))
    .ok_or_else(|| "git could not list the branches".into())
}

/// B369: the last [`LOG_LIMIT`] commits of one local branch, "not pushed" counted against that
/// branch's own upstream. Nothing is checked out.
pub fn branch_log(cwd: &Path, branch: &str) -> Result<Vec<RepoCommit>, String> {
    if !valid_branch(branch) {
        return Err("not a branch name this view reads".into());
    }
    let root = repo_root(cwd)?;
    let full = format!("refs/heads/{branch}");
    // The branch must exist as exactly that ref (a for-each-ref pattern also matches below a `/`).
    let (refs, _) = git_bounded(
        &root,
        &[
            "for-each-ref",
            "--format=%(refname)%1f%(upstream)%1f%(upstream:track)",
            &full,
        ],
        REPO_TIMEOUT_SECS,
    )
    .filter(|(_, ok)| *ok)
    .ok_or("git could not read the branch")?;
    let row = refs
        .lines()
        .map(|l| l.split('\x1f').collect::<Vec<_>>())
        .find(|f| f.first() == Some(&full.as_str()))
        .ok_or_else(|| format!("there is no branch {branch}"))?;
    let upstream = row.get(1).map(|u| u.trim()).filter(|u| !u.is_empty());
    let gone = row.get(2).is_some_and(|t| parse_track(t).2);
    let unpushed: Option<HashSet<String>> = match upstream {
        Some(up) if !gone => git_bounded(
            &root,
            &["rev-list", &format!("{up}..{full}"), "--"],
            REPO_TIMEOUT_SECS,
        )
        .filter(|(_, ok)| *ok)
        .map(|(o, _)| {
            o.lines()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .collect()
        }),
        _ => None,
    };
    let n = format!("--max-count={LOG_LIMIT}");
    git_bounded(
        &root,
        &["log", &n, "--no-color", LOG_FORMAT, &full, "--"],
        REPO_TIMEOUT_SECS,
    )
    .filter(|(_, ok)| *ok)
    .map(|(o, _)| parse_log(&o, unpushed.as_ref()))
    .ok_or_else(|| format!("git could not read the history of {branch}"))
}

/// The files one commit changed (against its first parent), with their line counts.
pub fn commit_files(cwd: &Path, hash: &str) -> Result<Vec<RepoChange>, String> {
    if !valid_hash(hash) {
        return Err("not a commit hash".into());
    }
    let root = repo_root(cwd)?;
    let base = [
        "show",
        "--format=",
        "--no-color",
        "--diff-merges=first-parent",
        "-z",
    ];
    let names = git_bounded(
        &root,
        &[&base[..], &["--name-status", hash]].concat(),
        REPO_TIMEOUT_SECS,
    )
    .filter(|(_, ok)| *ok)
    .ok_or("git could not list the commit's files")?;
    let mut changes = parse_name_status_z(&names.0);
    if let Some((out, true)) = git_bounded(
        &root,
        &[&base[..], &["--numstat", hash]].concat(),
        REPO_TIMEOUT_SECS,
    ) {
        apply_counts(&mut changes, &parse_numstat_z(&out));
    }
    Ok(changes)
}

/// A new file's diff, built here: git has no HEAD side to compare it with.
pub(crate) fn untracked_diff(path: &str, text: &str) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let mut out = format!("--- /dev/null\n+++ b/{path}\n@@ -0,0 +1,{} @@\n", lines.len());
    for l in lines {
        out.push('+');
        out.push_str(l);
        out.push('\n');
    }
    out
}

/// One file's diff: in the working tree (staged + unstaged against HEAD; a new file whole), or in
/// commit `commit` against its first parent.
pub fn file_diff(cwd: &Path, path: &str, commit: Option<&str>) -> RepoDiff {
    let none = |reason: &str| RepoDiff {
        diff: String::new(),
        truncated: false,
        reason: Some(reason.into()),
    };
    let root = match repo_root(cwd) {
        Ok(r) => r,
        Err(e) => return none(&e),
    };
    if path.is_empty() || path.contains("..") {
        return none("not a path inside the repository");
    }
    let out = match commit {
        Some(h) if !valid_hash(h) => return none("not a commit hash"),
        Some(h) => git_bounded(
            &root,
            &[
                "show",
                "--format=",
                "--no-color",
                "--diff-merges=first-parent",
                h,
                "--",
                path,
            ],
            REPO_TIMEOUT_SECS,
        ),
        None => git_bounded(
            &root,
            &["diff", "HEAD", "--no-color", "--", path],
            REPO_TIMEOUT_SECS,
        ),
    };
    let text = match out {
        None => return none("git did not answer (in time)"),
        Some((o, _)) => o,
    };
    if !text.trim().is_empty() {
        let (diff, truncated) = cap_lines(&text, MAX_DIFF_LINES);
        return RepoDiff {
            diff,
            truncated,
            reason: None,
        };
    }
    if commit.is_none() {
        // Not in HEAD's diff: a new file git does not track yet.
        let file = root.join(path);
        if let Ok(bytes) = std::fs::read(&file) {
            if bytes.contains(&0) {
                return none("a new binary file - no text diff");
            }
            let (diff, truncated) = cap_lines(
                &untracked_diff(path, &String::from_utf8_lossy(&bytes)),
                MAX_DIFF_LINES,
            );
            return RepoDiff {
                diff,
                truncated,
                reason: None,
            };
        }
    }
    none("no change git can show for this file")
}

#[tauri::command]
pub async fn repo_overview(cwd: String) -> Result<RepoOverview, String> {
    tokio::task::spawn_blocking(move || overview(Path::new(&cwd)))
        .await
        .map_err(|e| format!("repo_overview task: {e}"))
}

#[tauri::command]
pub async fn repo_commit_files(cwd: String, hash: String) -> Result<Vec<RepoChange>, String> {
    tokio::task::spawn_blocking(move || commit_files(Path::new(&cwd), &hash))
        .await
        .map_err(|e| format!("repo_commit_files task: {e}"))?
}

#[tauri::command]
pub async fn repo_file_diff(cwd: String, path: String, commit: Option<String>) -> Result<RepoDiff, String> {
    tokio::task::spawn_blocking(move || file_diff(Path::new(&cwd), &path, commit.as_deref()))
        .await
        .map_err(|e| format!("repo_file_diff task: {e}"))
}

#[tauri::command]
pub async fn repo_branches(cwd: String) -> Result<Vec<RepoBranch>, String> {
    tokio::task::spawn_blocking(move || branches(Path::new(&cwd)))
        .await
        .map_err(|e| format!("repo_branches task: {e}"))?
}

#[tauri::command]
pub async fn repo_log(cwd: String, branch: String) -> Result<Vec<RepoCommit>, String> {
    tokio::task::spawn_blocking(move || branch_log(Path::new(&cwd), &branch))
        .await
        .map_err(|e| format!("repo_log task: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    #[test]
    fn branch_headers_as_git_prints_them() {
        let h = parse_branch_header("## main...origin/main [ahead 2, behind 1]");
        assert_eq!(h.branch.as_deref(), Some("main"));
        assert_eq!(h.upstream.as_deref(), Some("origin/main"));
        assert_eq!((h.ahead, h.behind), (2, 1));
        let h = parse_branch_header("## feature/x");
        assert_eq!(
            (h.branch.as_deref(), h.upstream.as_deref()),
            (Some("feature/x"), None)
        );
        let h = parse_branch_header("## HEAD (no branch)");
        assert_eq!(h.branch, None);
        let h = parse_branch_header("## No commits yet on main");
        assert!(h.unborn);
        assert_eq!(h.branch.as_deref(), Some("main"));
        assert!(parse_branch_header("## main...origin/main [gone]").upstream_gone);
    }

    #[test]
    fn status_records_modified_staged_new_renamed_and_conflicted() {
        let out = "## main...origin/main [ahead 1]\0 M src/a.ts\0M  src/b.ts\0R  new name.ts\0old name.ts\0?? scripts/probe.mjs\0UU c.ts\0";
        let (head, ch) = parse_status_z(out);
        assert_eq!(head.ahead, 1);
        let by = |p: &str| ch.iter().find(|c| c.path == p).unwrap().clone();
        assert_eq!(
            (by("src/a.ts").status.as_str(), by("src/a.ts").staged),
            ("M", false)
        );
        assert_eq!(
            (by("src/b.ts").status.as_str(), by("src/b.ts").staged),
            ("M", true)
        );
        assert_eq!(by("new name.ts").old_path.as_deref(), Some("old name.ts"));
        assert_eq!(by("new name.ts").status, "R");
        assert_eq!(by("scripts/probe.mjs").status, "?");
        assert!(!by("scripts/probe.mjs").staged);
        assert_eq!(by("c.ts").status, "U");
        assert_eq!(ch.len(), 5);
    }

    #[test]
    fn numstat_counts_renames_and_binaries() {
        let m = parse_numstat_z(concat!(
            "40\t3\tsrc/a.ts\0",
            "-\t-\timg.png\0",
            "1\t1\t\0old.ts\0new.ts\0"
        ));
        assert_eq!(m["src/a.ts"], (Some(40), Some(3)));
        assert_eq!(m["img.png"], (None, None));
        assert_eq!(m["new.ts"], (Some(1), Some(1)));
    }

    #[test]
    fn name_status_of_a_commit() {
        let ch = parse_name_status_z("M\0src/a.ts\0R087\0old.ts\0new.ts\0D\0gone.ts\0");
        assert_eq!(
            ch.iter()
                .map(|c| (c.status.as_str(), c.path.as_str()))
                .collect::<Vec<_>>(),
            vec![("M", "src/a.ts"), ("R", "new.ts"), ("D", "gone.ts")]
        );
        assert_eq!(ch[1].old_path.as_deref(), Some("old.ts"));
    }

    #[test]
    fn log_records_and_the_not_pushed_mark() {
        let out = "aaaa1111\x1faaaa111\x1fA\x1f1700000000\x1fFirst subject\x1e\nbbbb2222\x1fbbbb222\x1fB\x1f1690000000\x1fSecond, with a | pipe\x1e\n";
        let unpushed: HashSet<String> = ["aaaa1111".to_string()].into();
        let log = parse_log(out, Some(&unpushed));
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].pushed, Some(false));
        assert_eq!(log[1].pushed, Some(true));
        assert_eq!(log[1].subject, "Second, with a | pipe");
        assert_eq!(parse_log(out, None)[0].pushed, None);
    }

    /// B369: `for-each-ref` records as git prints them with BRANCH_FORMAT - the current branch with
    /// an upstream ahead and behind, one whose upstream is gone, one with none.
    #[test]
    fn branch_records_current_tracking_gone_and_none() {
        let out = concat!(
            "refs/heads/main\x1f*\x1forigin/main\x1f[ahead 2, behind 1]\x1f1700000300\x1ff6efddf\x1fConfirm works\x1e\n",
            "refs/heads/feature/x\x1f \x1forigin/feature/x\x1f[gone]\x1f1700000200\x1f0713616\x1fA, with | pipe\x1e\n",
            "refs/heads/spike\x1f \x1f\x1f\x1f1700000100\x1f4961e2f\x1fTry it\x1e\n",
            "refs/heads/even\x1f \x1forigin/even\x1f\x1f1700000000\x1f3af8b26\x1fIn step\x1e\n",
        );
        let b = parse_branches(out);
        assert_eq!(b.len(), 4);
        assert_eq!(
            (
                b[0].name.as_str(),
                b[0].current,
                b[0].upstream.as_deref(),
                b[0].ahead,
                b[0].behind
            ),
            ("main", true, Some("origin/main"), 2, 1)
        );
        assert_eq!((b[0].short.as_str(), b[0].time), ("f6efddf", 1_700_000_300));
        assert_eq!(
            (b[1].name.as_str(), b[1].current, b[1].upstream_gone),
            ("feature/x", false, true)
        );
        assert_eq!(b[1].subject, "A, with | pipe");
        assert_eq!(
            (b[2].upstream.as_deref(), b[2].upstream_gone, b[2].ahead),
            (None, false, 0)
        );
        assert_eq!((b[3].ahead, b[3].behind, b[3].upstream_gone), (0, 0, false));
        assert_eq!(parse_track("[behind 7]"), (0, 7, false));
        assert!(parse_branches("refs/remotes/origin/x\x1f \x1f\x1f\x1f1\x1fa\x1fs\x1e").is_empty());
    }

    /// B369: a branch name goes into argv only when it passes this.
    #[test]
    fn branch_names_from_the_ui_are_validated() {
        for ok in [
            "main",
            "feature/x",
            "release-0.1.77",
            "fix_b369",
            "deps+bump",
            "caf\u{e9}-menu",
            // B388: the same name stored decomposed, and two marks on one letter
            "cafe\u{301}-menu",
            "zo\u{301}\u{323}lw/x",
        ] {
            assert!(valid_branch(ok), "{ok}");
        }
        for bad in [
            "",
            "-D",
            "--all",
            "HEAD",
            "a..b",
            "a b",
            "a;rm",
            "$(x)",
            "a`b",
            "x~1",
            "x^",
            "x:y",
            "a@{1}",
            "/x",
            "x/",
            "a//b",
            ".hidden",
            "a/.b",
            "x.",
            "x.lock",
            "a\\b",
            "a*",
            "a?",
            "a[b",
            "a\nb",
            // B388: a mark never opens a name or a path part, nor follows a symbol
            "\u{301}a",
            "a/\u{301}b",
            "a-\u{301}",
        ] {
            assert!(!valid_branch(bad), "{bad:?}");
        }
        assert!(!valid_branch(&"a".repeat(201)));
    }

    #[test]
    fn a_new_file_diff_is_built_whole() {
        assert_eq!(
            untracked_diff("x.txt", "a\nb\n"),
            "--- /dev/null\n+++ b/x.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n"
        );
    }

    #[test]
    fn outside_a_repository_says_so() {
        let dir = std::env::temp_dir().join(format!("lc-repo-none-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let o = overview(&dir);
        assert!(o.reason.is_some(), "{o:?}");
        assert!(o.changes.is_empty() && o.commits.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The live case: a real repository with an upstream, a commit not pushed, a change, a new file.
    #[test]
    fn a_real_repository_end_to_end() {
        let base = std::env::temp_dir().join(format!("lc-repo-live-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (remote, dir) = (base.join("remote.git"), base.join("work"));
        std::fs::create_dir_all(&dir).unwrap();
        let run = |cwd: &Path, args: &[&str]| {
            Command::new("git")
                .args(args)
                .current_dir(cwd)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
        };
        if run(&base, &["init", "-q", "--bare", remote.to_str().unwrap()]).is_err() {
            return; // no git on this machine
        }
        let _ = run(&dir, &["init", "-q", "-b", "main"]);
        let _ = run(&dir, &["config", "user.email", "t@example.com"]);
        let _ = run(&dir, &["config", "user.name", "T"]);
        std::fs::write(dir.join("a.txt"), "alpha\nbeta\n").unwrap();
        let _ = run(&dir, &["add", "a.txt"]);
        let _ = run(&dir, &["commit", "-qm", "first"]);
        let _ = run(&dir, &["remote", "add", "origin", remote.to_str().unwrap()]);
        let _ = run(&dir, &["push", "-q", "-u", "origin", "main"]);
        std::fs::write(dir.join("b.txt"), "one\n").unwrap();
        let _ = run(&dir, &["add", "b.txt"]);
        let _ = run(&dir, &["commit", "-qm", "second, not pushed"]);
        std::fs::write(dir.join("a.txt"), "alpha\nGAMMA\n").unwrap();
        std::fs::write(dir.join("new.txt"), "fresh\nfile\n").unwrap();

        let o = overview(&dir);
        assert_eq!(o.reason, None, "{o:?}");
        assert_eq!(o.head.branch.as_deref(), Some("main"));
        assert_eq!(o.head.upstream.as_deref(), Some("origin/main"));
        assert_eq!(o.head.ahead, 1);
        let a = o.changes.iter().find(|c| c.path == "a.txt").unwrap();
        assert_eq!((a.status.as_str(), a.added, a.removed), ("M", Some(1), Some(1)));
        assert_eq!(
            o.changes.iter().find(|c| c.path == "new.txt").unwrap().status,
            "?"
        );
        assert_eq!(o.commits.len(), 2);
        assert_eq!(
            (o.commits[0].subject.as_str(), o.commits[0].pushed),
            ("second, not pushed", Some(false))
        );
        assert_eq!(o.commits[1].pushed, Some(true));

        let d = file_diff(&dir, "a.txt", None);
        assert!(d.diff.contains("+GAMMA") && d.diff.contains("-beta"), "{d:?}");
        let n = file_diff(&dir, "new.txt", None);
        assert!(n.diff.contains("+fresh"), "{n:?}");
        let files = commit_files(&dir, &o.commits[0].hash).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(
            (files[0].path.as_str(), files[0].status.as_str(), files[0].added),
            ("b.txt", "A", Some(1))
        );
        let c = file_diff(&dir, "b.txt", Some(&o.commits[0].hash));
        assert!(c.diff.contains("+one"), "{c:?}");
        assert!(file_diff(&dir, "b.txt", Some("not-a-hash; rm")).reason.is_some());

        // B369: two more branches - one with an upstream and a commit of its own, one with none.
        let _ = run(&dir, &["stash", "-q", "-u"]);
        let _ = run(&dir, &["branch", "spike"]);
        let _ = run(&dir, &["checkout", "-q", "-b", "feature/x"]);
        std::fs::write(dir.join("c.txt"), "three\n").unwrap();
        let _ = run(&dir, &["add", "c.txt"]);
        let _ = run(&dir, &["commit", "-qm", "feature work"]);
        let _ = run(&dir, &["push", "-q", "-u", "origin", "feature/x"]);
        std::fs::write(dir.join("d.txt"), "four\n").unwrap();
        let _ = run(&dir, &["add", "d.txt"]);
        let _ = run(&dir, &["commit", "-qm", "feature, not pushed"]);
        let _ = run(&dir, &["checkout", "-q", "main"]);
        assert_eq!(overview(&dir).branch_count, Some(3));
        let bs = branches(&dir).unwrap();
        assert_eq!(bs.len(), 3, "{bs:?}");
        let by = |n: &str| bs.iter().find(|b| b.name == n).unwrap().clone();
        assert!(by("main").current && !by("feature/x").current);
        assert_eq!(
            (by("main").upstream.as_deref(), by("main").ahead),
            (Some("origin/main"), 1)
        );
        assert_eq!(
            (by("feature/x").upstream.as_deref(), by("feature/x").ahead),
            (Some("origin/feature/x"), 1)
        );
        assert_eq!(by("spike").upstream, None);
        assert_eq!(by("feature/x").subject, "feature, not pushed");
        let log = branch_log(&dir, "feature/x").unwrap();
        assert_eq!(
            log.iter()
                .map(|c| (c.subject.as_str(), c.pushed))
                .collect::<Vec<_>>(),
            vec![
                ("feature, not pushed", Some(false)),
                ("feature work", Some(true)),
                ("second, not pushed", Some(true)),
                ("first", Some(true)),
            ]
        );
        let spike = branch_log(&dir, "spike").unwrap();
        assert_eq!((spike.len(), spike[0].pushed), (2, None));
        assert!(
            branch_log(&dir, "feature").is_err(),
            "a prefix of a branch is not that branch"
        );
        assert!(branch_log(&dir, "--all").is_err());
        // B369 review: revision syntax and a fully qualified name are not branch names here.
        for not_a_branch in ["a@{1}", "x~1", "main~1", "main^", "main@{u}", "refs/heads/main"] {
            assert!(branch_log(&dir, not_a_branch).is_err(), "{not_a_branch}");
        }
        assert!(branch_log(&dir, "nope").is_err());
        let _ = std::fs::remove_dir_all(&base);
    }
}
