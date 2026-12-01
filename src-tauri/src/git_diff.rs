//! Bounded git for the repo view (B61, `repo_view.rs`): no console window, a time ceiling and a
//! line cap. s836 point H's per-file diff for a Bash write (`git_file_diff`) went with the classic
//! Bash widget in B264 (O1).

use std::path::Path;
use std::time::Duration;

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
    let out = output_bounded(
        crate::git_cmds::git_in_dir(cwd, args),
        Duration::from_secs(timeout_secs),
    )
    .ok()?;
    Some((
        String::from_utf8_lossy(&out.stdout).into_owned(),
        out.status.success(),
    ))
}

/// The bounded run lives with the other bounded CLI runs (I0009).
pub(crate) use crate::diagnostics::output_bounded;

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::time::Instant;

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
