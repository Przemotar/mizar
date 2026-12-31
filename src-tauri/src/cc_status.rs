//! B619 + B620 (one status source, D0020): what a Claude Code session is doing, for the rows of the
//! sidebar that no pane shows (Running in background, Elsewhere on this machine).
//!
//! Two readers, the documented one first:
//!   1. `claude agents --json` - "Print active sessions (interactive and background) as a JSON array
//!      and exit (for scripts; works without a terminal)", its own help. MEASURED on 2.1.332
//!      (2026-11-26, this PC): 28 rows, 8 KB, 0.9-2.0 s wall and ~1.4 s CPU per call (a node start).
//!      A row: `{pid?, id, cwd, kind: "background"|"interactive", startedAt, sessionId, name,
//!      status?: "busy"|"idle", state?: "working"|"blocked"|"done"|"stopped"|"failed"}`. `status` is
//!      there while a process lives; `state` is the background service's own word (a background
//!      session with no process keeps its last one). No `waitingFor` field on 2.1.332. `--all` adds
//!      every finished session (644 rows, 181 KB here) and is never asked for.
//!   2. `~/.claude/sessions/<pid>.json` (read by `occupancy`), the fallback: `status` busy / idle /
//!      shell, no "waits for you" vs "finished".
//!
//! The call costs a node start, so it is never on a poll's path: a listing reads the last snapshot and,
//! when the registry says a status moved since it was taken (or it is old), starts one refresh in the
//! background - at most one at a time, at least `MIN_GAP` apart. For each session the newer witness
//! wins: the snapshot's word when it was taken after the registry's last status change, else the
//! registry's.
//!
//! OSC 7501 (B620) is the pane's own live channel (`program_status`, the pane's xterm parse); it
//! covers the sessions a pane shows, these readers the rest.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::occupancy::CcProcess;

/// One row of `claude agents --json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AgentRow {
    pub id: Option<String>, // the job id: a background session uuid's first 8 hex digits
    pub session_id: String,
    pub kind: String,
    pub pid: Option<i64>,
    pub status: Option<String>,
    pub state: Option<String>,
}

/// The rows of `claude agents --json`; `None` when the text is not its array.
pub(crate) fn parse_agents_json(text: &str) -> Option<Vec<AgentRow>> {
    let rows: Vec<serde_json::Value> = serde_json::from_str(text.trim()).ok()?;
    let s = |r: &serde_json::Value, k: &str| r.get(k).and_then(|v| v.as_str()).map(str::to_string);
    Some(
        rows.iter()
            .filter_map(|r| {
                Some(AgentRow {
                    id: s(r, "id"),
                    session_id: s(r, "sessionId")?,
                    kind: s(r, "kind").unwrap_or_default(),
                    pid: r.get("pid").and_then(|v| v.as_i64()),
                    status: s(r, "status"),
                    state: s(r, "state"),
                })
            })
            .collect(),
    )
}

/// The one vocabulary the sidebar shows: `working`, `needs-you` (blocked: a question, a permission or
/// a reply it waits for), `done`, `idle`, `stopped`, `failed`; a word a newer Claude Code adds passes
/// through as written.
fn word_of_state(state: &str) -> String {
    match state {
        "blocked" => "needs-you".into(),
        other => other.to_string(),
    }
}

/// The registry's `status` (and an agents row with no `state`) in the same words.
fn word_of_status(status: &str) -> String {
    match status {
        "busy" | "shell" => "working".into(),
        other => other.to_string(),
    }
}

/// What `session_id` is doing and who said so (`agents` | `registry`), the newer witness first.
/// `taken_ms`: epoch ms the snapshot was taken.
pub(crate) fn session_state(
    session_id: &str,
    snapshot: Option<(&[AgentRow], u64)>,
    registry: &[CcProcess],
) -> Option<(String, &'static str)> {
    let reg = registry.iter().find(|p| p.session_id == session_id);
    let reg_changed_ms = reg.map_or(0, |p| p.status_updated_at.saturating_mul(1000));
    if let Some((rows, taken_ms)) = snapshot {
        if let Some(row) = rows.iter().find(|r| r.session_id == session_id) {
            // the registry moved after the snapshot: its word is the newer one
            if reg.is_none() || taken_ms >= reg_changed_ms {
                if let Some(state) = row.state.as_deref() {
                    return Some((word_of_state(state), "agents"));
                }
                if let Some(status) = row.status.as_deref() {
                    return Some((word_of_status(status), "agents"));
                }
            }
        }
    }
    reg.map(|p| (word_of_status(&p.status), "registry"))
}

/// A refresh is never closer than this to the last one. B687 (his RAM question 28.11): 10 s ran
/// the call ~3 a minute with eleven sessions (each 1.4 s, 1.1 s CPU, 234 MB: a node start); the
/// registry still gives busy / idle at once, so only "needs you" of a row no pane shows waits up
/// to a minute. Reading the job files instead was measured and refused: the call derives its
/// `state` (3 of 9 rows differ from `state.json`'s field), and that rule is not a contract.
const MIN_GAP: Duration = Duration::from_secs(60);
/// A snapshot older than this is refreshed even when the registry says nothing moved.
const MAX_AGE: Duration = Duration::from_secs(300);
/// A call that has not answered by then is killed (and the registry speaks).
const CALL_TIMEOUT: Duration = Duration::from_secs(10);

/// Should a refresh start now? `age` of the snapshot (`None` = none yet), `newest_change_ms` the
/// registry's newest status change, `taken_ms` the snapshot's time.
pub(crate) fn refresh_due(age: Option<Duration>, taken_ms: u64, newest_change_ms: u64) -> bool {
    match age {
        None => true,
        Some(a) if a < MIN_GAP => false,
        Some(a) => a >= MAX_AGE || newest_change_ms > taken_ms,
    }
}

struct Snapshot {
    rows: Vec<AgentRow>,
    at: Instant,
    taken_ms: u64,
}

#[derive(Default)]
struct Cache {
    snapshot: Option<Snapshot>,
    in_flight: bool,
    /// When the last call started (a failed one too, so a broken `claude` is not hammered).
    last_try: Option<Instant>,
}

fn cache() -> &'static Mutex<Cache> {
    static C: OnceLock<Mutex<Cache>> = OnceLock::new();
    C.get_or_init(Mutex::default)
}

fn call_agents() -> Option<Vec<AgentRow>> {
    let claude = crate::path::resolve_claude_path().ok()?;
    let mut cmd = crate::silent_command(&claude.to_string_lossy());
    crate::sessions::spawn_plan::scrub_child_env(&mut cmd);
    let mut rows = agents_rows(cmd)?;
    if let Some(dir) = crate::model::cc_user_dir() {
        let jobs = dir.join("jobs");
        settle_first_prompts(&mut rows, |job| {
            std::fs::read_to_string(jobs.join(job).join("state.json")).ok()
        });
    }
    Some(rows)
}

/// Claude Code calls a session nobody has written to since it opened `blocked` too ("send a prompt to
/// start", measured on 2.1.358): nothing of it waits for him, so its row is `idle`. The answer of
/// `claude agents` does not tell the two apart; the job's own file does, read for the blocked rows only,
/// once a snapshot.
fn settle_first_prompts(rows: &mut [AgentRow], job_state: impl Fn(&str) -> Option<String>) {
    for row in rows.iter_mut().filter(|r| r.state.as_deref() == Some("blocked")) {
        let text = row.id.as_deref().and_then(&job_state);
        if text.is_some_and(|t| waits_for_first_prompt(&t)) {
            row.state = Some("idle".into());
        }
    }
}

fn waits_for_first_prompt(state_json: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(state_json)
        .is_ok_and(|v| v.get("needs").and_then(|n| n.as_str()) == Some("send a prompt to start"))
}

/// The one `claude agents --json`: `cmd` is the `claude` to ask (env and folder set by the caller),
/// killed after `CALL_TIMEOUT`.
pub(crate) fn agents_rows(mut cmd: std::process::Command) -> Option<Vec<AgentRow>> {
    cmd.args(["agents", "--json"]);
    match crate::diagnostics::output_within(cmd, CALL_TIMEOUT) {
        Ok(out) => parse_agents_json(&String::from_utf8_lossy(&out.stdout)),
        Err(crate::diagnostics::RunFail::TimedOut) => {
            log::warn!("B619: claude agents --json did not answer within {CALL_TIMEOUT:?}");
            None
        }
        Err(crate::diagnostics::RunFail::Spawn(_)) => None,
    }
}

/// The rows to read now (the last snapshot and its time), starting one refresh in the background
/// when the registry says a status moved since (`refresh_due`).
pub(crate) fn agents_snapshot(registry: &[CcProcess]) -> Option<(Vec<AgentRow>, u64)> {
    let newest_change_ms = registry
        .iter()
        .map(|p| p.status_updated_at.saturating_mul(1000))
        .max()
        .unwrap_or(0);
    let mut c = cache().lock().ok()?;
    let age = c.last_try.map(|t| t.elapsed());
    let taken_ms = c.snapshot.as_ref().map_or(0, |s| s.taken_ms);
    let stale = c.snapshot.as_ref().map_or(true, |s| s.at.elapsed() >= MIN_GAP);
    if !c.in_flight && stale && refresh_due(age, taken_ms, newest_change_ms) {
        c.in_flight = true;
        c.last_try = Some(Instant::now());
        std::thread::spawn(|| {
            let taken_ms = crate::now_epoch_ms();
            let rows = call_agents();
            if let Ok(mut c) = cache().lock() {
                c.in_flight = false;
                if let Some(rows) = rows {
                    c.snapshot = Some(Snapshot {
                        rows,
                        at: Instant::now(),
                        taken_ms,
                    });
                }
            }
        });
    }
    c.snapshot.as_ref().map(|s| (s.rows.clone(), s.taken_ms))
}

/// Each of `ids`' state in the sidebar's words, from the one source (`None` = no witness has it).
pub(crate) fn states_for(ids: &[&str], registry: &[CcProcess]) -> Vec<Option<(String, &'static str)>> {
    let snap = agents_snapshot(registry);
    ids.iter()
        .map(|id| session_state(id, snap.as_ref().map(|(r, t)| (r.as_slice(), *t)), registry))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `claude agents --json` as 2.1.332 wrote it on 2026-11-26 (names, paths and ids replaced).
    const CAPTURED: &str = r#"[
      {"pid":64492,"id":"aaaa1111","cwd":"/mock/alpha","kind":"background","startedAt":1795642441607,"sessionId":"aaaa1111-0000-4000-8000-000000000001","name":"alpha","status":"busy","state":"working"},
      {"pid":7648,"id":"bbbb2222","cwd":"/mock/beta","kind":"background","startedAt":1795640000000,"sessionId":"bbbb2222-0000-4000-8000-000000000002","name":"beta","status":"idle","state":"blocked"},
      {"id":"cccc3333","cwd":"/mock/gamma","kind":"background","startedAt":1795600000000,"sessionId":"cccc3333-0000-4000-8000-000000000003","name":"gamma","state":"blocked"},
      {"pid":19816,"cwd":"/mock/alpha","kind":"interactive","startedAt":1795641000000,"sessionId":"dddd4444-0000-4000-8000-000000000004","name":"work","status":"busy"}
    ]"#;

    fn reg(id: &str, status: &str, changed_secs: u64) -> CcProcess {
        CcProcess {
            pid: 1,
            session_id: id.into(),
            cwd: "/mock/alpha".into(),
            status: status.into(),
            status_updated_at: changed_secs,
            started_at: 0,
            name: "alpha".into(),
            kind: "bg".into(),
            entrypoint: "cli".into(),
            job_id: None,
        }
    }

    // B619: the parser on a captured answer - a process-less background row and an interactive one too
    #[test]
    fn b619_parses_claude_agents_json() {
        let rows = parse_agents_json(CAPTURED).unwrap();
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[1].state.as_deref(), Some("blocked"));
        assert_eq!(rows[2].pid, None);
        assert_eq!(rows[3].state, None);
        assert_eq!(rows[3].status.as_deref(), Some("busy"));
        assert!(parse_agents_json("claude: unknown command").is_none());
    }

    // B619: the documented reader first, in the sidebar's words
    #[test]
    fn b619_the_agents_word_wins_when_it_is_newer() {
        let rows = parse_agents_json(CAPTURED).unwrap();
        let taken = 1_795_642_500_000;
        let snap = Some((rows.as_slice(), taken));
        let r = [reg("bbbb2222-0000-4000-8000-000000000002", "idle", 1_795_642_400)];
        assert_eq!(
            session_state("bbbb2222-0000-4000-8000-000000000002", snap, &r),
            Some(("needs-you".into(), "agents"))
        );
        // a session with no process at all is known by its last state
        assert_eq!(
            session_state("cccc3333-0000-4000-8000-000000000003", snap, &[]),
            Some(("needs-you".into(), "agents"))
        );
        // an interactive row has only a status
        assert_eq!(
            session_state("dddd4444-0000-4000-8000-000000000004", snap, &[]),
            Some(("working".into(), "agents"))
        );
    }

    // The night of 31.12: an old conversation opened and never written to stood under "needs you".
    // Its job file as 2.1.358 writes it, and one that does ask.
    #[test]
    fn a_session_that_waits_for_its_first_prompt_asks_nothing() {
        let fresh = r#"{"state":"working","detail":"(idle \u2014 send a prompt to start)","tempo":"blocked","needs":"send a prompt to start","output":null}"#;
        assert!(waits_for_first_prompt(fresh));
        let asks = r#"{"state":"blocked","tempo":"blocked","needs":"pick a fruit, then send a prompt to start over"}"#;
        assert!(!waits_for_first_prompt(asks));
        assert!(!waits_for_first_prompt(
            r#"{"state":"blocked","tempo":"blocked"}"#
        ));
        assert!(!waits_for_first_prompt("not json"));

        let mut rows = parse_agents_json(CAPTURED).unwrap();
        settle_first_prompts(&mut rows, |job| {
            (job == "bbbb2222")
                .then(|| fresh.to_string())
                .or(Some(asks.to_string()))
        });
        assert_eq!(rows[1].state.as_deref(), Some("idle"));
        assert_eq!(rows[2].state.as_deref(), Some("blocked"));
        assert_eq!(rows[0].state.as_deref(), Some("working"));
    }

    // B619: the registry moved after the snapshot (a turn began) - its word, until the next refresh
    #[test]
    fn b619_a_newer_registry_status_wins_over_an_old_snapshot() {
        let rows = parse_agents_json(CAPTURED).unwrap();
        let snap = Some((rows.as_slice(), 1_795_642_500_000));
        let r = [reg("bbbb2222-0000-4000-8000-000000000002", "busy", 1_795_642_600)];
        assert_eq!(
            session_state("bbbb2222-0000-4000-8000-000000000002", snap, &r),
            Some(("working".into(), "registry"))
        );
    }

    // B619: the fallback - no snapshot (the call failed or has not answered yet)
    #[test]
    fn b619_the_registry_speaks_without_a_snapshot() {
        let r = [reg("eeee", "idle", 5), reg("ffff", "shell", 5)];
        assert_eq!(session_state("eeee", None, &r), Some(("idle".into(), "registry")));
        assert_eq!(
            session_state("ffff", None, &r),
            Some(("working".into(), "registry"))
        );
        assert_eq!(session_state("none", None, &r), None);
    }

    // B619: the measured cost (a node start per call) keeps the call off the poll's path
    #[test]
    fn b619_refresh_cadence() {
        assert!(refresh_due(None, 0, 0));
        assert!(!refresh_due(Some(Duration::from_secs(3)), 100, 999_999));
        // B687: a status change within the minute waits for it
        assert!(!refresh_due(Some(Duration::from_secs(15)), 100, 200));
        assert!(refresh_due(Some(Duration::from_secs(61)), 100, 200));
        assert!(!refresh_due(Some(Duration::from_secs(61)), 300, 200));
        assert!(refresh_due(Some(MAX_AGE), 300, 200));
    }
}
