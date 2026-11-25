//! B608 (report 2026-11-24-1415): what the Changes view's "This session" / "Last turn" list does
//! NOT see. That list is what Claude Code's edit tools named (`session_changes`); a file written by
//! Bash (git, sed, a script, a generator), by a subagent in a worktree of its own, or by another app
//! is not in it, and the view said nothing about them.
//!
//! This counts the files of the session's folder that git shows changed since a time: the commits
//! made since then, plus the working tree (tracked changes and untracked files, `.gitignore`
//! honoured), minus the files the list already has. An uncommitted file still on disk counts only
//! when it was written at or after that time (an edit left from before the session is not this
//! session's); a deleted one counts (git keeps no time for it). The count does not say WHO changed
//! a file: another session or an editor in the same folder counts too, and the view words it so.
//!
//! Cost: two windowless git calls (three when commits were made since), only while the view reads;
//! none outside a repository.

use serde::Serialize;
use std::collections::BTreeSet;
use std::path::Path;
use std::time::{Duration, SystemTime};

/// Names sent along for the note's tooltip.
const SAMPLE: usize = 8;
/// A file system that stamps coarsely (FAT, some network shares) may stamp a write a little early.
const MTIME_SLACK: Duration = Duration::from_secs(2);

#[derive(Debug, Serialize, PartialEq, Clone, Default)]
pub struct Unseen {
    /// Changed files of the folder the list does not have.
    pub count: u32,
    /// Of those, the ones not committed (the "Uncommitted" scope lists them).
    pub uncommitted: u32,
    /// The time counted from (ISO, as the transcript stamps it).
    pub since: String,
    /// Up to `SAMPLE` of the paths (relative to the folder, `/` separators), sorted.
    pub sample: Vec<String>,
}

/// `git <args>` in `cwd`: its NUL-separated paths, or None when git failed (no repository, no HEAD)
/// or outlasted the B275 ceiling.
fn git_paths(cwd: &Path, args: &[&str]) -> Option<Vec<String>> {
    let all: Vec<&str> = ["-c", "core.quotepath=off"].iter().chain(args).copied().collect();
    let o = crate::git_cmds::git_out(cwd, &all).ok()?;
    if !o.status.success() {
        return None;
    }
    Some(
        String::from_utf8_lossy(&o.stdout)
            .split('\0')
            .filter(|p| !p.is_empty())
            .map(|p| p.replace('\\', "/"))
            .collect(),
    )
}

fn parse_ts(ts: &str) -> Option<SystemTime> {
    let t = chrono::DateTime::parse_from_rfc3339(ts).ok()?;
    let ms = u64::try_from(t.timestamp_millis()).ok()?;
    Some(SystemTime::UNIX_EPOCH + Duration::from_millis(ms))
}

/// The key two spellings of one relative path compare by (case-blind where the file system is).
fn key(rel: &str) -> String {
    let r = rel.trim_start_matches("./").to_string();
    if cfg!(any(windows, target_os = "macos")) {
        r.to_lowercase()
    } else {
        r
    }
}

/// What changed in `cwd` since `since` that `listed` (relative paths) does not have. `base` is the
/// commit HEAD was at that time (`session_changes::git_base`); None = no commit that old.
pub fn unseen(cwd: &Path, since: &str, base: Option<&str>, listed: &[String]) -> Option<Unseen> {
    let from = parse_ts(since)?;
    let floor = from.checked_sub(MTIME_SLACK).unwrap_or(from);
    let have: BTreeSet<String> = listed.iter().map(|p| key(p)).collect();
    let tracked = git_paths(cwd, &["diff", "--name-only", "-z", "--relative", "HEAD", "--"])?;
    let untracked = git_paths(cwd, &["ls-files", "--others", "--exclude-standard", "-z"]).unwrap_or_default();
    let committed = match base {
        Some(b) if b != "HEAD" => {
            git_paths(cwd, &["diff", "--name-only", "-z", "--relative", b, "HEAD", "--"]).unwrap_or_default()
        }
        _ => Vec::new(),
    };
    // written since (or gone): the uncommitted files that belong to this window
    let recent = |rel: &String| match std::fs::metadata(cwd.join(rel)) {
        Ok(m) => m.modified().map(|t| t >= floor).unwrap_or(true),
        Err(_) => true,
    };
    let mut out: BTreeSet<String> = BTreeSet::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut uncommitted = 0u32;
    for rel in tracked.iter().chain(untracked.iter()).filter(|r| recent(r)) {
        let k = key(rel);
        if !have.contains(&k) && seen.insert(k) {
            out.insert(rel.clone());
            uncommitted += 1;
        }
    }
    for rel in &committed {
        let k = key(rel);
        if !have.contains(&k) && seen.insert(k) {
            out.insert(rel.clone());
        }
    }
    Some(Unseen {
        count: out.len() as u32,
        uncommitted,
        since: since.to_string(),
        sample: out.into_iter().take(SAMPLE).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Repo(std::path::PathBuf);
    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn git(dir: &Path, args: &[&str]) {
        let ok = crate::git_command()
            .args([
                "-c",
                "user.email=a@mock",
                "-c",
                "user.name=alpha",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap()
            .status
            .success();
        assert!(ok, "git {args:?}");
    }
    fn repo(name: &str) -> Repo {
        let d = std::env::temp_dir().join(format!("b608-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(d.join("src")).unwrap();
        git(&d, &["init", "-q"]);
        fs::write(d.join("src/a.ts"), "a\n").unwrap();
        fs::write(d.join("old.txt"), "old\n").unwrap();
        fs::write(d.join(".gitignore"), "dist/\n").unwrap();
        git(&d, &["add", "."]);
        git(&d, &["commit", "-q", "-m", "start"]);
        Repo(d)
    }
    fn ago(secs: u64) -> String {
        let t = chrono::Utc::now() - chrono::Duration::seconds(secs as i64);
        t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
    }

    /// E6: a file Bash wrote (no edit tool named it) is counted and named; the listed one is not;
    /// an ignored build output is not.
    #[test]
    fn e6_a_bash_written_file_is_counted_beside_the_list() {
        let r = repo("bash");
        let since = ago(60);
        fs::write(r.0.join("src/a.ts"), "a\nb\n").unwrap(); // the edit tool's file
        fs::write(r.0.join("gen.json"), "{}\n").unwrap(); // a script's output
        fs::write(r.0.join("old.txt"), "changed by sed\n").unwrap();
        fs::create_dir_all(r.0.join("dist")).unwrap();
        fs::write(r.0.join("dist/out.js"), "x\n").unwrap();
        let u = unseen(&r.0, &since, Some("HEAD"), &["src/a.ts".into()]).unwrap();
        assert_eq!(u.count, 2);
        assert_eq!(u.uncommitted, 2);
        assert_eq!(u.sample, vec!["gen.json".to_string(), "old.txt".to_string()]);
        assert_eq!(u.since, since);
    }

    /// E6: work committed since the time counts (a release: commits, a tag), uncommitted or not.
    #[test]
    fn e6_files_committed_since_count_too() {
        let r = repo("commit");
        let since = ago(60);
        fs::write(r.0.join("CHANGELOG.md"), "## 1.0\n").unwrap();
        git(&r.0, &["add", "CHANGELOG.md"]);
        git(&r.0, &["commit", "-q", "-m", "release"]);
        let base = git_rev(&r.0, "HEAD~1");
        let u = unseen(&r.0, &since, Some(&base), &[]).unwrap();
        assert_eq!(u.count, 1);
        assert_eq!(u.uncommitted, 0);
        assert_eq!(u.sample, vec!["CHANGELOG.md".to_string()]);
    }

    /// E6: an uncommitted edit from before the session started is not counted.
    #[test]
    fn e6_an_edit_older_than_the_session_is_not_counted() {
        let r = repo("older");
        fs::write(r.0.join("old.txt"), "left over\n").unwrap();
        let since = ago(0);
        let past = SystemTime::now() - Duration::from_secs(3600);
        fs::File::options()
            .write(true)
            .open(r.0.join("old.txt"))
            .unwrap()
            .set_modified(past)
            .unwrap();
        let u = unseen(&r.0, &since, Some("HEAD"), &[]).unwrap();
        assert_eq!(u.count, 0);
    }

    #[test]
    fn outside_a_repository_there_is_no_answer() {
        let d = std::env::temp_dir().join(format!("b608-none-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&d).unwrap();
        let _g = Repo(d.clone());
        assert_eq!(unseen(&d, &ago(5), None, &[]), None);
    }

    fn git_rev(dir: &Path, rev: &str) -> String {
        let o = crate::git_command()
            .args(["rev-parse", rev])
            .current_dir(dir)
            .output()
            .unwrap();
        String::from_utf8_lossy(&o.stdout).trim().to_string()
    }
}
