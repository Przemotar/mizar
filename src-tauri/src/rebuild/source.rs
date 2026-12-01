//! Which checkout the launcher is rebuilt from, its branch and commit, the pull before a build, and where the artifact lands.
//! B83: split out of `rebuild.rs`; every item is re-exported from `crate::rebuild`.

use super::*;

/// One registry agent, reduced to what picking the launcher's source checkout needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SourceCandidate {
    pub id: String,
    /// Does the working dir hold the launcher's source (`launcher_dir_under`)? The caller probes
    /// the filesystem; the decision below stays pure.
    pub has_launcher_source: bool,
}

/// Which agent's checkout is the launcher built from?
///
/// This replaces a hardcoded `"alpha"` that sat in `build_freshness` and in `self_update::plan`
/// (ops build rule 11: no harness paths, no harness identity, in the launcher — a stranger's
/// install has no agent called alpha, so both features simply errored out for them).
///
/// Order: the explicit config key (`launcher.source_agent` in `agents-config.yaml`) wins and its
/// absence from the registry is an ERROR rather than a silent fallback — a typo there must not
/// quietly rebuild somebody else's checkout. Otherwise the launcher's own source is DETECTED: the
/// one agent whose working dir actually holds the launcher's source.
pub(crate) fn pick_source_agent(
    candidates: &[SourceCandidate],
    configured: Option<&str>,
) -> Result<String, String> {
    if let Some(want) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        return match candidates.iter().find(|c| c.id == want) {
            Some(c) => Ok(c.id.clone()),
            None => Err(format!(
                "launcher.source_agent = \"{want}\" is not an agent in the registry \
                 (known: {}). Fix the key in agents-config.yaml or remove it to auto-detect.",
                candidates
                    .iter()
                    .map(|c| c.id.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            )),
        };
    }
    let mut found = candidates.iter().filter(|c| c.has_launcher_source);
    match found.next() {
        Some(first) => {
            if found.next().is_some() {
                // Two checkouts carry the source (the usual case: a worktree next to master).
                // Registry order decides, and we say so rather than pretending it was unambiguous.
                log::warn!(
                    "rebuild: more than one agent checkout holds the launcher source — \
                     taking the first in registry order ({}). Set launcher.source_agent in \
                     agents-config.yaml to pin it.",
                    first.id
                );
            }
            Ok(first.id.clone())
        }
        None => Err(
            "no agent checkout in the registry holds the launcher source, so the \
                     launcher's own source cannot be located. Set launcher.source_agent in \
                     agents-config.yaml to the agent that holds it."
                .into(),
        ),
    }
}

// ---------------------------------------------------------------------------
// Pure core — the install plan
// ---------------------------------------------------------------------------

/// Read `launcher.source_agent` out of the same `agents-config.yaml` the agent list comes from.
/// A parse failure is a warning, not an error: the key is optional and auto-detection is the
/// default, so a malformed overlay must not take the rebuild feature down with it.
pub(super) fn configured_source_agent(app: &tauri::AppHandle) -> Option<String> {
    #[derive(serde::Deserialize)]
    struct LauncherSection {
        source_agent: Option<String>,
    }
    #[derive(serde::Deserialize)]
    struct Overlay {
        launcher: Option<LauncherSection>,
    }
    for path in crate::agents::app_config_candidates(app) {
        if !path.exists() {
            continue;
        }
        let body = std::fs::read_to_string(&path).ok()?;
        return match serde_yaml::from_str::<Overlay>(&body) {
            Ok(o) => o.launcher.and_then(|l| l.source_agent),
            Err(e) => {
                log::warn!("rebuild: launcher.source_agent unreadable in {path:?}: {e}");
                None
            }
        };
    }
    None
}

/// Where the launcher's source sits under a checkout: the checkout itself (a clone of the launcher
/// on its own) or `<checkout>/tools/claude-launcher` (the launcher vendored into a larger repo).
/// Recognised by `src-tauri/tauri.conf.json` plus a `package.json` named `claude-launcher`, so
/// some other Tauri project in an agent's folder is never mistaken for it.
/// The package names the launcher's checkout has carried: `mizar` since 2026-11-27 (fd9d0bc7), the
/// old `claude-launcher` for checkouts not yet past that commit. The rename left only the old name here,
/// so from 27.11 no checkout was found: reports went to app data and Update had no source (B719).
const LAUNCHER_PACKAGE_NAMES: [&str; 2] = ["mizar", "claude-launcher"];

/// B696 (security review 27.11, review 2 #10): a folder that merely LOOKS like the launcher's source
/// (a package named mizar or claude-launcher beside a src-tauri/tauri.conf.json - anyone's repository
/// can) is the rebuild source only when the running binary sits inside it (its build output,
/// `<checkout>/src-tauri/target/...`). Otherwise Update would build and start a stranger's code, and
/// a public install (from an installer) never auto-detects a source at all; launcher.source_agent
/// still names one explicitly. Pure.
pub(crate) fn built_from(exe: &Path, source_dir: &Path) -> bool {
    let canon = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    exe.starts_with(source_dir) || canon(exe).starts_with(canon(source_dir))
}

/// Where the source sits under a project: the project itself (a clone), `tools/claude-launcher` (a
/// vendored copy), or `mizar/` (the maintainer's notes beside a clone of this repository in it).
pub(crate) fn launcher_dir_under(root: &Path) -> Option<PathBuf> {
    [root.to_path_buf(), root.join("tools").join("claude-launcher"), root.join("mizar")]
        .into_iter()
        .find(|dir| {
            dir.join("src-tauri").join("tauri.conf.json").is_file()
                && std::fs::read_to_string(dir.join("package.json"))
                    .ok()
                    .and_then(|p| serde_json::from_str::<serde_json::Value>(&p).ok())
                    .and_then(|v| v["name"].as_str().map(|n| LAUNCHER_PACKAGE_NAMES.contains(&n)))
                    .unwrap_or(false)
        })
}

/// The git checkout a source dir belongs to: the nearest ancestor (itself included) with a `.git`
/// entry - a directory in a normal clone, a file in a worktree.
pub(crate) fn source_repo_root(source_dir: &Path) -> Option<PathBuf> {
    source_dir
        .ancestors()
        .find(|d| d.join(".git").exists())
        .map(Path::to_path_buf)
}

/// The launcher's source dir - the dir every build command runs in, and the dir `build_freshness`
/// measures git history against. ONE resolver for both, so the staleness badge and the rebuild can
/// never disagree about which checkout they are talking about.
pub(crate) fn launcher_source_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let agents = crate::agents::load_agents_config(app)?;
    let candidates: Vec<SourceCandidate> = agents
        .iter()
        .map(|a| {
            let root = crate::path::resolve_working_dir(&a.working_dir);
            SourceCandidate {
                id: a.id.clone(),
                // B696: auto-detected only when this running copy was built from that checkout
                has_launcher_source: launcher_dir_under(&root)
                    .is_some_and(|src| std::env::current_exe().is_ok_and(|exe| built_from(&exe, &src))),
            }
        })
        .collect();
    let id = pick_source_agent(&candidates, configured_source_agent(app).as_deref())?;
    let agent = agents
        .iter()
        .find(|a| a.id == id)
        .ok_or_else(|| format!("agent {id} vanished between resolve and lookup"))?;
    let root = crate::path::resolve_working_dir(&agent.working_dir);
    launcher_dir_under(&root).ok_or_else(|| format!("{} no longer holds the launcher source", root.display()))
}

/// Where the build writes. macOS produces a `.app` bundle named after `productName`; the other
/// two produce the bare binary.
///
/// B139: the name comes from the CHECKOUT's `tauri.conf.json`, not from the running binary. After
/// the rename to Coorbit (B114) a 0.1.46 copy looked for `Claude Launcher.app`, found itself (it ran
/// from the build output), called the update "already in place" and relaunched the old version,
/// while the fresh `Mizar.app` sat next to it. The running name is only the fallback.
pub(super) fn artifact_path(app: &tauri::AppHandle, source_dir: &Path, os: Os) -> PathBuf {
    let release = source_dir.join("src-tauri").join("target").join("release");
    match os {
        Os::Mac => {
            let conf = std::fs::read_to_string(source_dir.join("src-tauri").join("tauri.conf.json"));
            let name = conf
                .ok()
                .and_then(|c| product_name(&c))
                .unwrap_or_else(|| app.package_info().name.clone());
            release.join("bundle").join("macos").join(format!("{name}.app"))
        }
        Os::Windows => release.join("claude-launcher.exe"),
        Os::Linux => release.join("claude-launcher"),
    }
}

/// `productName` from a `tauri.conf.json` text; `None` when absent, empty or not a file name.
pub(crate) fn product_name(conf: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(conf).ok()?;
    let name = v.get("productName")?.as_str()?.trim();
    (!name.is_empty() && !name.contains(['/', '\\'])).then(|| name.to_string())
}

/// `<branch>@<short-sha>` of the checkout we are about to build — the honest answer to "what am I
/// getting?". Deliberately NOT a gate: the user asked for "build whatever my files say now", so a
/// worktree branch is fine; it just has to be visible.
pub(super) fn source_ref(dir: &Path) -> String {
    let run = |args: &[&str]| {
        // B702: bounded like every local git read
        crate::git_cmds::git_out(dir, args)
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
    };
    match (
        run(&["rev-parse", "--abbrev-ref", "HEAD"]),
        run(&["rev-parse", "--short", "HEAD"]),
    ) {
        (Some(b), Some(s)) => format!("{b}@{s}"),
        _ => "unknown ref".into(),
    }
}

/// s835: what a refused fast-forward reads like in the rebuild log. Pure, so the sentence the
/// operator has to act on is a test rather than a hope.
///
/// The scar: the rebuild built the checkout AS IT SAT. On the owner's machine that checkout was 90
/// commits behind origin, so "update the launcher" produced a launcher without the last 90 commits'
/// worth of launcher code — and nothing in the log said so.
pub(crate) fn pull_refusal_message(branch: &str, behind: u32, git_message: &str) -> String {
    let git_message = git_message.trim();
    let tail = if git_message.is_empty() {
        "git gave no reason".to_string()
    } else {
        git_message.to_string()
    };
    format!("local {branch} is {behind} commit(s) behind origin and cannot fast-forward: {tail}")
}

/// B702: the longest a `git pull --ff-only` before a rebuild may take.
const PULL_CEILING: std::time::Duration = std::time::Duration::from_secs(300);

/// Which branch the repo root is on, or `None` for a detached HEAD (which cannot be pulled).
pub(super) fn current_branch(root: &Path) -> Option<String> {
    let out = crate::git_cmds::git_out(root, &["rev-parse", "--abbrev-ref", "HEAD"]).ok()?;
    if !out.status.success() {
        return None;
    }
    let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if name.is_empty() || name == "HEAD" {
        None
    } else {
        Some(name)
    }
}

/// s835: bring the checkout up to date BEFORE building it, and refuse to build when it cannot be.
///
/// Only `--ff-only`: nothing is reset, nothing is merged, nothing is deleted (fences ⑥). A refusal
/// is a FAILED rebuild carrying the reason, not a silent build of stale sources.
pub(super) fn pull_before_build(root: &Path, on: &Reporter, log: &mut std::fs::File) -> Result<(), String> {
    use std::io::Write;
    let Some(branch) = current_branch(root) else {
        return Err(
            "the checkout is on a detached HEAD, so it cannot be fast-forwarded to origin — \
                    check out a branch before rebuilding (nothing was built; nothing was changed)"
                .to_string(),
        );
    };
    let pretty = format!("git pull --ff-only origin {branch}");
    let _ = writeln!(log, "\n$ {pretty} (in {})", root.display());
    let _ = on.send(RebuildEvent::Step { name: pretty.clone() });

    let mut cmd = crate::git_command();
    cmd.args(["pull", "--ff-only", "origin", &branch])
        .current_dir(root);
    augment_path(&mut cmd);
    // B702: a pull talks to the network; a dead remote must not hang the rebuild for ever
    let out = crate::git_diff::output_bounded(cmd, PULL_CEILING).map_err(|e| format!("`{pretty}`: {e}"))?;

    let mut text = String::from_utf8_lossy(&out.stdout).to_string();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    for line in text.lines() {
        let _ = on.send(RebuildEvent::Line {
            text: line.to_string(),
        });
        let _ = writeln!(log, "{line}");
    }
    let _ = writeln!(log, "[exit {}]", out.status.code().unwrap_or(-1));
    if out.status.success() {
        return Ok(());
    }
    let behind = crate::git_cmds::rev_count(root, &format!("{branch}..origin/{branch}")).unwrap_or(0);
    let msg = pull_refusal_message(&branch, behind, &text);
    let _ = on.send(RebuildEvent::Line { text: msg.clone() });
    let _ = writeln!(log, "{msg}");
    Err(msg)
}
