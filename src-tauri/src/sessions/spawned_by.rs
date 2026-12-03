//! B651: which Claude Code session started an outside session. A benchmark or a test copy runs in a
//! folder no project holds (`<tmp>/<hex>/work`), so its folder names nobody; the session that
//! started it (through a shell, a script, `claude -p`) does. That is the nearest ancestor process that
//! is itself a Claude Code session in Claude Code's registry, and that started no later than it (a
//! pid reused after its process ended must not adopt an older child).
//!
//! Cost: a pid's parent never changes, so each outside pid is looked up once; the process table is
//! read only when a pid not looked up before appears (a session starting), never on every poll.

use std::collections::{HashMap, HashSet};

use crate::occupancy::CcProcess;

/// Hops up the parent chain before giving up (shell -> script -> node -> claude is four).
const MAX_HOPS: usize = 16;

/// Per outside pid: the pid of the Claude Code session that started it, or `None` (looked, none).
static SPAWNERS: std::sync::OnceLock<parking_lot::Mutex<HashMap<i32, Option<i32>>>> =
    std::sync::OnceLock::new();

/// Pure: the nearest ancestor of `pid` in `cc` (pid -> started_at, epoch seconds) that started no
/// later than `pid`'s own session; `parents`: pid -> parent pid.
pub(crate) fn nearest_cc_ancestor(
    pid: i32,
    started_at: u64,
    parents: &HashMap<u32, u32>,
    cc: &HashMap<i32, u64>,
) -> Option<i32> {
    let mut cur = u32::try_from(pid).ok()?;
    let mut seen = HashSet::from([cur]);
    for _ in 0..MAX_HOPS {
        let parent = *parents.get(&cur)?;
        if parent == 0 || !seen.insert(parent) {
            return None;
        }
        let as_i32 = i32::try_from(parent).ok()?;
        if let Some(&their_start) = cc.get(&as_i32) {
            // 0 = the registry does not say: trust the chain
            return (started_at == 0 || their_start == 0 || their_start <= started_at).then_some(as_i32);
        }
        cur = parent;
    }
    None
}

/// The cwd of the Claude Code session that started each of `outside`, by session id (absent = none
/// found). `all`: every registry entry, this launcher's own panes included (a pane may start a test).
pub(crate) fn spawner_cwds(outside: &[CcProcess], all: &[CcProcess]) -> HashMap<String, String> {
    let memo = SPAWNERS.get_or_init(Default::default);
    let mut memo = memo.lock();
    let live: HashSet<i32> = outside.iter().map(|p| p.pid).collect();
    memo.retain(|pid, _| live.contains(pid));
    if outside.iter().any(|p| !memo.contains_key(&p.pid)) {
        let parents: HashMap<u32, u32> = crate::death_capture::processes()
            .unwrap_or_default()
            .into_iter()
            .map(|p| (p.pid, p.ppid))
            .collect();
        let cc: HashMap<i32, u64> = all.iter().map(|p| (p.pid, p.started_at)).collect();
        for p in outside {
            memo.entry(p.pid)
                .or_insert_with(|| nearest_cc_ancestor(p.pid, p.started_at, &parents, &cc));
        }
    }
    let cwd_of: HashMap<i32, &str> = all.iter().map(|p| (p.pid, p.cwd.as_str())).collect();
    outside
        .iter()
        .filter_map(|p| {
            let spawner = (*memo.get(&p.pid)?)?;
            Some((p.session_id.clone(), (*cwd_of.get(&spawner)?).to_string()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parents(pairs: &[(u32, u32)]) -> HashMap<u32, u32> {
        pairs.iter().copied().collect()
    }

    #[test]
    fn b651_the_session_up_the_chain_started_it() {
        // claude(100) -> bash(200) -> node(300) -> claude(400)
        let p = parents(&[(400, 300), (300, 200), (200, 100), (100, 1)]);
        let cc = HashMap::from([(100, 1_000), (400, 2_000)]);
        assert_eq!(nearest_cc_ancestor(400, 2_000, &p, &cc), Some(100));
    }

    #[test]
    fn b651_no_session_up_the_chain_is_none() {
        let p = parents(&[(400, 300), (300, 1)]);
        let cc = HashMap::from([(400, 2_000)]);
        assert_eq!(nearest_cc_ancestor(400, 2_000, &p, &cc), None);
    }

    #[test]
    fn b651_a_reused_pid_younger_than_the_child_adopts_nothing() {
        // the real parent ended; its pid now belongs to a session that started after the child
        let p = parents(&[(400, 100)]);
        let cc = HashMap::from([(100, 3_000), (400, 2_000)]);
        assert_eq!(nearest_cc_ancestor(400, 2_000, &p, &cc), None);
    }

    #[test]
    fn b651_a_parent_cycle_ends() {
        let p = parents(&[(400, 300), (300, 400)]);
        let cc = HashMap::from([(400, 2_000)]);
        assert_eq!(nearest_cc_ancestor(400, 2_000, &p, &cc), None);
    }
}
