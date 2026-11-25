// Git status/diff Tauri commands — extracted from lib.rs (god-module split, s276, per
// docs/lib-rs-module-split-plan.md). The first COMMAND module of the split: it proves the
// full-path `generate_handler!` pattern (lib.rs registers these as `git_cmds::git_status` etc.,
// because a plain `use` brings the fn but not the generated `__cmd__` macro). The shared helpers
// `silent_command` + `git_exec` stay in lib.rs (the Worktree Manager also uses them), as do the
// returned structs — this module reaches them via `use crate::…` (descendant of the crate root).

use crate::agents::load_agents_config;
use crate::path::resolve_working_dir;
use crate::{git_command, GitStatusDir, GitStatusEntry, GitStatusReport};
use std::time::Duration;

/// B275: the ceiling of every local git read here (status, rev-parse, rev-list, log). A git that
/// hangs - one night `git status` sat on an OS error dialog until morning - is killed and reported
/// as an error instead of holding a blocking thread (and the badge or panel behind it) for good.
pub(crate) const GIT_CEILING: Duration = Duration::from_secs(10);

/// `git <args>` in `root`, bounded by [`GIT_CEILING`]: every local git read goes through here.
pub(crate) fn git_out(root: &std::path::Path, args: &[&str]) -> Result<std::process::Output, String> {
    let mut cmd = git_command();
    cmd.args(args).current_dir(root);
    crate::git_diff::output_bounded(cmd, GIT_CEILING)
}

#[tauri::command]
pub(crate) async fn git_status(agent_id: String, app: tauri::AppHandle) -> Result<GitStatusReport, String> {
    // s382 A6: blocking git/fs off the IPC thread (UI-freeze class — T500 sibling).
    tokio::task::spawn_blocking(move || git_status_blocking(agent_id, app))
        .await
        .map_err(|e| format!("git_status spawn_blocking join: {e}"))?
}

pub(crate) fn git_status_blocking(
    agent_id: String,
    app: tauri::AppHandle,
) -> Result<GitStatusReport, String> {
    let agents = load_agents_config(&app)?;
    let agent = agents
        .iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("unknown agent: {agent_id}"))?;
    let root = resolve_working_dir(&agent.working_dir);

    let output = git_out(&root, &["status", "--porcelain=v1", "--branch"])?;

    if !output.status.success() {
        return Err(format!(
            "git exited {}: {}",
            output.status,
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    let (branch, entries) = parse_porcelain_status(&String::from_utf8_lossy(&output.stdout));

    Ok(GitStatusReport {
        clean: entries.is_empty(),
        branch,
        entries,
    })
}

/// Parse `git status --porcelain=v1 --branch` stdout into a `(branch, entries)` pair.
/// Pure (no IO) so it is unit-testable independent of spawning `git` — the
/// "export + test pure helpers" pattern used across this codebase (`parse_last_timestamp_secs`,
/// `build_base_args`, `build_match_snippet`). Branch lines (`## …`) set the branch; each
/// other line is `XY<space>PATH` (porcelain v1) collapsed to a single status letter.
///
/// Byte-slice safety: the `## ` and `XY ` prefixes are ASCII, so `&line[..2]` / `line[3..]`
/// always land on char boundaries even for non-ASCII (UTF-8) paths; the `line.len() < 4` guard
/// drops lines too short to carry a status + 1-char path.
pub(crate) fn parse_porcelain_status(stdout: &str) -> (Option<String>, Vec<GitStatusEntry>) {
    let mut branch: Option<String> = None;
    let mut entries: Vec<GitStatusEntry> = vec![];

    for line in stdout.lines() {
        if let Some(rest) = line.strip_prefix("## ") {
            // "## master...origin/master" or "## HEAD (no branch)"
            branch = Some(rest.split("...").next().unwrap_or(rest).trim().to_string());
            continue;
        }
        if line.len() < 4 {
            continue;
        }
        let (codes, path) = (&line[..2], line[3..].trim());
        let (x, y) = (
            codes.chars().next().unwrap_or(' '),
            codes.chars().nth(1).unwrap_or(' '),
        );
        let untracked = x == '?' && y == '?';
        // Prefer the non-space code; if both set, prefer staged (X) side.
        let status_ch = if x != ' ' && x != '?' {
            x
        } else if y != ' ' && y != '?' {
            y
        } else if untracked {
            '?'
        } else {
            ' '
        };
        entries.push(GitStatusEntry {
            path: path.replace('\\', "/"),
            status: status_ch.to_string(),
            untracked,
            staged: x != ' ' && x != '?',
        });
    }

    (branch, entries)
}

/// s700 (user): "how am I supposed to know that my build is stale?" - compare the exe's baked
/// build hash (vite __GIT_HASH__) against git history of the launcher source dir.
/// status: "fresh" (0 commits since build) | "stale" (N>0) | "unknown" (hash not in
/// this checkout's history — e.g. built from an unmerged worktree, or garbage input).
#[derive(serde::Serialize)]
pub(crate) struct BuildFreshness {
    pub status: String,
    pub commits_behind: u32,
    /// Up to 8 `git log --oneline` lines the running build is missing.
    pub recent: Vec<String>,
    /// T1751 item 7 (s832): WHICH ref the count was measured against. The old answer was silent
    /// about this, and the silence is what made a wrong tick unfalsifiable.
    pub measured_ref: String,
    /// s835: how far the LOCAL branch is behind its own `origin/<branch>` (whole repo, not just the
    /// launcher dir). 0 when there is no remote branch or the count could not be taken.
    pub behind_origin: u32,
    /// s835: why a `git pull --ff-only` on that branch would be REFUSED, when it would be. The
    /// rebuild runs exactly that pull, so the badge can say up front that pressing "update" will
    /// stop rather than build. `None` = nothing in the way (which includes "already up to date").
    pub ff_blocked: Option<String>,
}

/// s835: the measure ref, decided PURELY — so every fallback is a test, not a hope.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MeasureRef {
    /// What goes into argv.
    pub git_ref: String,
    /// What the badge SAYS it measured against, carrying the reason whenever the answer is not the
    /// remote branch. "unknown" is a state; a silent substitution is a lie.
    pub label: String,
}

/// s835, measured on the owner's machine: local master was 90 commits behind origin/master and the
/// badge said "fresh" — because the count was taken against the LOCAL ref, which nothing had moved.
/// A build is stale relative to the code that EXISTS, and that lives on the remote.
///
/// Order: `origin/<branch>` when the remote-tracking ref is there (saying so when the fetch that
/// would have refreshed it failed) → the local branch when there is no remote one → `HEAD`.
pub(crate) fn pick_measure_ref(
    branch: Option<&str>,
    origin_exists: bool,
    local_exists: bool,
    fetch_ok: bool,
) -> MeasureRef {
    let head = |why: &str| MeasureRef {
        git_ref: "HEAD".to_string(),
        label: format!("HEAD ({why})"),
    };
    let Some(branch) = branch.map(str::trim).filter(|b| !b.is_empty() && *b != "?") else {
        return head("no build branch recorded");
    };
    // Never hand free text to argv as a ref: git refs have no spaces and no leading dash.
    if branch.starts_with('-') || branch.contains(char::is_whitespace) {
        return head("the recorded build branch is not a usable ref name");
    }
    if origin_exists {
        return MeasureRef {
            git_ref: format!("origin/{branch}"),
            label: if fetch_ok {
                format!("origin/{branch}")
            } else {
                format!("origin/{branch} (stale — git fetch failed, this is the last ref we have)")
            },
        };
    }
    if local_exists {
        return MeasureRef {
            git_ref: branch.to_string(),
            label: format!("{branch} (local only — no origin/{branch} in this checkout)"),
        };
    }
    head(&format!("the branch {branch} is gone"))
}

/// s835: would `git pull --ff-only origin <branch>` be refused, and why? The rebuild runs that pull
/// (fix 2), so the badge answers the question BEFORE the operator presses update.
///
/// A fast-forward needs: something to fetch (behind > 0), nothing of our own in the way (ahead == 0)
/// and a clean tree. `None` means the pull can proceed — including the "already current" case.
pub(crate) fn ff_block_reason(branch: &str, behind: u32, ahead: u32, dirty: bool) -> Option<String> {
    if behind == 0 {
        return None;
    }
    if ahead > 0 {
        return Some(format!(
            "local {branch} is {behind} commit(s) behind origin and carries {ahead} commit(s) origin \
             has not seen — a fast-forward pull is refused; merge or rebase first"
        ));
    }
    if dirty {
        return Some(format!(
            "local {branch} is {behind} commit(s) behind origin and the checkout has uncommitted \
             changes — a fast-forward pull is refused; commit them or set them aside first"
        ));
    }
    None
}

/// T1751 item 7 (s832), measured: the 19:01 build showed a green tick while the branch it was built
/// from carried three newer launcher commits.
///
/// Why: the count was `<build-hash>..HEAD` inside the checkout that holds the launcher's source -
/// the MAIN checkout, sitting on master. A build made in a worktree is built from a branch whose
/// commits master has never seen, so `master..` finds nothing and the badge reports "current" about
/// a ref the build has nothing to do with. Since git worktrees share one object store and one ref
/// namespace, the branch name baked at build time resolves from any of them, which is what this
/// picks. A branch that no longer exists (deleted after a merge) falls back to HEAD and SAYS so
/// through `measured_ref`, rather than quietly measuring something else.
fn ref_exists(root: &std::path::Path, full_ref: &str) -> bool {
    git_out(root, &["rev-parse", "--verify", "--quiet", full_ref])
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// s835: refresh the remote-tracking refs, bounded. `std::process` has no timeout, so the child is
/// polled and KILLED at the ceiling — a network that hangs must not hang the badge. `false` = the
/// remote-tracking refs are whatever they were, and the label says so.
fn fetch_origin(root: &std::path::Path, ceiling: std::time::Duration) -> bool {
    let mut cmd = git_command();
    cmd.args(["fetch", "--quiet", "origin"]).current_dir(root);
    match crate::git_diff::output_bounded(cmd, ceiling) {
        Ok(out) => out.status.success(),
        Err(e) => {
            log::warn!("build_freshness: git fetch origin: {e}");
            false
        }
    }
}

/// `git rev-list --count <range>` or `None` when git could not answer. `None` is never folded into
/// 0 by this function — a count nobody could take is not a count of zero.
pub(crate) fn rev_count(root: &std::path::Path, range: &str) -> Option<u32> {
    let out = git_out(root, &["rev-list", "--count", range]).ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout).trim().parse::<u32>().ok()
}

fn worktree_is_dirty(root: &std::path::Path) -> bool {
    git_out(root, &["status", "--porcelain"])
        .map(|o| o.status.success() && !String::from_utf8_lossy(&o.stdout).trim().is_empty())
        .unwrap_or(false)
}

#[tauri::command]
pub(crate) async fn build_freshness(
    build_hash: String,
    build_branch: Option<String>,
    app: tauri::AppHandle,
) -> Result<BuildFreshness, String> {
    // s382 A6: blocking git off the IPC thread (UI-freeze class).
    tokio::task::spawn_blocking(move || build_freshness_blocking(build_hash, build_branch, app))
        .await
        .map_err(|e| format!("build_freshness spawn_blocking join: {e}"))?
}

fn build_freshness_blocking(
    build_hash: String,
    build_branch: Option<String>,
    app: tauri::AppHandle,
) -> Result<BuildFreshness, String> {
    let unknown = || BuildFreshness {
        status: "unknown".into(),
        commits_behind: 0,
        recent: vec![],
        measured_ref: "none".into(),
        behind_origin: 0,
        ff_blocked: None,
    };
    // The hash feeds argv — accept only a plausible abbreviated git hash.
    if build_hash.len() < 6 || build_hash.len() > 40 || !build_hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Ok(unknown());
    }
    // Anchor at the checkout the launcher's own source lives in. T1742 (s830) lifted the
    // hardcoded "alpha" agent id out of here: `rebuild::launcher_source_dir` resolves it from
    // the registry (config key first, detection second), so the badge and the rebuild it feeds can
    // never disagree about WHICH checkout is being measured — and a stranger's install, which has
    // no agent called alpha, gets a badge instead of an error.
    let source_dir = crate::rebuild::launcher_source_dir(&app)?;
    let root = crate::rebuild::source_repo_root(&source_dir)
        .ok_or("launcher source dir is not inside a git checkout")?;
    // The history filter: the source dir relative to the checkout ("." when the checkout IS the launcher).
    let source_rel = source_dir
        .strip_prefix(&root)
        .ok()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| ".".to_string());
    // s835: fetch BEFORE measuring. Without it the count is taken against a local ref nothing has
    // moved — which is how a build 90 commits behind origin/master rendered a green "fresh" tick.
    let fetch_ok = fetch_origin(&root, std::time::Duration::from_secs(20));
    let branch = build_branch
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty() && *b != "?");
    let (origin_exists, local_exists) = match branch {
        Some(b) if !b.starts_with('-') && !b.contains(char::is_whitespace) => (
            ref_exists(&root, &format!("refs/remotes/origin/{b}")),
            ref_exists(&root, &format!("refs/heads/{b}")),
        ),
        _ => (false, false),
    };
    let chosen = pick_measure_ref(branch, origin_exists, local_exists, fetch_ok);
    // How far the LOCAL branch trails its remote, and whether the rebuild's `pull --ff-only` would
    // be refused — the two numbers the "update" button's outcome depends on.
    let (behind_origin, ff_blocked) = match branch {
        Some(b) if origin_exists && local_exists => {
            let behind = rev_count(&root, &format!("{b}..origin/{b}")).unwrap_or(0);
            let ahead = rev_count(&root, &format!("origin/{b}..{b}")).unwrap_or(0);
            (
                behind,
                ff_block_reason(b, behind, ahead, worktree_is_dirty(&root)),
            )
        }
        _ => (0, None),
    };
    let measured_ref = chosen.label;
    let range = format!("{build_hash}..{}", chosen.git_ref);
    let out = git_out(
        &root,
        &["log", "--oneline", "--max-count=50", &range, "--", &source_rel],
    )?;
    if !out.status.success() {
        // Unknown ref (unmerged-worktree build) — an honest "unknown", not an error banner.
        return Ok(unknown());
    }
    let lines: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|s| s.to_string())
        .collect();
    let n = lines.len() as u32;
    Ok(BuildFreshness {
        status: if n == 0 { "fresh" } else { "stale" }.into(),
        commits_behind: n,
        recent: lines.into_iter().take(8).collect(),
        measured_ref,
        behind_origin,
        ff_blocked,
    })
}

#[tauri::command]
pub(crate) async fn git_status_dir(working_dir: String) -> Result<GitStatusDir, String> {
    // s382 A6: blocking git/fs off the IPC thread (UI-freeze class — T500 sibling).
    tokio::task::spawn_blocking(move || git_status_dir_blocking(working_dir))
        .await
        .map_err(|e| format!("git_status_dir spawn_blocking join: {e}"))?
}

pub(crate) fn git_status_dir_blocking(working_dir: String) -> Result<GitStatusDir, String> {
    let dir = std::path::Path::new(&working_dir);
    let branch_out = git_out(dir, &["rev-parse", "--abbrev-ref", "HEAD"])?;
    let branch = String::from_utf8_lossy(&branch_out.stdout).trim().to_string();

    let status_out = git_out(dir, &["status", "--porcelain"])?;
    let status_text = String::from_utf8_lossy(&status_out.stdout);
    let modified = status_text
        .lines()
        .filter(|l| l.starts_with(" M") || l.starts_with("M "))
        .count();
    let added = status_text
        .lines()
        .filter(|l| l.starts_with("A ") || l.starts_with("??"))
        .count();

    let worktree_out = git_out(dir, &["rev-parse", "--git-dir"])?;
    let git_dir = String::from_utf8_lossy(&worktree_out.stdout);
    let is_worktree = git_dir.contains("worktrees");

    Ok(GitStatusDir {
        branch,
        modified,
        added,
        is_worktree,
    })
}

#[cfg(test)]
mod tests {
    use super::parse_porcelain_status;

    #[test]
    fn empty_stdout_is_clean() {
        let (branch, entries) = parse_porcelain_status("");
        assert!(branch.is_none());
        assert!(entries.is_empty());
    }

    #[test]
    fn branch_with_upstream_strips_tracking_suffix() {
        let (branch, entries) = parse_porcelain_status("## master...origin/master\n");
        assert_eq!(branch.as_deref(), Some("master"));
        assert!(entries.is_empty());
    }

    #[test]
    fn branch_without_upstream() {
        let (branch, _) = parse_porcelain_status("## feature/foo\n");
        assert_eq!(branch.as_deref(), Some("feature/foo"));
    }

    #[test]
    fn branch_detached_head() {
        let (branch, _) = parse_porcelain_status("## HEAD (no branch)\n");
        assert_eq!(branch.as_deref(), Some("HEAD (no branch)"));
    }

    #[test]
    fn ahead_behind_suffix_is_stripped_with_branch_name() {
        // `## main...origin/main [ahead 2]` → the split on "..." keeps just "main".
        let (branch, _) = parse_porcelain_status("## main...origin/main [ahead 2]\n");
        assert_eq!(branch.as_deref(), Some("main"));
    }

    #[test]
    fn staged_modified_prefers_x_side_and_marks_staged() {
        let (_, entries) = parse_porcelain_status("## main\nM  src/lib.rs\n");
        assert_eq!(entries.len(), 1);
        let e = &entries[0];
        assert_eq!(e.path, "src/lib.rs");
        assert_eq!(e.status, "M");
        assert!(e.staged);
        assert!(!e.untracked);
    }

    #[test]
    fn unstaged_modified_is_not_staged() {
        let (_, entries) = parse_porcelain_status(" M src/lib.rs\n");
        let e = &entries[0];
        assert_eq!(e.status, "M");
        assert!(!e.staged);
        assert!(!e.untracked);
    }

    #[test]
    fn untracked_file() {
        let (_, entries) = parse_porcelain_status("?? newfile.txt\n");
        let e = &entries[0];
        assert_eq!(e.status, "?");
        assert!(e.untracked);
        assert!(!e.staged);
    }

    #[test]
    fn added_file_is_staged() {
        let (_, entries) = parse_porcelain_status("A  added.rs\n");
        let e = &entries[0];
        assert_eq!(e.status, "A");
        assert!(e.staged);
        assert!(!e.untracked);
    }

    #[test]
    fn both_index_and_worktree_modified_prefers_staged_x() {
        // "MM path" — modified in both index and worktree; X side wins.
        let (_, entries) = parse_porcelain_status("MM both.rs\n");
        let e = &entries[0];
        assert_eq!(e.status, "M");
        assert!(e.staged);
    }

    #[test]
    fn rename_keeps_arrow_path() {
        // Porcelain v1 rename: "R  old -> new". We collapse status to R and keep the path text.
        let (_, entries) = parse_porcelain_status("R  old.rs -> new.rs\n");
        let e = &entries[0];
        assert_eq!(e.status, "R");
        assert_eq!(e.path, "old.rs -> new.rs");
        assert!(e.staged);
    }

    #[test]
    fn backslashes_normalized_to_forward_slash() {
        let (_, entries) = parse_porcelain_status("M  dir\\sub\\file.rs\n");
        assert_eq!(entries[0].path, "dir/sub/file.rs");
    }

    #[test]
    fn non_ascii_path_does_not_panic_and_is_preserved() {
        // Byte-slice boundary safety: a multibyte UTF-8 path must not panic at `&line[..2]`/`line[3..]`.
        let (_, entries) = parse_porcelain_status("?? chemin/île-😀.rs\n");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, "chemin/île-😀.rs");
        assert_eq!(entries[0].status, "?");
        assert!(entries[0].untracked);
    }

    #[test]
    fn lines_too_short_are_skipped() {
        // Blank / truncated lines (< 4 bytes) carry no parseable entry → dropped, not panicking.
        let (branch, entries) = parse_porcelain_status("## main\n\nx\nMM\n M a\n");
        assert_eq!(branch.as_deref(), Some("main"));
        // Only " M a" (4 bytes) survives; "", "x", "MM" are all < 4 bytes.
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, "a");
    }

    #[test]
    fn crlf_line_endings_are_handled() {
        // git on Windows can emit \r\n; str::lines() strips the trailing \r.
        let (branch, entries) = parse_porcelain_status("## main\r\n M src/a.rs\r\n");
        assert_eq!(branch.as_deref(), Some("main"));
        assert_eq!(entries[0].path, "src/a.rs");
    }

    #[test]
    fn multiple_entries_and_branch_together() {
        let stdout = "## main...origin/main\nM  a.rs\n?? b.txt\nD  c.rs\n";
        let (branch, entries) = parse_porcelain_status(stdout);
        assert_eq!(branch.as_deref(), Some("main"));
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[2].status, "D");
        assert!(entries[2].staged);
    }

    // --- s835: the freshness count is measured against the REMOTE, not a local ref nobody moved ---

    use super::{ff_block_reason, pick_measure_ref};

    #[test]
    fn the_remote_branch_is_what_gets_measured() {
        // The s835 defect, as a test: local master was 90 commits behind origin/master and the
        // badge said "fresh" because it measured `build..master`.
        let r = pick_measure_ref(Some("master"), true, true, true);
        assert_eq!(r.git_ref, "origin/master");
        assert_eq!(r.label, "origin/master");
    }

    #[test]
    fn a_failed_fetch_still_measures_the_remote_ref_but_says_it_is_stale() {
        let r = pick_measure_ref(Some("master"), true, true, false);
        assert_eq!(r.git_ref, "origin/master");
        assert!(
            r.label.contains("stale"),
            "the label admits the fetch failed: {}",
            r.label
        );
        assert!(r.label.contains("fetch"), "the label names WHY: {}", r.label);
    }

    #[test]
    fn a_branch_with_no_remote_falls_back_to_the_local_ref_and_says_so() {
        // A worktree branch that was never pushed. Measuring it locally is right; pretending it
        // was measured against origin is not.
        let r = pick_measure_ref(Some("worktree-x"), false, true, true);
        assert_eq!(r.git_ref, "worktree-x");
        assert!(r.label.contains("local only"), "{}", r.label);
    }

    #[test]
    fn a_branch_that_is_gone_falls_back_to_head_and_says_so() {
        let r = pick_measure_ref(Some("deleted-branch"), false, false, true);
        assert_eq!(r.git_ref, "HEAD");
        assert!(r.label.contains("gone"), "{}", r.label);
    }

    #[test]
    fn nothing_usable_means_head() {
        for b in [None, Some(""), Some("  "), Some("?")] {
            let r = pick_measure_ref(b, true, true, true);
            assert_eq!(r.git_ref, "HEAD", "{b:?}");
            assert!(
                r.label.starts_with("HEAD ("),
                "the reason travels with it: {}",
                r.label
            );
        }
    }

    #[test]
    fn a_ref_that_could_be_an_option_or_a_command_never_reaches_argv() {
        for b in ["--upload-pack=rm -rf /", "master; rm -rf /"] {
            assert_eq!(pick_measure_ref(Some(b), true, true, true).git_ref, "HEAD", "{b}");
        }
    }

    // --- s835: whether the rebuild's `pull --ff-only` would be refused, decided before the press ---

    #[test]
    fn a_clean_checkout_merely_behind_can_fast_forward() {
        assert_eq!(ff_block_reason("master", 90, 0, false), None);
    }

    #[test]
    fn nothing_to_pull_is_never_a_block() {
        assert_eq!(ff_block_reason("master", 0, 0, true), None);
        assert_eq!(ff_block_reason("master", 0, 3, false), None);
    }

    #[test]
    fn local_commits_origin_has_not_seen_block_the_fast_forward() {
        let msg = ff_block_reason("master", 90, 2, false).expect("diverged is a block");
        assert!(msg.contains("90"), "names how far behind: {msg}");
        assert!(msg.contains('2'), "names how far ahead: {msg}");
        assert!(msg.contains("fast-forward"), "names the refusal: {msg}");
    }

    #[test]
    fn uncommitted_changes_block_the_fast_forward_and_the_message_says_which_branch() {
        let msg = ff_block_reason("worktree-x", 5, 0, true).expect("a dirty tree is a block");
        assert!(msg.contains("worktree-x"), "{msg}");
        assert!(msg.contains("uncommitted"), "{msg}");
    }
}

#[cfg(test)]
mod b273_git_safety_tests {
    /// B273: every launcher git call starts with `-c core.fsmonitor=false`, so a downloaded repo's
    /// `.git/config` cannot run a program when the launcher polls its status.
    #[test]
    fn git_calls_turn_off_fsmonitor() {
        let cmd = crate::git_command();
        assert_eq!(cmd.get_program(), "git");
        let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(args, vec!["-c", "core.fsmonitor=false"]);
    }

    /// The fsmonitor hook a repo's config names never runs on a status poll.
    #[test]
    fn a_repo_configured_fsmonitor_does_not_run() {
        let dir = std::env::temp_dir().join(format!("b273-fsmon-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let ok = |args: &[&str]| {
            crate::git_command()
                .args(args)
                .current_dir(&dir)
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
        };
        if !ok(&["init", "-q"]) {
            return; // no git on this machine
        }
        let marker = dir.join("ran.txt");
        // A hook that would leave a marker file if git ran it.
        let hook = format!("echo x > \"{}\"", marker.to_string_lossy().replace('\\', "/"));
        assert!(ok(&["config", "core.fsmonitor", &hook]));
        std::fs::write(dir.join("a.txt"), "a").unwrap();
        let _ = crate::git_command()
            .args(["status", "--porcelain"])
            .current_dir(&dir)
            .output();
        assert!(!marker.exists(), "the repo's fsmonitor hook ran");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
