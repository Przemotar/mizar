//! B627 (T3 plan, his word 2026-11-24): the first run offers the folders Claude Code worked in
//! recently instead of an empty "Add a project". Read only, from Claude Code's own `projects`
//! directory: a project folder's name there is a lossy encoding of the path, so the real path is
//! the `cwd` its newest transcript records. Nothing is written; the projects stay Claude Code's and
//! the folder's own.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// How far back a session counts.
const WINDOW: Duration = Duration::from_secs(90 * 24 * 3600);
/// At most this many folders are offered.
const MAX_FOLDERS: usize = 12;
/// Bytes of a transcript read for its `cwd` (on the first record that has one; a first record can
/// be a large snapshot).
const CWD_BYTES: u64 = 256 * 1024;
/// Project folders whose transcripts are opened, newest first: measured 2026-11-26 on a machine
/// with 2509 project folders and 4908 transcripts, reading every one took ~15 s; the offer needs
/// only the newest few. The scan stops earlier once twice the rows it offers are found.
const CWD_READS: usize = 200;

#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
pub struct RecentFolder {
    pub path: String,
    /// Sessions (top-level transcripts) inside the window.
    pub sessions: u32,
    /// The newest one's last write, epoch ms.
    pub last_ms: i64,
}

/// Folders not worth offering: the home folder itself, Claude Code's own folder, a worktree, and
/// anything under `skip` (the temp folder and the OS app-data folders: probes, scratch sessions).
pub(crate) fn offerable(cwd: &str, home: Option<&Path>, skip: &[PathBuf]) -> bool {
    let norm = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_ascii_lowercase();
    let c = norm(cwd);
    if c.is_empty() || c.contains("/.claude/worktrees/") || c.contains("/.claude/") || c.ends_with("/.claude")
    {
        return false;
    }
    if let Some(h) = home.map(|h| norm(&h.to_string_lossy())) {
        if c == h || c == format!("{h}/.claude") {
            return false;
        }
    }
    !skip.iter().any(|t| {
        let t = norm(&t.to_string_lossy());
        !t.is_empty() && (c == t || c.starts_with(&format!("{t}/")))
    })
}

/// The recent folders under `projects` (Claude Code's projects directory), newest first.
pub(crate) fn recent_folders(
    projects: &Path,
    now: SystemTime,
    home: Option<&Path>,
    skip: &[PathBuf],
    is_dir: &dyn Fn(&Path) -> bool,
) -> Vec<RecentFolder> {
    let since = now.checked_sub(WINDOW).unwrap_or(SystemTime::UNIX_EPOCH);
    let Ok(dirs) = std::fs::read_dir(projects) else {
        return Vec::new();
    };
    // every project folder's transcripts in the window, by their times only (no file is opened)
    let mut fresh_dirs: Vec<Vec<(SystemTime, PathBuf)>> = dirs
        .flatten()
        .filter_map(|proj| std::fs::read_dir(proj.path()).ok())
        .map(|entries| {
            let mut fresh: Vec<(SystemTime, PathBuf)> = entries
                .flatten()
                .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
                .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
                .filter(|(t, _)| *t >= since)
                .collect();
            fresh.sort_by_key(|e| std::cmp::Reverse(e.0));
            fresh
        })
        .filter(|fresh| !fresh.is_empty())
        .collect();
    fresh_dirs.sort_by(|a, b| b[0].0.cmp(&a[0].0));
    let mut by_path: std::collections::HashMap<String, RecentFolder> = Default::default();
    for fresh in fresh_dirs.into_iter().take(CWD_READS) {
        if by_path.len() >= MAX_FOLDERS * 2 {
            break;
        }
        let Some(cwd) = fresh
            .iter()
            .take(3)
            .find_map(|(_, p)| crate::resume::read_cwd_within(p, CWD_BYTES))
        else {
            continue;
        };
        if !offerable(&cwd, home, skip) || !is_dir(Path::new(&cwd)) {
            continue;
        }
        let last_ms = fresh[0]
            .0
            .duration_since(SystemTime::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        // two encodings of one folder (a case or separator difference) are one row
        let key = cwd.replace('\\', "/").to_ascii_lowercase();
        let row = by_path.entry(key).or_insert(RecentFolder {
            path: cwd,
            sessions: 0,
            last_ms: 0,
        });
        row.sessions += fresh.len() as u32;
        row.last_ms = row.last_ms.max(last_ms);
    }
    let mut out: Vec<RecentFolder> = by_path.into_values().collect();
    out.sort_by(|a, b| b.last_ms.cmp(&a.last_ms).then_with(|| a.path.cmp(&b.path)));
    out.truncate(MAX_FOLDERS);
    out
}

/// The folders Claude Code worked in over the last 90 days (at most 12), for the first run.
#[tauri::command]
pub async fn cc_recent_folders() -> Vec<RecentFolder> {
    tauri::async_runtime::spawn_blocking(|| {
        let Some(projects) = crate::model::cc_user_dir().map(|d| d.join("projects")) else {
            return Vec::new();
        };
        let home = crate::model::user_home();
        let skip: Vec<PathBuf> = [
            Some(std::env::temp_dir()),
            dirs::data_dir(),
            dirs::data_local_dir(),
            dirs::cache_dir(),
        ]
        .into_iter()
        .flatten()
        .collect();
        recent_folders(&projects, SystemTime::now(), home.as_deref(), &skip, &|p| {
            p.is_dir()
        })
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A transcript last written `ago` seconds before now.
    fn write(p: &Path, text: &str, ago: u64) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
        let f = std::fs::File::options().write(true).open(p).unwrap();
        f.set_modified(SystemTime::now() - Duration::from_secs(ago))
            .unwrap();
    }

    /// A scratch folder of this test, removed when dropped.
    struct Scratch(PathBuf);
    impl Scratch {
        fn new(tag: &str) -> Self {
            let p = std::env::temp_dir().join(format!("mizar-b627-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&p);
            Scratch(p)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn b627_each_folder_once_with_its_sessions_newest_first() {
        let root = Scratch::new("rows");
        let projects = root.0.join("projects");
        let rec = |cwd: &str| {
            format!(
                "{{\"type\":\"summary\"}}\n{{\"type\":\"user\",\"cwd\":{}}}\n",
                serde_json::json!(cwd)
            )
        };
        write(&projects.join("-mock-alpha/a1.jsonl"), &rec("/mock/alpha"), 600);
        write(&projects.join("-mock-alpha/a2.jsonl"), &rec("/mock/alpha"), 600);
        write(&projects.join("-mock-alpha/a3.jsonl"), &rec("/mock/alpha"), 600);
        write(
            &projects.join("-mock-alpha/a1/subagents/s.jsonl"),
            &rec("/mock/alpha"),
            600,
        );
        write(&projects.join("-mock-beta/b1.jsonl"), &rec("/mock/beta"), 600);
        write(&projects.join("-mock-gone/g1.jsonl"), &rec("/mock/gone"), 600);
        write(&projects.join("-mock-home/h.jsonl"), &rec("/mock/home"), 600);
        write(&projects.join("-mock-tmp-x/t.jsonl"), &rec("/mock/tmp/x"), 600);
        write(
            &projects.join("-mock-wt/w.jsonl"),
            &rec("/mock/alpha/.claude/worktrees/wt-1"),
            600,
        );
        write(
            &projects.join("-mock-nocwd/n.jsonl"),
            "{\"type\":\"summary\"}\n",
            600,
        );
        // beta's second session is the newest write
        write(&projects.join("-mock-beta/b2.jsonl"), &rec("/mock/beta"), 5);
        let exists = |p: &Path| p != Path::new("/mock/gone");
        let got = recent_folders(
            &projects,
            SystemTime::now(),
            Some(Path::new("/mock/home")),
            &[PathBuf::from("/mock/tmp")],
            &exists,
        );
        let rows: Vec<(&str, u32)> = got.iter().map(|r| (r.path.as_str(), r.sessions)).collect();
        assert_eq!(rows, [("/mock/beta", 2), ("/mock/alpha", 3)]);
    }

    #[test]
    fn b627_a_session_older_than_the_window_does_not_count() {
        let root = Scratch::new("window");
        let projects = root.0.join("projects");
        write(
            &projects.join("-mock-alpha/a.jsonl"),
            "{\"cwd\":\"/mock/alpha\"}\n",
            60,
        );
        let later = SystemTime::now() + WINDOW + Duration::from_secs(60);
        assert!(recent_folders(&projects, later, None, &[], &|_| true).is_empty());
        assert_eq!(
            recent_folders(&projects, SystemTime::now(), None, &[], &|_| true).len(),
            1
        );
    }

    #[test]
    fn b627_home_claude_and_temp_folders_are_not_offered() {
        let home = Some(Path::new("D:\\mock"));
        let skip = [
            PathBuf::from("D:\\mock\\AppData\\Local\\Temp"),
            PathBuf::from("D:\\mock\\AppData\\Roaming"),
        ];
        assert!(!offerable("D:\\mock", home, &skip));
        assert!(!offerable("D:/mock/.claude", home, &skip));
        assert!(!offerable("D:\\mock\\AppData\\Local\\Temp\\probe-1", home, &skip));
        assert!(!offerable(
            "D:\\mock\\AppData\\Roaming\\mizar\\scratch-1",
            home,
            &skip
        ));
        assert!(!offerable("D:\\mock\\work\\.claude\\worktrees\\b1", home, &skip));
        assert!(offerable("D:\\mock\\work\\alpha", home, &skip));
        assert!(offerable("/opt/alpha", None, &[]));
    }
}
