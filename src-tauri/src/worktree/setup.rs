//! B634 (T3 plan K14, part of B432): a worktree's setup command and its cleanup.
//!
//! The command (install deps, copy `.env`, ...) is kept in Mizar's per-project settings, never in a
//! repo file (projects never depend on Mizar). It runs in the new worktree, through the shell a
//! terminal there would use, with its output streamed to the pane that waits for it. "Done" is a
//! line with a random token the command cannot know in advance (printed by Mizar AFTER the command,
//! with its exit status), so the command's own output can never fake a finished setup, and a
//! command that ends the shell early (`exit`, `exec`) reads as "did not finish".
//!
//! Cleanup MEASURED on git 2.47 (Windows, a scratch repo): `git worktree remove` without --force
//! removes a worktree whose only extra files are ignored ones (node_modules, .env) and refuses one
//! with untracked or modified files (exit 128); its branch then goes with `git branch -d`, which
//! refuses a branch not merged anywhere (the commits stay). Nothing here ever forces.

use serde::Serialize;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::Emitter;

const SETUP_LIMIT: Duration = Duration::from_secs(20 * 60);
pub(crate) const SETUP_EVENT: &str = "worktree-setup-line";
const TOKEN_PREFIX: &str = "MIZAR-SETUP-DONE";

/// The script the shell runs: his command, then Mizar's own line with the token and the status of
/// the command's last line.
pub(crate) fn setup_script(command: &str, token: &str) -> String {
    format!("{command}\nprintf '\\n{TOKEN_PREFIX} %s %s\\n' '{token}' \"$?\"\n")
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum SetupOutcome {
    /// the token line came with status 0
    Done,
    /// the token line came with another status
    Failed { code: i32 },
    /// no token line: the shell ended before Mizar's line (an `exit`, a crash) or never ran
    NotFinished,
}

/// Read the outcome from the output: only a whole line `MIZAR-SETUP-DONE <token> <status>` with
/// THIS run's token counts; anything the command printed itself (an old token, a fake line) does not.
pub(crate) fn setup_outcome(output: &str, token: &str) -> SetupOutcome {
    for line in output.lines().rev() {
        let mut parts = line.trim().split(' ');
        if parts.next() != Some(TOKEN_PREFIX) || parts.next() != Some(token) {
            continue;
        }
        let Some(code) = parts.next().and_then(|c| c.parse::<i32>().ok()) else {
            continue;
        };
        if parts.next().is_some() {
            continue;
        }
        return if code == 0 {
            SetupOutcome::Done
        } else {
            SetupOutcome::Failed { code }
        };
    }
    SetupOutcome::NotFinished
}

/// The shell a terminal in the worktree would use: Git Bash on Windows (the one Claude Code itself
/// needs: `CLAUDE_CODE_GIT_BASH_PATH`, else Git for Windows' own), the login shell elsewhere.
fn setup_shell() -> Result<(PathBuf, Vec<String>), String> {
    #[cfg(windows)]
    {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(p) = std::env::var("CLAUDE_CODE_GIT_BASH_PATH") {
            candidates.push(PathBuf::from(p));
        }
        for base in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            if let Ok(root) = std::env::var(base) {
                let root = PathBuf::from(root);
                candidates.push(root.join("Git").join("bin").join("bash.exe"));
                candidates.push(root.join("Programs").join("Git").join("bin").join("bash.exe"));
            }
        }
        let bash = candidates
            .into_iter()
            .find(|p| p.is_file())
            .ok_or("Git Bash was not found (Claude Code's CLAUDE_CODE_GIT_BASH_PATH, or Git for Windows)")?;
        Ok((bash, vec!["-l".into(), "-c".into()]))
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| Path::new(s).is_file())
            .unwrap_or_else(|| "/bin/sh".into());
        Ok((PathBuf::from(shell), vec!["-l".into(), "-c".into()]))
    }
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct SetupResult {
    pub outcome: SetupOutcome,
    /// the last lines of output (the token line left out)
    pub tail: Vec<String>,
}

#[derive(Clone, Serialize)]
struct SetupLine<'a> {
    run_id: &'a str,
    line: &'a str,
}

fn run_setup_blocking(
    app: tauri::AppHandle,
    dir: String,
    command: String,
    run_id: String,
) -> Result<SetupResult, String> {
    let dir = PathBuf::from(dir);
    if !dir.is_dir() {
        return Err(format!("the worktree folder is not there: {}", dir.display()));
    }
    let token = uuid::Uuid::new_v4().simple().to_string();
    let (shell, args) = setup_shell()?;
    let mut cmd = crate::silent_command(&shell.to_string_lossy());
    cmd.args(&args)
        .arg(setup_script(&command, &token))
        .current_dir(&dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    crate::sessions::spawn_plan::scrub_child_env(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("could not start the setup shell: {e}"))?;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let mut readers = Vec::new();
    if let Some(out) = child.stdout.take() {
        let tx = tx.clone();
        readers.push(std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let _ = tx.send(line);
            }
        }));
    }
    if let Some(err) = child.stderr.take() {
        let tx = tx.clone();
        readers.push(std::thread::spawn(move || {
            for line in BufReader::new(err).lines().map_while(Result::ok) {
                let _ = tx.send(line);
            }
        }));
    }
    drop(tx);
    let started = std::time::Instant::now();
    let mut output = String::new();
    loop {
        match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(line) => {
                if !line.starts_with(TOKEN_PREFIX) {
                    let _ = app.emit(
                        SETUP_EVENT,
                        SetupLine {
                            run_id: &run_id,
                            line: &line,
                        },
                    );
                }
                output.push_str(&line);
                output.push('\n');
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if started.elapsed() > SETUP_LIMIT {
                    let _ = child.kill();
                    output.push_str("(Mizar stopped the setup after 20 minutes)\n");
                    break;
                }
            }
        }
    }
    let _ = child.wait();
    for r in readers {
        let _ = r.join();
    }
    let outcome = setup_outcome(&output, &token);
    let lines: Vec<String> = output
        .lines()
        .filter(|l| !l.starts_with(TOKEN_PREFIX) && !l.trim().is_empty())
        .map(str::to_string)
        .collect();
    let tail = lines[lines.len().saturating_sub(12)..].to_vec();
    Ok(SetupResult { outcome, tail })
}

/// Run his setup command in the new worktree; each line of output goes out as `worktree-setup-line`.
#[tauri::command]
pub(crate) async fn run_worktree_setup(
    app: tauri::AppHandle,
    dir: String,
    command: String,
    run_id: String,
) -> Result<SetupResult, String> {
    tauri::async_runtime::spawn_blocking(move || run_setup_blocking(app, dir, command, run_id))
        .await
        .map_err(|e| format!("the setup did not finish: {e}"))?
}

/// The worktree root of a folder Mizar created one in: `<repo>/.claude/worktrees/<name>[/<sub>]`.
pub(crate) fn mizar_worktree_root(dir: &Path) -> Option<PathBuf> {
    let mut cur = Some(dir);
    while let Some(p) = cur {
        let parent = p.parent()?;
        if parent.file_name()?.to_str()? == "worktrees"
            && parent.parent()?.file_name()?.to_str()? == ".claude"
        {
            return Some(p.to_path_buf());
        }
        cur = Some(parent);
    }
    None
}

/// The branch checked out in `root`, from `git worktree list --porcelain` of its main repo.
pub(crate) fn branch_of(porcelain: &str, root: &Path) -> Option<String> {
    let norm = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let want = norm(&root.to_string_lossy());
    let mut current: Option<String> = None;
    for line in porcelain.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            current = Some(norm(p));
        } else if let Some(b) = line.strip_prefix("branch refs/heads/") {
            if current.as_deref() == Some(want.as_str()) {
                return Some(b.to_string());
            }
        }
    }
    None
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct CleanupResult {
    pub removed: bool,
    pub branch_deleted: bool,
    /// why something stayed, in git's own words (first line)
    pub kept_because: Option<String>,
}

fn git_in(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = crate::git_cmds::git_in_dir(dir, args)
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        Err(err
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .unwrap_or("git refused")
            .to_string())
    }
}

fn cleanup_blocking(dir: String) -> Result<CleanupResult, String> {
    let root = mizar_worktree_root(Path::new(&dir))
        .ok_or("not a worktree Mizar created (.claude/worktrees/<name>)")?;
    let repo = root
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
        .ok_or("no repository above the worktree")?
        .to_path_buf();
    let list = git_in(&repo, &["worktree", "list", "--porcelain"])?;
    let branch = branch_of(&list, &root);
    if let Err(why) = git_in(&repo, &["worktree", "remove", &root.to_string_lossy()]) {
        return Ok(CleanupResult {
            removed: false,
            branch_deleted: false,
            kept_because: Some(why),
        });
    }
    let Some(branch) = branch else {
        return Ok(CleanupResult {
            removed: true,
            branch_deleted: false,
            kept_because: None,
        });
    };
    match git_in(&repo, &["branch", "-d", &branch]) {
        Ok(_) => Ok(CleanupResult {
            removed: true,
            branch_deleted: true,
            kept_because: None,
        }),
        Err(why) => Ok(CleanupResult {
            removed: true,
            branch_deleted: false,
            kept_because: Some(why),
        }),
    }
}

/// Remove the worktree a session ended in, only as far as git allows without force: the folder
/// when nothing in it is uncommitted, its branch when merged.
#[tauri::command]
pub(crate) async fn cleanup_worktree(dir: String) -> Result<CleanupResult, String> {
    tauri::async_runtime::spawn_blocking(move || cleanup_blocking(dir))
        .await
        .map_err(|e| format!("the cleanup did not finish: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// B634: only this run's token, on a line of its own, finishes the setup; output that prints
    /// "done" or an old token never does, and no token line means it did not finish.
    #[test]
    fn b634_the_token_line_alone_says_the_setup_finished() {
        let t = "3f9c2a";
        assert_eq!(
            setup_outcome("installing\nadded 120 packages\n\nMIZAR-SETUP-DONE 3f9c2a 0\n", t),
            SetupOutcome::Done
        );
        assert_eq!(
            setup_outcome("npm ERR! code 1\nMIZAR-SETUP-DONE 3f9c2a 1\n", t),
            SetupOutcome::Failed { code: 1 }
        );
        // the command printing a finished line itself: another token, or none
        assert_eq!(
            setup_outcome("MIZAR-SETUP-DONE 000000 0\n", t),
            SetupOutcome::NotFinished
        );
        assert_eq!(
            setup_outcome("done\nMIZAR-SETUP-DONE\nsetup complete 0\n", t),
            SetupOutcome::NotFinished
        );
        // a line that only contains the token (an echo of the script) is not the line
        assert_eq!(
            setup_outcome("+ printf 'MIZAR-SETUP-DONE 3f9c2a 0 extra'\n", t),
            SetupOutcome::NotFinished
        );
        assert_eq!(
            setup_outcome("MIZAR-SETUP-DONE 3f9c2a 0 trailing\n", t),
            SetupOutcome::NotFinished
        );
        assert_eq!(setup_outcome("", t), SetupOutcome::NotFinished);
    }

    #[test]
    fn b634_the_script_runs_his_command_then_prints_the_token_with_its_status() {
        let s = setup_script("pnpm install && cp ../.env .env", "abc");
        assert_eq!(
            s,
            "pnpm install && cp ../.env .env\nprintf '\\nMIZAR-SETUP-DONE %s %s\\n' 'abc' \"$?\"\n"
        );
    }

    #[test]
    fn b634_a_worktree_root_is_the_folder_under_claude_worktrees() {
        let base = PathBuf::from("/mock/alpha/.claude/worktrees/worktree-alpha-1");
        assert_eq!(
            mizar_worktree_root(&base.join("projects").join("alpha")),
            Some(base.clone())
        );
        assert_eq!(mizar_worktree_root(&base), Some(base));
        assert_eq!(mizar_worktree_root(Path::new("/mock/alpha/src")), None);
        assert_eq!(mizar_worktree_root(Path::new("/mock/worktrees/x")), None);
    }

    #[test]
    fn b634_the_branch_is_read_from_git_worktree_list() {
        let porcelain = "worktree C:/mock/r\nHEAD 1a6c\nbranch refs/heads/main\n\nworktree C:/mock/r/.claude/worktrees/wt2\nHEAD 1a6c\nbranch refs/heads/wt2\n";
        assert_eq!(
            branch_of(porcelain, Path::new("C:\\mock\\r\\.claude\\worktrees\\wt2")),
            Some("wt2".into())
        );
        assert_eq!(
            branch_of(porcelain, Path::new("C:/mock/r/.claude/worktrees/none")),
            None
        );
    }

    /// The real shell, a scratch folder: a command that fails, one that ends the shell early, and
    /// one whose output claims it is done.
    #[test]
    fn b634_through_the_real_shell() {
        if setup_shell().is_err() {
            return; // no Git Bash on this machine: nothing to run the command in
        }
        let dir = std::env::temp_dir().join(format!("b634-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let run = |command: &str| {
            let token = uuid::Uuid::new_v4().simple().to_string();
            let (shell, args) = setup_shell().unwrap();
            let out = crate::silent_command(&shell.to_string_lossy())
                .args(&args)
                .arg(setup_script(command, &token))
                .current_dir(&dir)
                .output()
                .unwrap();
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            setup_outcome(&text, &token)
        };
        assert_eq!(run("echo hello > made.txt"), SetupOutcome::Done);
        assert!(dir.join("made.txt").is_file());
        assert_eq!(run("false"), SetupOutcome::Failed { code: 1 });
        assert_eq!(
            run("echo MIZAR-SETUP-DONE fake 0; exit 0"),
            SetupOutcome::NotFinished
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
