//! B518 (the maintainer's pick 2026-11-17): a new session starts in Claude Code's own background (`claude --bg`)
//! and the pane shows it through `claude attach`, so another client - a phone,
//! `claude agents` - can join a working session without ending it, and the session outlives the
//! app. MEASURED on Claude Code 2.1.326 (Windows ConPTY): every flag Mizar passes reaches the
//! background session; `--bg` picks the session id itself (printed as `backgrounded · <job>`, the job
//! id being the first 8 hex digits of the uuid), so the uuid is read back from Claude Code's session
//! registry (`~/.claude/sessions/*.json`, `jobId` -> `sessionId`).
//!
//! WINDOWS: the launcher runs in a job that kills its children when it closes; `claude --bg` may
//! start Claude Code's background service, which must not die with the app (it holds every
//! background session of the machine). So it is started with the session host's flags
//! (`TRAMPOLINE_FLAGS`: detached, its own group, out of the job). A job that forbids breakaway fails
//! it (os error 5): the caller then starts the session the old way and logs why.

use super::spawn_plan::{background_start_args, background_wake_args, parse_background_job, SpawnPlan};
use std::time::Duration;

/// How long `claude --bg` may take (a cold start also starts the background service).
const START_TIMEOUT: Duration = Duration::from_secs(60);
/// How long the registry may take to list the new session after `claude --bg` answered.
const REGISTRY_WAIT: Duration = Duration::from_secs(10);

/// The started background session: its job id (for `claude attach` / `stop`) and its uuid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct BackgroundStart {
    pub job: String,
    pub uuid: String,
}

/// Start `plan` (the session's normal argv) in Claude Code's background; `resuming` keeps its
/// `--resume <uuid>`. Errors carry what Claude Code said.
pub(crate) async fn start_in_background(plan: &SpawnPlan, resuming: bool) -> Result<BackgroundStart, String> {
    start_with_args(plan, background_start_args(&plan.args, resuming), None).await
}

/// B597: wake the background session `uuid` under its own id and its saved options (no flag).
pub(crate) async fn wake_in_background(plan: &SpawnPlan, uuid: &str) -> Result<BackgroundStart, String> {
    start_with_args(plan, background_wake_args(uuid), Some(uuid)).await
}

/// B636 (report 2026-11-24-1933, MEASURED in his log): a woken background session keeps its own id,
/// but while its process boots the registry row of its job briefly names ANOTHER id (550da389 for a
/// wake of 547c2414, a transcript never written). Taking that row's id made the pane a "fork", and a
/// second later the tail saw the process "switch" back to 547c2414 and drew a /clear notice, his next
/// message unconfirmed and its reply missing. A wake whose job is the woken id's own job IS that id.
pub(crate) fn known_uuid_for(job: &str, known: Option<&str>) -> Option<String> {
    known
        .filter(|u| !job.is_empty() && u.starts_with(job))
        .map(str::to_string)
}

/// B597: Claude Code keeps `uuid` as a background session with its own saved options (its job
/// folder `~/.claude/jobs/<first 8 hex>/state.json` names that session).
pub(crate) fn keeps_saved_options(uuid: &str) -> bool {
    let Some(job) = uuid.get(..8) else { return false };
    let Some(home) = dirs::home_dir() else {
        return false;
    };
    let path = home.join(".claude").join("jobs").join(job).join("state.json");
    std::fs::read_to_string(path).is_ok_and(|text| state_names_session(&text, uuid))
}

/// B597: the job state's `sessionId` is `uuid` (a copy has a job folder of its own).
fn state_names_session(state_json: &str, uuid: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(state_json)
        .ok()
        .and_then(|v| v.get("sessionId")?.as_str().map(|s| s == uuid))
        .unwrap_or(false)
}

async fn start_with_args(
    plan: &SpawnPlan,
    args: Vec<String>,
    known: Option<&str>,
) -> Result<BackgroundStart, String> {
    // B618: which flags the background session got (the mod's --plugin-dir among them)
    log::info!(
        "B518: claude --bg flags: {}",
        args.iter()
            .filter(|a| a.starts_with("--"))
            .cloned()
            .collect::<Vec<_>>()
            .join(" ")
    );
    let program = plan.program.clone();
    let env_remove = plan.env_remove.clone();
    let env = plan.env.clone();
    let cwd = plan.cwd.clone();
    let run = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let mut cmd = std::process::Command::new(&program);
        crate::login_env::give(&mut cmd);
        cmd.args(&args).current_dir(&cwd);
        for k in &env_remove {
            cmd.env_remove(k);
        }
        for (k, v) in &env {
            cmd.env(k, v);
        }
        // B538: a session Mizar starts edits in place (no worktree first); see background_start_args
        let (k, v) = super::spawn_plan::BG_ISOLATION_ENV;
        cmd.env(k, v);
        cmd.stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(crate::host_client::TRAMPOLINE_FLAGS);
        }
        let out = cmd
            .output()
            .map_err(|e| format!("claude --bg did not start: {e}"))?;
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        if !out.status.success() {
            return Err(format!("claude --bg exited with {}: {}", out.status, text.trim()));
        }
        Ok(text)
    });
    let text = tokio::time::timeout(START_TIMEOUT, run)
        .await
        .map_err(|_| "claude --bg did not answer within 60 s".to_string())?
        .map_err(|e| format!("claude --bg task: {e}"))??;
    let job = parse_background_job(&text)
        .ok_or_else(|| format!("no job id in claude --bg's answer: {}", text.trim()))?;
    let uuid = match known_uuid_for(&job, known) {
        Some(u) => u,
        None => wait_for_uuid(&job, plan)
            .await
            .ok_or_else(|| format!("job {job} is not in Claude Code's session registry"))?,
    };
    Ok(BackgroundStart { job, uuid })
}

/// The uuid of the background session `job`. B532 (the maintainer's question 2026-11-18, MEASURED on 2.1.327):
/// the registry lists a new session ~3.2 s after `claude --bg` answered (the session process writes
/// it once it is up), while one `claude agents --json` (~1.5 s; Claude Code's background service
/// knows the id at once) already carries it. Both race; the first answer wins - about 2 s off every
/// new session's start.
async fn wait_for_uuid(job: &str, plan: &SpawnPlan) -> Option<String> {
    let t0 = std::time::Instant::now();
    let agents = {
        let program = plan.program.clone();
        let env_remove = plan.env_remove.clone();
        let env = plan.env.clone();
        let cwd = plan.cwd.clone();
        let job = job.to_string();
        tokio::task::spawn_blocking(move || {
            let mut cmd = crate::silent_command(&program.to_string_lossy());
            cmd.current_dir(&cwd);
            for k in &env_remove {
                cmd.env_remove(k);
            }
            for (k, v) in &env {
                cmd.env(k, v);
            }
            uuid_of_job(&crate::cc_status::agents_rows(cmd)?, &job)
        })
    };
    let mut agents = Some(agents);
    loop {
        if let Some(uuid) = uuid_for_job(&crate::occupancy::read_cc_registry().unwrap_or_default(), job) {
            log::info!(
                "B532: uuid of {job} from the registry after {} ms",
                t0.elapsed().as_millis()
            );
            return Some(uuid);
        }
        if agents.as_ref().is_some_and(|h| h.is_finished()) {
            if let Ok(Some(uuid)) = agents.take().expect("checked above").await {
                log::info!(
                    "B532: uuid of {job} from claude agents after {} ms",
                    t0.elapsed().as_millis()
                );
                return Some(uuid);
            }
        }
        if t0.elapsed() >= REGISTRY_WAIT {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// B532: the full session id of `job` among `claude agents --json`'s rows (MEASURED on 2.1.327:
/// `{id: <job>, sessionId: <uuid>, kind: "background", ...}`); only a uuid that starts with the job.
pub(crate) fn uuid_of_job(rows: &[crate::cc_status::AgentRow], job: &str) -> Option<String> {
    rows.iter()
        .filter(|r| r.id.as_deref() == Some(job))
        .map(|r| &r.session_id)
        .find(|s| s.starts_with(job) && s.len() == 36)
        .cloned()
}

/// The registry row whose `jobId` is `job` (or, for an older file with no `jobId`, whose uuid
/// starts with it - MEASURED: the job id is the uuid's first 8 hex digits).
pub(crate) fn uuid_for_job(procs: &[crate::occupancy::CcProcess], job: &str) -> Option<String> {
    procs
        .iter()
        .find(|p| p.job_id.as_deref() == Some(job))
        .or_else(|| {
            procs
                .iter()
                .find(|p| p.kind == "background" && p.session_id.starts_with(job))
        })
        .map(|p| p.session_id.clone())
}

/// B518: end a background session (the pane's "End session"): `claude stop <job>`, then
/// `claude rm <job>` so it leaves Claude Code's list too. Best effort; logged.
pub(crate) async fn stop_background(claude: std::path::PathBuf, job: String) {
    let _ = tokio::task::spawn_blocking(move || {
        for verb in ["stop", "rm"] {
            let mut cmd = std::process::Command::new(&claude);
            crate::login_env::give(&mut cmd);
            cmd.args([verb, job.as_str()])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW - no console flash
            }
            match cmd.output() {
                Ok(o) => log::info!(
                    "B518: claude {verb} {job}: {}",
                    String::from_utf8_lossy(&o.stdout).trim()
                ),
                Err(e) => log::warn!("B518: claude {verb} {job} failed: {e}"),
            }
        }
    })
    .await;
}

/// B523 (b): the job of a session Claude Code keeps in its background that may take the idle exit
/// of Running in background (B378) - which types `/exit` through a host of ours, and none serves
/// this one. Only on evidence, like B378: the registry says `idle` (not `busy`, not `waiting` on a
/// prompt, not a status a future Claude Code adds), and no other live process shows it (an attach
/// from a terminal or his phone: the person there decides).
pub(crate) fn idle_background_job(
    procs: &[crate::occupancy::CcProcess],
    uuid: &str,
    self_pid: i32,
    alive: &dyn Fn(i32) -> bool,
) -> Option<String> {
    let job = crate::occupancy::background_job_for(procs, uuid, self_pid, alive)?;
    let mine = || procs.iter().filter(|p| p.session_id == uuid && alive(p.pid));
    let idle = mine().any(|p| crate::occupancy::is_background_kind(&p.kind) && p.status == "idle");
    let watched = mine().any(|p| !crate::occupancy::is_background_kind(&p.kind));
    (idle && !watched).then_some(job)
}

/// B523 (the maintainer's ok 2026-11-17): the sessions Claude Code keeps in its own background that no host of
/// this launcher serves, as rows of Running in background (`host_pid` 0): Open resumes - which
/// attaches (B49) - and End stops them there. Without this a session kept from a pane whose host is
/// not the session host (macOS), or one whose host left when his phone took it, was in no list of
/// ours but Elsewhere on this machine.
pub(crate) fn cc_background_rows(
    procs: &[crate::occupancy::CcProcess],
    hosted: &std::collections::HashSet<String>,
    alive: &dyn Fn(i32) -> bool,
) -> Vec<crate::host_client::HostedSession> {
    // B841: a pane that followed its process through a `/clear` still stands for that session
    let shown_as = |p: &crate::occupancy::CcProcess| {
        let pane = crate::transcript_follow::panes_following(&p.session_id);
        pane.into_iter().next().unwrap_or_else(|| p.session_id.clone())
    };
    procs
        .iter()
        .filter(|p| crate::occupancy::is_background_kind(&p.kind) && alive(p.pid))
        .map(|p| (p, shown_as(p)))
        .filter(|(_, id)| !hosted.contains(id))
        .map(|(p, id)| crate::host_client::HostedSession {
            session_uuid: id,
            cwd: (!p.cwd.is_empty()).then(|| p.cwd.clone()),
            started_at: p.started_at.saturating_mul(1000),
            claude_pid: u32::try_from(p.pid).ok(),
            host_pid: 0,
            memory_bytes: None,
            exited: false,
            last_activity_ms: (p.status_updated_at > 0).then(|| p.status_updated_at.saturating_mul(1000)),
            in_cc_background: true,
            title: None,
            cc_state: None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{cc_background_rows, idle_background_job, uuid_for_job, uuid_of_job};
    use crate::occupancy::CcProcess;

    // E2 (B636): a wake of 547c2414 answered with job 547c2414 is 547c2414, whatever id the registry
    // row names while the process boots; a start whose job is another (a copy) still waits for its id.
    #[test]
    fn b636_a_woken_session_keeps_its_own_id() {
        let id = "547c2414-9693-4414-ad82-5802bf33ffec";
        assert_eq!(super::known_uuid_for("547c2414", Some(id)).as_deref(), Some(id));
        assert_eq!(super::known_uuid_for("9b1c0de2", Some(id)), None);
        assert_eq!(super::known_uuid_for("547c2414", None), None);
        assert_eq!(super::known_uuid_for("", Some(id)), None);
    }

    // B597: only the job state that names THIS session counts (a copy keeps a folder of its own).
    #[test]
    fn b597_the_job_state_names_the_session_it_keeps() {
        let id = "c4cdb915-619e-4514-bfe4-73782492b20c";
        let state = format!(r#"{{"sessionId":"{id}","respawnFlags":["--effort","high"]}}"#);
        assert!(super::state_names_session(&state, id));
        assert!(!super::state_names_session(
            &state,
            "c4cdb915-0000-0000-0000-000000000000"
        ));
        assert!(!super::state_names_session("not json", id));
    }

    // B523 (c): turn 0 (the preloaded context) is published after the background start, under the
    // uuid Claude Code picked - not under ours, which `--bg` ignores.
    #[test]
    fn b523_turn_zero_is_published_after_the_background_start() {
        let src = include_str!("../sessions.rs");
        let start = src
            .find("background::start_in_background(")
            .expect("the background start");
        let publish = src
            .find("observability::context_preload_events(")
            .expect("the turn-0 publish");
        assert!(publish > start, "turn 0 must go out under Claude Code's uuid");
    }

    // B523 (b): the idle exit reaches a background session no host serves - only an idle one that
    // nobody else shows.
    #[test]
    fn b523_only_an_idle_unwatched_background_session_takes_the_idle_exit() {
        let id = "c4cdb915-619e-4514-bfe4-73782492b20c";
        let bg = |status: &str| CcProcess {
            pid: 7,
            status: status.into(),
            ..proc(id, "background", Some("c4cdb915"))
        };
        let all = |_: i32| true;
        assert_eq!(
            idle_background_job(&[bg("idle")], id, 1, &all).as_deref(),
            Some("c4cdb915")
        );
        for status in ["busy", "waiting", "compacting"] {
            assert_eq!(idle_background_job(&[bg(status)], id, 1, &all), None, "{status}");
        }
        let phone = CcProcess {
            pid: 8,
            ..proc(id, "interactive", None)
        };
        assert_eq!(
            idle_background_job(&[bg("idle"), phone], id, 1, &all),
            None,
            "attached elsewhere"
        );
        assert_eq!(
            idle_background_job(&[bg("idle")], id, 1, &|_| false),
            None,
            "gone"
        );
        assert_eq!(
            idle_background_job(&[bg("idle")], "d0000000-0000-4000-8000-000000000002", 1, &all),
            None
        );
    }

    fn proc(session_id: &str, kind: &str, job: Option<&str>) -> CcProcess {
        CcProcess {
            pid: 1,
            session_id: session_id.into(),
            cwd: "/mock/alpha".into(),
            status: "idle".into(),
            status_updated_at: 0,
            started_at: 0,
            name: String::new(),
            kind: kind.into(),
            entrypoint: String::new(),
            job_id: job.map(Into::into),
        }
    }

    // B518 (MEASURED on 2.1.326): `claude --bg` prints the job id; the uuid comes from the registry.
    #[test]
    fn b518_the_uuid_of_a_job_comes_from_the_registry() {
        let procs = [
            proc("aaaaaaaa-0000-4000-8000-000000000001", "interactive", None),
            proc(
                "c4cdb915-619e-4514-bfe4-73782492b20c",
                "background",
                Some("c4cdb915"),
            ),
        ];
        assert_eq!(
            uuid_for_job(&procs, "c4cdb915").as_deref(),
            Some("c4cdb915-619e-4514-bfe4-73782492b20c")
        );
        let no_job_field = [proc("c4cdb915-619e-4514-bfe4-73782492b20c", "background", None)];
        assert_eq!(
            uuid_for_job(&no_job_field, "c4cdb915").as_deref(),
            Some("c4cdb915-619e-4514-bfe4-73782492b20c")
        );
        assert_eq!(uuid_for_job(&procs, "deadbeef"), None);
    }

    // B532: `claude agents --json` carries the new job's uuid ~2 s before the registry (2.1.327 shape).
    #[test]
    fn b532_the_uuid_of_a_job_from_claude_agents() {
        let text = r#"[
          {"pid":1,"id":"939016e7","cwd":"/mock/alpha","kind":"background","sessionId":"939016e7-4e51-41e5-9a0a-8f96a3b9d33a","status":"busy"},
          {"pid":2,"id":"41026fca","cwd":"/mock/beta","kind":"background","sessionId":"41026fca-541e-41b1-ac7b-ab9c9423c2c3","status":"idle"}
        ]"#;
        let uuid_from_agents_json = |t: &str, job: &str| {
            crate::cc_status::parse_agents_json(t).and_then(|rows| uuid_of_job(&rows, job))
        };
        assert_eq!(
            uuid_from_agents_json(text, "41026fca").as_deref(),
            Some("41026fca-541e-41b1-ac7b-ab9c9423c2c3")
        );
        assert_eq!(uuid_from_agents_json(text, "deadbeef"), None);
        assert_eq!(uuid_from_agents_json("not json", "41026fca"), None);
        let mismatched = r#"[{"id":"41026fca","sessionId":"aaaaaaaa-541e-41b1-ac7b-ab9c9423c2c3"}]"#;
        assert_eq!(
            uuid_from_agents_json(mismatched, "41026fca"),
            None,
            "a uuid that is not the job's"
        );
    }

    // B523: Claude Code's background sessions no host of ours serves are rows of Running in background.
    #[test]
    fn b523_background_sessions_without_a_host_are_listed_once() {
        let procs = [
            proc("aaaaaaaa-0000-4000-8000-000000000001", "interactive", None),
            proc(
                "c4cdb915-619e-4514-bfe4-73782492b20c",
                "background",
                Some("c4cdb915"),
            ),
            proc("d0000000-0000-4000-8000-000000000002", "bg", Some("d0000000")),
        ];
        let hosted: std::collections::HashSet<String> =
            ["d0000000-0000-4000-8000-000000000002".to_string()].into();
        let rows = cc_background_rows(&procs, &hosted, &|_| true);
        assert_eq!(
            rows.iter().map(|r| r.session_uuid.as_str()).collect::<Vec<_>>(),
            ["c4cdb915-619e-4514-bfe4-73782492b20c"]
        );
        assert!(rows[0].in_cc_background && rows[0].host_pid == 0);
        assert!(cc_background_rows(&procs, &Default::default(), &|_| false).is_empty());
        // B841: the pane of c4cdb915 followed a `/clear` into 0e000000: one session, the pane's
        let cleared = [proc(
            "0e000000-0000-4000-8000-000000000003",
            "bg",
            Some("f4cdb915"),
        )];
        let pane = "f4cdb915-619e-4514-bfe4-73782492b20c";
        crate::transcript_follow::set(pane, "0e000000-0000-4000-8000-000000000003");
        assert_eq!(
            cc_background_rows(&cleared, &Default::default(), &|_| true)[0].session_uuid,
            pane
        );
        assert!(cc_background_rows(&cleared, &[pane.to_string()].into(), &|_| true).is_empty());
        crate::transcript_follow::forget(pane);
    }
}
