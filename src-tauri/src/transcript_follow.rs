//! B483: a pane follows the conversation its Claude Code PROCESS holds, not the id it was spawned with.
//!
//! MEASURED on 2.1.319 (2026-11-08): `/clear` - typed by him, or sent by a plugin as a queued
//! command - starts a NEW session id in the same process and a new `<id>.jsonl` beside the old one.
//! The old transcript gets no `continued-in` record (that is B49's `←`), and the new one does not
//! point back at it. The only place that names the new id is Claude Code's process registry,
//! `~/.claude/sessions/<pid>.json` (`sessionId`, rewritten on the switch). The tail learns its
//! process's pid from that registry once (the entry whose `sessionId` is the tail's), then reads that
//! one small file about once a second and follows a change.
//!
//! The pane keeps its launcher id (the tab, resume, the session list all key on it). Commands that
//! read the pane's CURRENT conversation (its subagents, its changes) map that id through
//! [`current`]; the Resume list and every other reader of a transcript BY ITS OWN ID do not.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

fn map() -> &'static Mutex<HashMap<String, String>> {
    static M: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    M.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The id of the conversation pane `pane_uuid` shows now: its own id until the tail followed a switch.
pub(crate) fn current(pane_uuid: &str) -> String {
    map()
        .lock()
        .ok()
        .and_then(|m| m.get(pane_uuid).cloned())
        .unwrap_or_else(|| pane_uuid.to_string())
}

/// The tail followed pane `pane_uuid` into `now` (its own id again clears the entry).
pub(crate) fn set(pane_uuid: &str, now: &str) {
    if let Ok(mut m) = map().lock() {
        if pane_uuid == now {
            m.remove(pane_uuid);
        } else {
            m.insert(pane_uuid.to_string(), now.to_string());
        }
    }
}

/// Every pane that follows conversation `now` (Perf A: a change of `now`'s files names them too).
pub(crate) fn panes_following(now: &str) -> Vec<String> {
    map()
        .lock()
        .map(|m| {
            m.iter()
                .filter(|(_, v)| v.as_str() == now)
                .map(|(k, _)| k.clone())
                .collect()
        })
        .unwrap_or_default()
}

/// The pane closed: forget its mapping.
pub(crate) fn forget(pane_uuid: &str) {
    if let Ok(mut m) = map().lock() {
        m.remove(pane_uuid);
    }
}

/// A session id safe to become a file name (a uuid's characters only).
pub(crate) fn plain_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// One registry row as the tail needs it: the pid, the conversation it holds now, and a background
/// session's `jobId` (B533: the short id it was started with, which a `/clear` does not change).
pub(crate) type Entry = (i32, String, Option<String>);

/// The pid of the process whose registry entry holds `session_id`, in `entries`. More than one
/// holder (should not happen: one process holds a session) = unknown, so the tail never follows a
/// stranger. B533: when no entry holds it any more, the background session STARTED as it is its
/// holder: Claude Code keeps the `jobId` (the id's first 8 characters) across a `/clear`, so a pane
/// re-attached after a switch made while nobody watched still finds its process (MEASURED on
/// 2.1.327: a bg row whose `jobId` is the pane's id prefix, `sessionId` the conversation after a
/// plugin's /clear).
pub(crate) fn holder_pid(entries: &[Entry], session_id: &str) -> Option<i32> {
    fn unique<'a>(mut it: impl Iterator<Item = &'a Entry>) -> Option<i32> {
        let first = it.next()?;
        it.next().is_none().then_some(first.0)
    }
    if entries.iter().any(|(_, s, _)| s == session_id) {
        return unique(entries.iter().filter(|(_, s, _)| s == session_id));
    }
    unique(entries.iter().filter(|(_, _, j)| {
        j.as_deref()
            .is_some_and(|j| j.len() >= 8 && plain_id(j) && session_id.starts_with(j))
    }))
}

/// The `sessionId` in one registry file's text, if it is a plain id.
pub(crate) fn registry_session_id(text: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let id = v.get("sessionId")?.as_str()?;
    plain_id(id).then(|| id.to_string())
}

/// What one look at the registry decided for the tail.
#[derive(Debug, PartialEq)]
pub(crate) enum Look {
    /// Nothing to do (no pid yet, the file is missing or half-written, or the id is the same).
    Same,
    /// The process now holds this conversation.
    Switched(String),
}

/// One look: the tail reads `<sessions_dir>/<pid>.json` and compares its id with the one it tails.
pub(crate) fn look(sessions_dir: &Path, pid: i32, tailing: &str) -> Look {
    let Ok(text) = std::fs::read_to_string(sessions_dir.join(format!("{pid}.json"))) else {
        return Look::Same;
    };
    match registry_session_id(&text) {
        Some(id) if id != tailing => Look::Switched(id),
        _ => Look::Same,
    }
}

/// B636: how long after its spawn a pane follows its process even without having seen the prompt
/// (a re-attached host may draw none until it is asked).
pub(crate) const BOOT_GRACE: std::time::Duration = std::time::Duration::from_secs(15);

/// B636 (report 2026-11-24-1933): the tail follows its process only once Claude Code drew its prompt
/// (or BOOT_GRACE passed): a `/clear` cannot come before the prompt, and while a woken background
/// session boots, its registry row named a passing id the pane took for a new conversation.
pub(crate) fn may_follow(prompt_drawn: bool, since_spawn: std::time::Duration) -> bool {
    prompt_drawn || since_spawn >= BOOT_GRACE
}

/// The tail's follow state: the learned pid and when it last looked.
pub(crate) struct ProcessFollow {
    pid: Option<i32>,
    last_look: Option<std::time::Instant>,
    /// The session's own child pid may be used (false once B49 moved the conversation elsewhere).
    trust_own: bool,
    /// B927: a conversation with no transcript yet, and how many looks in a row have named it.
    pending: Option<(String, u32)>,
}

/// How often the tail looks (a pid is learned at the same pace).
const LOOK_EVERY: std::time::Duration = std::time::Duration::from_millis(1000);

/// B927: a conversation without a transcript is followed once this many looks in a row named it.
const LOOKS_WITHOUT_TRANSCRIPT: u32 = 5;

impl ProcessFollow {
    pub(crate) fn new() -> Self {
        Self {
            pid: None,
            last_look: None,
            trust_own: true,
            pending: None,
        }
    }

    /// B927 (measured on 2.1.358): a woken background session names a passing id for about a second
    /// after its prompt is drawn, then its own again; the passing one never gets a transcript.
    /// Following it cleared the pane, and following it back re-read the whole history as live turns
    /// (done lines at the restart's time, "your turn", a warm cache). So a switch counts at once
    /// when its transcript exists, else only when it holds.
    fn settled(&mut self, seen: Option<String>, has_transcript: impl FnOnce(&str) -> bool) -> Option<String> {
        let Some(id) = seen else {
            self.pending = None;
            return None;
        };
        let looks = match self.pending.take() {
            Some((p, n)) if p == id => n + 1,
            _ => 1,
        };
        if looks >= LOOKS_WITHOUT_TRANSCRIPT || has_transcript(&id) {
            return Some(id);
        }
        self.pending = Some((id, looks));
        None
    }

    /// Forget the pid (B49: the conversation moved to another process, learn its holder again).
    pub(crate) fn relearn(&mut self) {
        self.pid = None;
        self.trust_own = false;
    }

    /// Called on every tail pass; does real work about once a second. `Some(new_id)` = follow it.
    /// `own_pid` is the session's own child, asked only while no pid is learned: the process itself,
    /// so a switch made while nobody watched (the app restarted after a `/clear`, the pane
    /// re-attached to its host) is found too. Without its registry file (a wrapper or a tmux client
    /// pid), the holder of the id the tail reads is looked up instead.
    /// `has_transcript` says whether a conversation has its file yet (B927).
    pub(crate) fn poll(
        &mut self,
        tailing: &str,
        own_pid: impl FnOnce() -> Option<i32>,
        has_transcript: impl FnOnce(&str) -> bool,
    ) -> Option<String> {
        if self.last_look.is_some_and(|t| t.elapsed() < LOOK_EVERY) {
            return None;
        }
        self.last_look = Some(std::time::Instant::now());
        let dir = crate::occupancy::cc_sessions_dir()?;
        let registry = || {
            crate::occupancy::read_cc_registry()
                .map(|v| v.into_iter().map(|p| (p.pid, p.session_id, p.job_id)).collect())
        };
        let seen = self.look_in(&dir, registry, tailing, own_pid);
        self.settled(seen, has_transcript)
    }

    /// One look against an explicit registry dir (the IO seam; tests point it at a fixture).
    fn look_in(
        &mut self,
        dir: &Path,
        registry: impl FnOnce() -> Option<Vec<Entry>>,
        tailing: &str,
        own_pid: impl FnOnce() -> Option<i32>,
    ) -> Option<String> {
        let own = if self.pid.is_none() && self.trust_own {
            own_pid().filter(|p| dir.join(format!("{p}.json")).is_file())
        } else {
            None
        };
        let pid = match (self.pid, own) {
            (Some(p), _) => p,
            (None, Some(p)) => {
                self.pid = Some(p);
                p
            }
            (None, None) => {
                let p = holder_pid(&registry()?, tailing)?;
                self.pid = Some(p);
                p
            }
        };
        match look(dir, pid, tailing) {
            Look::Switched(id) => Some(id),
            Look::Same => None,
        }
    }
}

/// B736 (measured on 2.1.332): `/branch` forks the conversation and Claude Code's process goes on in
/// the NEW session; its transcript starts with copies of the old one's records (same uuids) marked
/// `forkedFrom: {sessionId: <old>, messageUuid}`. True when `new_path`'s first records say they were
/// forked from `old_id` - the tail then continues (the copies skipped) instead of a /clear's fresh
/// start. Reads at most the first 64 lines.
pub(crate) fn branched_from(new_path: &std::path::Path, old_id: &str) -> bool {
    use std::io::BufRead;
    let Ok(f) = std::fs::File::open(new_path) else {
        return false;
    };
    std::io::BufReader::new(f)
        .lines()
        .take(64)
        .map_while(Result::ok)
        .any(|l| {
            serde_json::from_str::<serde_json::Value>(&l)
                .ok()
                .and_then(|v| v["forkedFrom"]["sessionId"].as_str().map(|s| s == old_id))
                .unwrap_or(false)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("b483-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn b483_a_clear_in_the_process_is_seen_as_a_switch() {
        let dir = scratch("switch");
        let f = dir.join("4242.json");
        std::fs::write(
            &f,
            r#"{"pid":4242,"sessionId":"aaaa-1","cwd":"/mock/alpha","kind":"interactive"}"#,
        )
        .unwrap();
        assert_eq!(look(&dir, 4242, "aaaa-1"), Look::Same);
        // the shape 2.1.319 writes after `/clear`: same pid, new sessionId
        std::fs::write(
            &f,
            r#"{"pid":4242,"sessionId":"bbbb-2","cwd":"/mock/alpha","kind":"interactive"}"#,
        )
        .unwrap();
        assert_eq!(look(&dir, 4242, "aaaa-1"), Look::Switched("bbbb-2".into()));
        assert_eq!(look(&dir, 4242, "bbbb-2"), Look::Same);
    }

    #[test]
    fn b483_a_missing_or_half_written_file_is_not_a_switch() {
        let dir = scratch("missing");
        assert_eq!(look(&dir, 7, "aaaa-1"), Look::Same);
        std::fs::write(dir.join("7.json"), r#"{"pid":7,"sessionId":"bb"#).unwrap();
        assert_eq!(look(&dir, 7, "aaaa-1"), Look::Same);
        std::fs::write(dir.join("7.json"), r#"{"pid":7,"sessionId":"../../etc"}"#).unwrap();
        assert_eq!(
            look(&dir, 7, "aaaa-1"),
            Look::Same,
            "a non-id never becomes a file name"
        );
    }

    #[test]
    fn b483_the_holder_is_learned_only_when_it_is_unique() {
        let e = vec![(1, "aaaa".to_string(), None), (2, "bbbb".to_string(), None)];
        assert_eq!(holder_pid(&e, "bbbb"), Some(2));
        assert_eq!(holder_pid(&e, "cccc"), None);
        let twice = vec![(1, "aaaa".to_string(), None), (2, "aaaa".to_string(), None)];
        assert_eq!(holder_pid(&twice, "aaaa"), None);
    }

    fn write_entry(dir: &Path, pid: i32, id: &str) {
        std::fs::write(
            dir.join(format!("{pid}.json")),
            format!(r#"{{"pid":{pid},"sessionId":"{id}"}}"#),
        )
        .unwrap();
    }

    #[test]
    fn b483_a_clear_made_while_nobody_watched_is_found_through_the_own_pid() {
        // The app restarted after the plugin's /clear: the pane re-attaches and tails its own id,
        // which no process holds any more; its own child holds the new conversation.
        let dir = scratch("own");
        write_entry(&dir, 27484, "bbbb-0e0");
        let mut f = ProcessFollow::new();
        let got = f.look_in(
            &dir,
            || panic!("the own pid answers; no scan"),
            "aaaa-01d",
            || Some(27484),
        );
        assert_eq!(got.as_deref(), Some("bbbb-0e0"));
    }

    #[test]
    fn b483_without_an_own_registry_file_the_holder_is_learned_then_followed() {
        let dir = scratch("holder");
        write_entry(&dir, 11, "aaaa-1");
        let mut f = ProcessFollow::new();
        let scan = || Some(vec![(11, "aaaa-1".to_string(), None)]);
        assert_eq!(
            f.look_in(&dir, scan, "aaaa-1", || Some(999)),
            None,
            "same id: nothing"
        );
        write_entry(&dir, 11, "bbbb-2");
        let got = f.look_in(
            &dir,
            || panic!("the pid is learned; no second scan"),
            "aaaa-1",
            || Some(999),
        );
        assert_eq!(got.as_deref(), Some("bbbb-2"));
    }

    #[test]
    fn b483_after_b49_moved_the_conversation_the_own_pid_is_not_trusted() {
        // `←` moved the conversation to a background job; the foreground child holds another id.
        let dir = scratch("b49");
        write_entry(&dir, 1, "f0e5-f0e5");
        write_entry(&dir, 2, "b9-0ed");
        let mut f = ProcessFollow::new();
        f.relearn();
        let scan = || {
            Some(vec![
                (1, "f0e5-f0e5".to_string(), None),
                (2, "b9-0ed".to_string(), None),
            ])
        };
        assert_eq!(
            f.look_in(&dir, scan, "b9-0ed", || Some(1)),
            None,
            "follows the job, not the foreground"
        );
    }

    #[test]
    fn b533_a_background_session_cleared_while_nobody_watched_is_found_by_its_job_id() {
        // The app restarted minutes after a plugin's /clear in a background session: the pane
        // re-attaches through the attach client (no registry file) and tails its own id, which no
        // process holds; the bg process still carries the id's first 8 characters as its jobId.
        let dir = scratch("b533");
        let pane = "70b64f70-5d76-488d-9dae-1f2e56f07e1e";
        let now = "883e2314-3686-4df0-ba9a-061499448547";
        write_entry(&dir, 32628, now);
        let scan = || {
            Some(vec![
                (32628, now.to_string(), Some("70b64f70".to_string())),
                (41640, "bbf7ca7b-9ddb".to_string(), Some("bbf7ca7b".to_string())),
            ])
        };
        let mut f = ProcessFollow::new();
        assert_eq!(f.look_in(&dir, scan, pane, || Some(16212)).as_deref(), Some(now));
        // an exact holder still wins over a job id, and a job id two rows carry is unknown
        let e = vec![
            (1, pane.to_string(), None),
            (2, now.to_string(), Some("70b64f70".to_string())),
        ];
        assert_eq!(holder_pid(&e, pane), Some(1));
        let two = vec![
            (1, "x".to_string(), Some("70b64f70".to_string())),
            (2, "y".to_string(), Some("70b64f70".to_string())),
        ];
        assert_eq!(holder_pid(&two, pane), None);
    }
    // E2 (B636): no follow while the process boots; after its prompt (or the grace) it follows.
    #[test]
    fn b636_no_follow_before_the_prompt() {
        use std::time::Duration;
        assert!(!may_follow(false, Duration::from_secs(2)));
        assert!(may_follow(true, Duration::from_secs(2)));
        assert!(may_follow(false, BOOT_GRACE));
    }

    #[test]
    fn b927_a_passing_id_without_a_transcript_is_not_followed() {
        let mut f = ProcessFollow::new();
        let passing = || Some("df05b100".to_string());
        assert_eq!(
            f.settled(passing(), |_| false),
            None,
            "one look: it may be passing"
        );
        assert_eq!(f.settled(None, |_| false), None, "its own id again");
        for _ in 1..LOOKS_WITHOUT_TRANSCRIPT {
            assert_eq!(f.settled(passing(), |_| false), None, "the count starts over");
        }
        assert_eq!(
            f.settled(passing(), |_| false).as_deref(),
            Some("df05b100"),
            "it holds"
        );
    }

    #[test]
    fn b927_a_clear_whose_transcript_exists_is_followed_at_once() {
        let mut f = ProcessFollow::new();
        let got = f.settled(Some("bbbb-2".to_string()), |id| id == "bbbb-2");
        assert_eq!(got.as_deref(), Some("bbbb-2"));
    }

    #[test]
    fn b483_a_followed_pane_maps_to_its_current_conversation() {
        set("pane-b483", "next-b483");
        assert_eq!(current("pane-b483"), "next-b483");
        set("pane-b483", "pane-b483");
        assert_eq!(current("pane-b483"), "pane-b483");
        set("pane-b483", "next-b483");
        forget("pane-b483");
        assert_eq!(current("pane-b483"), "pane-b483");
        assert_eq!(current("never-seen"), "never-seen");
    }

    // B736 (measured on 2.1.332): a /branch's new transcript starts with the old one's records marked
    // `forkedFrom: {sessionId: <old>}`; a /clear's starts fresh.
    #[test]
    fn b736_a_branch_is_told_from_a_clear_by_its_forked_from_records() {
        let dir = std::env::temp_dir().join(format!("lc-b736-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let branch = dir.join("new-branch.jsonl");
        std::fs::write(
        &branch,
        concat!(
            "{\"type\":\"session-owner\",\"sessionId\":\"new-branch\"}\n",
            "{\"type\":\"system\",\"subtype\":\"local_command\",\"uuid\":\"u1\",\"sessionId\":\"new-branch\",\"forkedFrom\":{\"sessionId\":\"old-id\",\"messageUuid\":\"u1\"}}\n",
        ),
    )
    .unwrap();
        let clear = dir.join("new-clear.jsonl");
        std::fs::write(
            &clear,
            "{\"type\":\"session-owner\",\"sessionId\":\"new-clear\"}\n{\"type\":\"user\",\"uuid\":\"u9\"}\n",
        )
        .unwrap();
        assert!(super::branched_from(&branch, "old-id"));
        assert!(
            !super::branched_from(&branch, "another-id"),
            "forked from a different session"
        );
        assert!(!super::branched_from(&clear, "old-id"), "a /clear starts fresh");
        assert!(!super::branched_from(&dir.join("missing.jsonl"), "old-id"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// B824: after a /clear (or a /branch) the pane follows another conversation; a Rewind driven
    /// there is noted under THAT conversation's id and pinned in its transcript, never under the
    /// pane's launcher id (whose older transcript may hold the same words)
    #[test]
    fn b824_a_rewind_mark_goes_under_the_followed_conversation() {
        let root = std::env::temp_dir().join(format!("lc-b824-{}", uuid::Uuid::new_v4().simple()));
        let state = root.join("state");
        let projects = root.join("projects");
        std::fs::create_dir_all(projects.join("p")).unwrap();
        let pane = "aaaaaaaa-0000-4000-8000-000000000824";
        let now = "bbbbbbbb-0000-4000-8000-000000000824";
        let line = |uuid: &str, parent: &str, text: &str| {
            serde_json::json!({"type": "user", "uuid": uuid, "parentUuid": parent, "message": {"role": "user", "content": text}}).to_string()
        };
        // both transcripts hold a message with the same words
        std::fs::write(
            projects.join("p").join(format!("{pane}.jsonl")),
            line("old-1", "r0", "go")
                + "
",
        )
        .unwrap();
        std::fs::write(
            projects.join("p").join(format!("{now}.jsonl")),
            line("new-1", "r1", "go")
                + "
",
        )
        .unwrap();
        set(pane, now);
        let written =
            crate::resume::rewind_mark::note_rewind_in(&state, Some(&projects), pane, "go".into(), 0)
                .unwrap();
        forget(pane);
        assert_eq!(written, state.join("rewinds").join(format!("{now}.json")));
        assert!(!state.join("rewinds").join(format!("{pane}.json")).exists());
        let mark: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&written).unwrap()).unwrap();
        assert_eq!(mark["uuid"], "new-1");
        // a pane that followed nothing keeps its own id
        let own = crate::resume::rewind_mark::note_rewind_in(&state, Some(&projects), pane, "go".into(), 0)
            .unwrap();
        assert_eq!(own, state.join("rewinds").join(format!("{pane}.json")));
        let _ = std::fs::remove_dir_all(&root);
    }
}
