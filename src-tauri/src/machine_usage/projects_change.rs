//! Perf A (27.11, measured on his running exe: 4.4 IPC calls/s and ~1.6 git spawns/s at rest):
//! every pane asked `git status` every 10 s and its subagents every 3 s whether anything had
//! changed. Claude Code writes everything a session does into `~/.claude/projects` (its transcript,
//! its subagents' transcripts and metas), and the machine-usage watcher already watches that tree.
//! Each settled batch of that watcher is turned into one `EVENT` naming the sessions whose files
//! changed, and the panes re-read on it instead of on a clock.

use std::collections::BTreeSet;
use std::path::Path;

use tauri::Emitter;

/// The event: `{ sessions, subagents }`, the sessions whose files changed (any of them) and those
/// whose subagents' files changed, each with the panes that follow them.
pub(crate) const EVENT: &str = "projects-changed";

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct ProjectsChanged {
    pub sessions: Vec<String>,
    pub subagents: Vec<String>,
}

/// The files the watcher keeps: transcripts and subagent metas (a dispatch, a stop or a finish
/// rewrites `agent-<id>.meta.json`).
pub(crate) fn is_session_file(p: &Path) -> bool {
    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
    name.ends_with(".jsonl") || name.ends_with(".meta.json")
}

/// The session ids `paths` belong to, under `root` (`~/.claude/projects`), and those of them whose
/// subagents' files changed: `<slug>/<id>.jsonl` is session `<id>`; `<slug>/<id>/subagents/...`
/// belongs to session `<id>` and its subagents. Anything else is left out. Pure.
pub(crate) fn sessions_of(root: &Path, paths: &[std::path::PathBuf]) -> (BTreeSet<String>, BTreeSet<String>) {
    let mut any = BTreeSet::new();
    let mut subagents = BTreeSet::new();
    for p in paths {
        let Ok(rel) = p.strip_prefix(root) else { continue };
        let parts: Vec<&str> = rel.iter().filter_map(|c| c.to_str()).collect();
        let (id, sub) = match parts.as_slice() {
            [_slug, file] => (file.strip_suffix(".jsonl"), false),
            [_slug, id, sub, ..] if *sub == "subagents" => (Some(*id), true),
            _ => (None, false),
        };
        if let Some(id) = id.filter(|i| crate::transcript_follow::plain_id(i)) {
            any.insert(id.to_string());
            if sub {
                subagents.insert(id.to_string());
            }
        }
    }
    (any, subagents)
}

/// `ids` plus every pane that follows one of them after a `/clear` (B483): a pane asks by its own id.
fn with_followers(ids: BTreeSet<String>) -> Vec<String> {
    let followers: Vec<String> = ids
        .iter()
        .flat_map(|id| crate::transcript_follow::panes_following(id))
        .collect();
    let mut all = ids;
    all.extend(followers);
    all.into_iter().collect()
}

/// The notice of one settled watcher batch; `None` when no session's file is in it.
pub(crate) fn notice_of(root: &Path, paths: &[std::path::PathBuf]) -> Option<ProjectsChanged> {
    let (any, subagents) = sessions_of(root, paths);
    if any.is_empty() {
        return None;
    }
    Some(ProjectsChanged {
        sessions: with_followers(any),
        subagents: with_followers(subagents),
    })
}

/// Emit the notice of one settled watcher batch.
pub(crate) fn emit(app: &tauri::AppHandle, root: &Path, paths: &[std::path::PathBuf]) {
    if let Some(n) = notice_of(root, paths) {
        let _ = app.emit(EVENT, &n);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const A: &str = "aaaaaaaa-1111-2222-3333-444444444444";
    const B: &str = "bbbbbbbb-1111-2222-3333-444444444444";

    #[test]
    fn a_transcript_and_a_subagent_file_name_their_session() {
        let root = PathBuf::from("/mock/home/.claude/projects");
        let paths = vec![
            root.join("-mock-projects-alpha").join(format!("{A}.jsonl")),
            root.join("-mock-projects-beta")
                .join(B)
                .join("subagents")
                .join("agent-x1.meta.json"),
            root.join("-mock-projects-beta")
                .join(B)
                .join("subagents")
                .join("agent-x1.jsonl"),
            // not a session's file: left out
            root.join("-mock-projects-beta")
                .join("memory")
                .join("notes.jsonl")
                .join("x"),
            PathBuf::from("/elsewhere/c.jsonl"),
        ];
        let (any, subagents) = sessions_of(&root, &paths);
        assert_eq!(
            any.into_iter().collect::<Vec<_>>(),
            vec![A.to_string(), B.to_string()]
        );
        assert_eq!(
            subagents.into_iter().collect::<Vec<_>>(),
            vec![B.to_string()],
            "only B's subagents changed"
        );
    }

    #[test]
    fn a_pane_that_followed_a_clear_is_named_with_the_new_session() {
        let root = PathBuf::from("/mock/home/.claude/projects");
        let pane = "cccccccc-1111-2222-3333-444444444444";
        crate::transcript_follow::set(pane, A);
        let n = notice_of(
            &root,
            &[root.join("-mock-projects-alpha").join(format!("{A}.jsonl"))],
        )
        .unwrap();
        crate::transcript_follow::forget(pane);
        assert!(n.sessions.contains(&A.to_string()));
        assert!(n.sessions.contains(&pane.to_string()));
    }

    #[test]
    fn nothing_of_a_session_is_no_notice() {
        let root = PathBuf::from("/mock/home/.claude/projects");
        assert_eq!(notice_of(&root, &[root.join("x.txt")]), None);
        assert!(is_session_file(Path::new("/a/agent-1.meta.json")));
        assert!(!is_session_file(Path::new("/a/agent-1.json")));
    }
}
