//! Git-worktree manager (s541 god-module split, C1).
//!
//! list / prune / merge worktrees + `create_worktree_for_agent` (spawn an agent into its own
//! worktree) + `compute_worktree_agent_path`. Extracted from lib.rs. Behavior preserved 1:1.

pub(crate) mod setup; // B634: a worktree's setup command (a token says it finished) and its safe cleanup

use crate::agents::load_agents_config;
use crate::ensure_external_workspace;
use crate::path::{find_repo_root_from, resolve_working_dir};

// ============================ Worktree Manager (T302c, design 2026-05-03) ============================

/// Locate repo root by walking up from cwd to find .git directory.
/// Session 122 worktree manager - the name differs from the existing `find_repo_root() -> Option<PathBuf>`
/// (line 216) so that it can return a Result for `?` propagation in the worktree commands.
/// Run `git -C <path> <args>` and return (stdout, stderr, exit_code).
/// B702: the longest a worktree command may take.
const WORKTREE_CEILING: std::time::Duration = std::time::Duration::from_secs(120);

fn git_exec(repo: &std::path::Path, args: &[&str]) -> Result<String, String> {
    // B702: a `worktree add` checks out a whole tree, so its ceiling is longer than a read's
    let out = crate::git_diff::output_bounded(crate::git_cmds::git_in_dir(repo, args), WORKTREE_CEILING)
        .map_err(|e| format!("git: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).to_string();
        return Err(format!("git {} failed: {}", args.join(" "), err));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Bug #3 fix session 213 T501: computes the spawn cwd for a worktree spawn - joins the
/// worktree root with the agent's `working_dir` field, the same behaviour as the Control Center
/// `launch_agent` (lib.rs:403 `wt_path.join(&agent_relative)`).
///
/// Empirical genesis: pre-fix `create_worktree_for_agent` returned bare worktree
/// root -> the frontend passed it as `working_dir_override` -> `spawn_session` used it
/// as-is (line 1459-1462) -> claude started in the worktree ROOT instead of the agent
/// subfolder. The user reported it as "I click ⎇ + spawn -> claude lands in the repo root,
/// NOT in projects/alpha/".
///
/// Handles both forms:
///   - relative (most common - config "projects/alpha") -> a direct join
///   - absolute (config resolved do FS path) → strip repo prefix, then join na worktree
pub fn compute_worktree_agent_path(
    worktree_root: &std::path::Path,
    repo_root: &std::path::Path,
    agent_working_dir: &str,
) -> std::path::PathBuf {
    let configured = std::path::PathBuf::from(agent_working_dir);
    if configured.is_absolute() {
        // Absolute config — extract relative do repo + join na worktree.
        match configured.strip_prefix(repo_root) {
            Ok(rel) => worktree_root.join(rel),
            Err(_) => worktree_root.to_path_buf(), // fallback — can't strip prefix
        }
    } else {
        // Relative (most common case) — direct join.
        worktree_root.join(&configured)
    }
}

/// Session 122 split-button design: create a new worktree for an agent + return its absolute path.
/// The frontend then spawns a session in it via openTab with working_dir_override.
///
/// Bug #3 fix session 213 T501: returns path INCLUDING agent's working_dir subfolder
/// (via the compute_worktree_agent_path helper). Pre-fix it returned the bare worktree root,
/// so claude started in the wrong cwd. The sister Control Center launch_agent behaves identically
/// post-fix.
///
/// Path: `<repo>/.claude/worktrees/<agent_id>-<timestamp>/<agent.working_dir>/`
/// Branch: `worktree-<agent_id>-<timestamp>` from the repo's default branch (B711, `worktree_base_ref`).
#[tauri::command]
pub async fn create_worktree_for_agent(
    app: tauri::AppHandle,
    agent_id: String,
    branch_name: Option<String>,
) -> Result<String, String> {
    // s382 A6: multiple git spawns — off the IPC thread (UI-freeze class).
    tokio::task::spawn_blocking(move || create_worktree_for_agent_blocking(app, agent_id, branch_name))
        .await
        .map_err(|e| format!("create_worktree_for_agent spawn_blocking join: {e}"))?
}

pub(crate) fn create_worktree_for_agent_blocking(
    app: tauri::AppHandle,
    agent_id: String,
    branch_name: Option<String>,
) -> Result<String, String> {
    let agents = load_agents_config(&app)?;
    let agent = agents
        .iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("unknown agent: {agent_id}"))?
        .clone();

    // External lanes (e.g. bare → ../Bare) live outside the repo — a worktree of them is
    // nonsensical and would land the session back inside the repo. Skip worktree creation:
    // resolve the external dir directly (+ ensure it exists) and return it so the session spawns
    // there.
    if std::path::Path::new(&agent.working_dir).components().next() == Some(std::path::Component::ParentDir) {
        let resolved = resolve_working_dir(&agent.working_dir);
        ensure_external_workspace(&agent.working_dir, &resolved);
        log::info!("create_worktree_for_agent: {agent_id} is an external lane — no worktree, launching in {resolved:?}");
        return Ok(resolved.to_string_lossy().to_string());
    }

    // s837 point 24 (owner smoke): "Session failed to start · repo root not found". The repo root
    // was resolved from the PROCESS cwd — which for the installed app is wherever the OS started it,
    // not the repo — so a worktree session could not start at all. The agent's own working dir is
    // the directory the worktree is FOR, so ask git about that one.
    let agent_dir = resolve_working_dir(&agent.working_dir);
    let repo = find_repo_root_from(&agent_dir)?;
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs();
    // Session 185 ROUND 2 #24: user-supplied branch name (optional). Empty/None
    // -> the auto-generated default (backward compat). Sanitize the input: trim, replace
    // whitespace/slashes/quotes with dashes, max 60 chars (git-branch-limit
    // friendly + filesystem safe).
    let final_branch_name = match branch_name.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(custom) => {
            let sanitized: String = custom
                .chars()
                .map(|c| match c {
                    'a'..='z' | 'A'..='Z' | '0'..='9' | '-' | '_' => c,
                    _ => '-',
                })
                .collect();
            let trimmed: String = sanitized.chars().take(60).collect();
            // Anti-collision: append a short timestamp suffix even for user input.
            format!("{}-{}", trimmed, timestamp % 100000)
        }
        None => format!("worktree-{}-{}", agent.id, timestamp),
    };
    let worktree_relpath = format!(".claude/worktrees/{}", final_branch_name);
    let worktree_abspath = repo.join(&worktree_relpath);

    // Ensure parent .claude/worktrees/ exists
    if let Some(parent) = worktree_abspath.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir parent: {e}"))?;
    }

    // B711: the base is the repo's own default branch (origin/HEAD, else origin/main or
    // origin/master, else the local HEAD); a fixed origin/master failed on a main-branch or
    // origin-less repo.
    let base = worktree_base_ref(&repo);
    log::info!("create_worktree_for_agent: {final_branch_name} from {base}");
    git_exec(
        &repo,
        &[
            "worktree",
            "add",
            "-b",
            &final_branch_name,
            worktree_abspath.to_str().ok_or("invalid utf-8 path")?,
            &base,
        ],
    )?;

    // Bug #3 fix session 213: join agent.working_dir subfolder na worktree root.
    // Sister Control Center launch_agent line 403 behavior.
    let agent_path = compute_worktree_agent_path(&worktree_abspath, &repo, &agent.working_dir);
    Ok(agent_path.to_string_lossy().to_string())
}

/// B711: the ref a new worktree branches from, in this order: the remote's own default
/// (`origin/HEAD`, set by a clone), `origin/main`, `origin/master`, else the local `HEAD`
/// (a repo with no origin, or one whose origin was never fetched).
pub(crate) fn pick_worktree_base(
    origin_head: Option<&str>,
    has_origin_main: bool,
    has_origin_master: bool,
) -> String {
    if let Some(h) = origin_head
        .map(str::trim)
        .filter(|h| h.starts_with("origin/") && *h != "origin/HEAD")
    {
        return h.to_string();
    }
    if has_origin_main {
        return "origin/main".into();
    }
    if has_origin_master {
        return "origin/master".into();
    }
    "HEAD".into()
}

fn worktree_base_ref(repo: &std::path::Path) -> String {
    let origin_head = git_exec(
        repo,
        &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    )
    .ok();
    let has = |r: &str| git_exec(repo, &["rev-parse", "--verify", "--quiet", r]).is_ok();
    pick_worktree_base(
        origin_head.as_deref(),
        has("refs/remotes/origin/main"),
        has("refs/remotes/origin/master"),
    )
}

#[cfg(test)]
mod tests {
    use super::compute_worktree_agent_path;
    use std::path::{Path, PathBuf};

    #[test]
    fn compute_path_relative_config_joins_directly() {
        // The common case: agent working_dir is repo-relative → join onto the worktree root
        // (Bug #3: returning the bare worktree root started claude in the wrong cwd).
        let got =
            compute_worktree_agent_path(Path::new("/wt/agent-123"), Path::new("/repo"), "projects/alpha");
        assert_eq!(got, PathBuf::from("/wt/agent-123/projects/alpha"));
    }

    // Absolute paths are platform-specific (`/x` is NOT absolute on Windows — needs a drive),
    // so build them per-OS to exercise the `configured.is_absolute()` branch on either platform.
    fn abs(rel: &str) -> String {
        if cfg!(windows) {
            format!("C:\\{}", rel.replace('/', "\\"))
        } else {
            format!("/{rel}")
        }
    }

    #[test]
    fn compute_path_absolute_config_strips_repo_prefix_then_joins() {
        let got = compute_worktree_agent_path(
            Path::new("/wt/agent-123"),
            Path::new(&abs("repo")),
            &abs("repo/projects/alpha"),
        );
        assert_eq!(got, PathBuf::from("/wt/agent-123").join("projects/alpha"));
    }

    #[test]
    fn compute_path_absolute_config_outside_repo_falls_back_to_worktree_root() {
        // Can't strip the repo prefix (path escapes the repo) → fall back to the worktree root
        // rather than producing a nonsense join.
        let got = compute_worktree_agent_path(
            Path::new("/wt/agent-123"),
            Path::new(&abs("repo")),
            &abs("somewhere/else"),
        );
        assert_eq!(got, PathBuf::from("/wt/agent-123"));
    }
}

// Moved here from lib.rs's test module (s829, architecture-audit step 1): a module's tests
// belong with the module, so its coverage is visible from the file it guards.
#[cfg(test)]
mod agent_path_tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn bug3_compute_worktree_agent_path_relative_config() {
        // Most common case: agent.working_dir = "projects/alpha" (relative).
        let worktree_root = if cfg!(windows) {
            PathBuf::from(r"D:\repo\.claude\worktrees\branch-001")
        } else {
            PathBuf::from("/repo/.claude/worktrees/branch-001")
        };
        let repo_root = if cfg!(windows) {
            PathBuf::from(r"D:\repo")
        } else {
            PathBuf::from("/repo")
        };
        let agent_working_dir = "projects/alpha";

        let resolved = compute_worktree_agent_path(&worktree_root, &repo_root, agent_working_dir);

        let expected = worktree_root.join("projects/alpha");
        assert_eq!(resolved, expected);
    }

    #[test]
    fn bug3_compute_worktree_agent_path_absolute_config() {
        // Edge case: agent.working_dir = absolute path inside repo.
        // Must strip repo prefix + join na worktree.
        let worktree_root = if cfg!(windows) {
            PathBuf::from(r"D:\repo\.claude\worktrees\branch-001")
        } else {
            PathBuf::from("/repo/.claude/worktrees/branch-001")
        };
        let repo_root = if cfg!(windows) {
            PathBuf::from(r"D:\repo")
        } else {
            PathBuf::from("/repo")
        };
        let agent_working_dir = if cfg!(windows) {
            r"D:\repo\projects\alpha"
        } else {
            "/repo/projects/alpha"
        };

        let resolved = compute_worktree_agent_path(&worktree_root, &repo_root, agent_working_dir);

        let expected = worktree_root.join(if cfg!(windows) {
            r"projects\alpha"
        } else {
            "projects/alpha"
        });
        assert_eq!(resolved, expected);
    }

    // Bug #2 fix session 213 T501 — AskUserQuestion NDJSON tool_result format.
    // Pre-fix it carried `parent_tool_use_id: null` as an extra field that is NOT in the empirical
    // jsonl format. The user empirically reported that CC "cancels the answer" - hypothesis: CC
    // rejects extraneous fields under the stream-json strict schema. Fix: drop the field, match the
    // empirical format exactly, per section 3 of the captured AskUserQuestion signature.

    #[test]
    fn bug3_compute_worktree_agent_path_absolute_outside_repo_fallback() {
        // Defensive: an absolute config path outside the repo prefix -> fall back to worktree_root.
        // (Do NOT silently leak a path outside the repo.)
        let worktree_root = if cfg!(windows) {
            PathBuf::from(r"D:\repo\.claude\worktrees\branch-001")
        } else {
            PathBuf::from("/repo/.claude/worktrees/branch-001")
        };
        let repo_root = if cfg!(windows) {
            PathBuf::from(r"D:\repo")
        } else {
            PathBuf::from("/repo")
        };
        let agent_working_dir = if cfg!(windows) {
            r"C:\Other\place"
        } else {
            "/other/place"
        };

        let resolved = compute_worktree_agent_path(&worktree_root, &repo_root, agent_working_dir);

        // Fallback: the worktree root (NO absolute leak, NO crash).
        assert_eq!(resolved, worktree_root);
    }
    // B711: the base follows the repo, never a fixed origin/master.
    #[test]
    fn b711_pick_base_prefers_origin_head_then_main_master_then_local_head() {
        use super::pick_worktree_base as pick;
        assert_eq!(
            pick(
                Some(
                    "origin/develop
"
                ),
                true,
                true
            ),
            "origin/develop"
        );
        assert_eq!(pick(Some("origin/HEAD"), true, false), "origin/main");
        assert_eq!(pick(None, true, true), "origin/main");
        assert_eq!(pick(None, false, true), "origin/master");
        assert_eq!(pick(None, false, false), "HEAD");
    }

    /// A real repo: one on `main` with no origin, then a clone (origin/HEAD -> origin/main).
    #[test]
    fn b711_base_ref_on_real_repos() {
        let root = std::env::temp_dir().join(format!("mizar-b711-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let src = root.join("src");
        std::fs::create_dir_all(&src).unwrap();
        // through Mizar's runner, bounded (B702); the clone may read the repository beside it
        let git = |dir: &std::path::Path, args: &[&str]| {
            let mut cmd = crate::git_cmds::git_in_dir(dir, args);
            cmd.env("GIT_ALLOW_PROTOCOL", "file");
            let out = crate::git_diff::output_bounded(cmd, super::WORKTREE_CEILING).unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        };
        git(&src, &["init", "-q", "-b", "main"]);
        std::fs::write(src.join("a.txt"), "a").unwrap();
        git(&src, &["add", "."]);
        git(
            &src,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "-q",
                "-m",
                "a",
            ],
        );
        assert_eq!(
            super::worktree_base_ref(&src),
            "HEAD",
            "an origin-less repo branches from its own HEAD"
        );
        git(&root, &["clone", "-q", "src", "clone"]);
        let clone = root.join("clone");
        assert_eq!(
            super::worktree_base_ref(&clone),
            "origin/main",
            "a clone of a main repo"
        );
        // and the worktree command itself succeeds on that base (it failed on origin/master)
        let wt = clone.join(".claude/worktrees/b711");
        let base = super::worktree_base_ref(&clone);
        super::git_exec(
            &clone,
            &["worktree", "add", "-b", "b711", wt.to_str().unwrap(), &base],
        )
        .unwrap();
        assert!(wt.join("a.txt").exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
