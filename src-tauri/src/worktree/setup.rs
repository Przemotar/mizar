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

/// B757: after the shell exits, how long the last lines may take to arrive. A process the command
/// left in the background (`npm run dev &`) can hold the pipes open for ever, so their end is not
/// waited for.
const EXIT_GRACE: Duration = Duration::from_millis(1000);

/// B758: one pipe's lines, decoded lossily: a line that is not UTF-8 (a code-page message of a
/// Windows tool) never ends the reading, so the token line after it still arrives.
fn read_lines_lossy<R: std::io::Read + Send + 'static>(r: R, tx: std::sync::mpsc::Sender<String>) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(r);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&buf)
                        .trim_end_matches(['\n', '\r'])
                        .to_string();
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            }
        }
    });
}

/// Stop the setup shell and what it started (Windows: the whole process tree).
fn kill_setup(child: &mut std::process::Child) {
    #[cfg(windows)]
    {
        let _ = crate::silent_command("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .output();
    }
    let _ = child.kill();
}

/// The setup's output, every line but the token line handed to `on_line` as it comes. It ends when
/// the pipes close, when the shell has exited and EXIT_GRACE has passed (B757: a background process
/// may keep the pipes open), or at `limit`, checked on every turn (B757: steady output never let
/// the old check run), when the shell and its children are stopped. The reader threads are left to
/// end on their own: a pipe a background process holds may never close.
pub(crate) fn collect_setup_output(
    child: &mut std::process::Child,
    limit: Duration,
    mut on_line: impl FnMut(&str),
) -> String {
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    if let Some(out) = child.stdout.take() {
        read_lines_lossy(out, tx.clone());
    }
    if let Some(err) = child.stderr.take() {
        read_lines_lossy(err, tx.clone());
    }
    drop(tx);
    let started = std::time::Instant::now();
    let mut exited_at: Option<std::time::Instant> = None;
    let mut output = String::new();
    loop {
        if started.elapsed() > limit {
            kill_setup(child);
            output.push_str(&format!(
                "(Mizar stopped the setup after {} minutes)\n",
                limit.as_secs() / 60
            ));
            break;
        }
        if exited_at.is_none() && matches!(child.try_wait(), Ok(Some(_))) {
            exited_at = Some(std::time::Instant::now());
        }
        if exited_at.is_some_and(|t| t.elapsed() > EXIT_GRACE) {
            drain_rest(&rx, DRAIN_MAX, &mut output, &mut on_line);
            break;
        }
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(line) => take_line(&line, &mut output, &mut on_line),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    let _ = child.wait();
    output
}

/// B823: how long the lines left after EXIT_GRACE are taken at most (a slow `on_line` hands on
/// thousands in a few seconds; a background process writing for good is cut here).
const DRAIN_MAX: Duration = Duration::from_secs(10);

/// B823: the lines already read are the shell's own (the token line is its last); a slow `on_line` can
/// leave many in the channel, so they are taken before the end - until the channel is quiet for 100 ms,
/// at most `max` (a background process the setup started may keep writing for good). Past `max` the
/// lines already read are still kept, but no longer handed on: the token line may be among them.
fn drain_rest(
    rx: &std::sync::mpsc::Receiver<String>,
    max: Duration,
    output: &mut String,
    on_line: &mut impl FnMut(&str),
) {
    let until = std::time::Instant::now() + max;
    while std::time::Instant::now() < until {
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(line) => take_line(&line, output, on_line),
            Err(_) => return,
        }
    }
    let until = std::time::Instant::now() + EXIT_GRACE;
    while std::time::Instant::now() < until {
        match rx.try_recv() {
            Ok(line) => take_line(&line, output, &mut |_| {}),
            Err(_) => return,
        }
    }
}

/// One line of the setup's output: kept, and handed to `on_line` unless it is the token line.
fn take_line(line: &str, output: &mut String, on_line: &mut impl FnMut(&str)) {
    if !line.starts_with(TOKEN_PREFIX) {
        on_line(line);
    }
    output.push_str(line);
    output.push('\n');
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
    let output = collect_setup_output(&mut child, SETUP_LIMIT, |line| {
        let _ = app.emit(
            SETUP_EVENT,
            SetupLine {
                run_id: &run_id,
                line,
            },
        );
    });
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

    /// B757 / B758 through the real shell: the token reached and the setup over in seconds.
    fn run_collected(command: &str, limit: Duration) -> (SetupOutcome, Duration) {
        run_collected_with(command, limit, |_| {})
    }

    fn run_collected_with(
        command: &str,
        limit: Duration,
        on_line: impl FnMut(&str),
    ) -> (SetupOutcome, Duration) {
        let dir = std::env::temp_dir().join(format!("b757-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let token = uuid::Uuid::new_v4().simple().to_string();
        let (shell, args) = setup_shell().unwrap();
        let mut child = crate::silent_command(&shell.to_string_lossy())
            .args(&args)
            .arg(setup_script(command, &token))
            .current_dir(&dir)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let t0 = std::time::Instant::now();
        let out = collect_setup_output(&mut child, limit, on_line);
        let took = t0.elapsed();
        let _ = std::fs::remove_dir_all(&dir);
        (setup_outcome(&out, &token), took)
    }

    #[test]
    fn b757_a_process_left_in_the_background_does_not_hold_the_setup() {
        if setup_shell().is_err() {
            return;
        }
        // timed from the command's own line: a login shell alone took 12 to 16 s to start on a busy PC
        let mut ready = None;
        let (outcome, _) = run_collected_with("sleep 60 &\necho ready", Duration::from_secs(120), |l| {
            if l == "ready" {
                ready = Some(std::time::Instant::now());
            }
        });
        assert_eq!(outcome, SetupOutcome::Done);
        let held = ready.expect("the command ran").elapsed();
        assert!(
            held < Duration::from_secs(30),
            "held for {held:?} after the command's last line"
        );
    }

    #[test]
    fn b757_steady_output_still_meets_the_limit() {
        if setup_shell().is_err() {
            return;
        }
        let (outcome, took) = run_collected("while true; do echo x; done", Duration::from_secs(3));
        assert_eq!(outcome, SetupOutcome::NotFinished);
        // before the fix it never ended; stopping the shell's tree takes a while on a busy PC
        assert!(took < Duration::from_secs(60), "took {took:?}");
    }

    #[test]
    fn b758_a_line_that_is_not_utf8_does_not_lose_the_token() {
        if setup_shell().is_err() {
            return;
        }
        let (outcome, _) = run_collected(r"printf 'B\263\352d\n'", Duration::from_secs(60));
        assert_eq!(outcome, SetupOutcome::Done);
    }

    /// B823: heavy output and a slow `on_line` (each line goes to the pane): the shell has exited
    /// long before its lines are handed on, and the token line, the last one, still counts
    #[test]
    fn b823_the_token_line_left_in_the_channel_after_the_exit_still_counts() {
        if setup_shell().is_err() {
            return;
        }
        let mut seen = 0usize;
        let (outcome, took) = run_collected_with(
            "i=0; while [ $i -lt 2500 ]; do echo line $i; i=$((i+1)); done",
            Duration::from_secs(120),
            |_| {
                seen += 1;
                std::thread::sleep(Duration::from_millis(1));
            },
        );
        assert_eq!(outcome, SetupOutcome::Done, "took {took:?}");
        // on a machine too slow for DRAIN_MAX the rest is kept but no longer handed on
        assert!(
            seen >= 2500 || took > DRAIN_MAX,
            "{seen} lines handed on in {took:?}"
        );
    }

    /// The first run on GitHub's macOS (24.12): a pane slower than DRAIN_MAX left the token line in the
    /// channel, and a setup that had succeeded read as not finished
    #[test]
    fn a_pane_slower_than_the_drain_does_not_lose_the_token() {
        let (tx, rx) = std::sync::mpsc::channel();
        for i in 0..200 {
            tx.send(format!("line {i}")).unwrap();
        }
        tx.send(format!("{TOKEN_PREFIX} abc 0")).unwrap();
        let mut output = String::new();
        drain_rest(&rx, Duration::from_millis(50), &mut output, &mut |_| {
            std::thread::sleep(Duration::from_millis(5));
        });
        assert_eq!(setup_outcome(&output, "abc"), SetupOutcome::Done);
    }
}
