//! Bounded git for the repo view (B61, `repo_view.rs`): no console window, a time ceiling and a
//! line cap. s836 point H's per-file diff for a Bash write (`git_file_diff`) went with the classic
//! Bash widget in B264 (O1).

use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

/// s836 card H.
pub const MAX_DIFF_LINES: usize = 2000;

/// Keep the first `MAX_DIFF_LINES` lines; report whether anything was dropped.
pub(crate) fn cap_lines(text: &str, max: usize) -> (String, bool) {
    let mut out = String::new();
    for (n, line) in text.lines().enumerate() {
        if n >= max {
            return (out, true);
        }
        out.push_str(line);
        out.push('\n');
    }
    (out, false)
}

/// Run a git command in `cwd` with its own ceiling - B61's repo view reads status and log of a whole repository.
pub(crate) fn git_bounded(cwd: &Path, args: &[&str], timeout_secs: u64) -> Option<(String, bool)> {
    // s843/E7: `git_command` is windowless (a GUI-spawned git flashes a console, T1452).
    let mut cmd = crate::git_command();
    cmd.args(args).current_dir(cwd);
    let out = output_bounded(cmd, Duration::from_secs(timeout_secs)).ok()?;
    Some((
        String::from_utf8_lossy(&out.stdout).into_owned(),
        out.status.success(),
    ))
}

/// `Command::output()` with a ceiling. std has no wait-with-timeout, so the child is polled and
/// KILLED at the ceiling: a git that hangs (an OS error dialog its own child raised, a network
/// share, a lock) must come back as an error, never block the thread for good (B275: a
/// `git status` waited on such a dialog all night). stdout and stderr are drained WHILE it runs
/// (B61: reading after exit blocked git on a full pipe), and a grandchild that keeps a pipe open
/// after the child exits is not waited on past the ceiling either.
pub(crate) fn output_bounded(mut cmd: Command, ceiling: Duration) -> Result<Output, String> {
    let program = cmd.get_program().to_string_lossy().into_owned();
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{program} spawn failed: {e}"))?;
    let drain = |pipe: Option<Box<dyn std::io::Read + Send>>| {
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        if let Some(mut pipe) = pipe {
            std::thread::spawn(move || {
                let mut bytes = Vec::new();
                let _ = pipe.read_to_end(&mut bytes);
                let _ = tx.send(bytes);
            });
        }
        rx
    };
    let stdout = drain(
        child
            .stdout
            .take()
            .map(|p| Box::new(p) as Box<dyn std::io::Read + Send>),
    );
    let stderr = drain(
        child
            .stderr
            .take()
            .map(|p| Box::new(p) as Box<dyn std::io::Read + Send>),
    );
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if start.elapsed() >= ceiling {
                    let _ = child.kill();
                    let _ = child.wait();
                    log::warn!("{program}: no answer within {ceiling:?} - killed");
                    return Err(format!("{program} timed out after {}s", ceiling.as_secs()));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => return Err(format!("{program} wait failed: {e}")),
        }
    };
    // The child is gone; its pipes close unless a grandchild inherited them. Wait for the rest of
    // the ceiling at most (and a short grace when it is spent).
    let grace = ceiling
        .saturating_sub(start.elapsed())
        .max(Duration::from_millis(500));
    let stdout = stdout.recv_timeout(grace).unwrap_or_default();
    let stderr = stderr
        .recv_timeout(Duration::from_millis(500))
        .unwrap_or_default();
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cap_lines_keeps_the_head_and_reports_the_cut() {
        let text = (0..10)
            .map(|i| format!("line {i}"))
            .collect::<Vec<_>>()
            .join("\n");
        let (out, truncated) = cap_lines(&text, 3);
        assert_eq!(out, "line 0\nline 1\nline 2\n");
        assert!(truncated);
        let (all, cut) = cap_lines(&text, 100);
        assert!(!cut);
        assert_eq!(all.lines().count(), 10);
    }

    /// A shell command that sleeps for `secs` seconds, windowless, on either platform.
    fn sleeper(secs: u32) -> Command {
        if cfg!(windows) {
            let mut c = crate::silent_command("powershell");
            c.args(["-NoProfile", "-Command", &format!("Start-Sleep -Seconds {secs}")]);
            c
        } else {
            let mut c = Command::new("sleep");
            c.arg(secs.to_string());
            c
        }
    }

    /// B275: a command that hangs is killed at the ceiling and comes back as an error.
    #[test]
    fn a_hung_command_is_killed_at_the_ceiling() {
        let start = Instant::now();
        let out = output_bounded(sleeper(30), Duration::from_millis(1500));
        let err = out.expect_err("a 30 s sleep must not finish inside 1.5 s");
        assert!(err.contains("timed out"), "{err}");
        assert!(
            start.elapsed() < Duration::from_secs(15),
            "took {:?}",
            start.elapsed()
        );
    }

    #[test]
    fn a_quick_command_returns_its_output_and_status() {
        let mut cmd = crate::git_command();
        cmd.arg("--version");
        let Ok(out) = output_bounded(cmd, Duration::from_secs(10)) else {
            return; // no git on this machine
        };
        assert!(out.status.success());
        assert!(String::from_utf8_lossy(&out.stdout).starts_with("git version"));
    }

    #[test]
    fn a_missing_program_is_a_spawn_error() {
        let err = output_bounded(Command::new("no-such-program-b275"), Duration::from_secs(5)).unwrap_err();
        assert!(err.contains("spawn failed"), "{err}");
    }
}
