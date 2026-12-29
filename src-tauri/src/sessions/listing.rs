//! Listing sessions: the live ones in this launcher, the ones running in a session host, and ending one.
//! B83: split out of `sessions.rs`; every item is re-exported from `crate::sessions`.

use super::*;

/// T1371 G2: enumerate the LIVE session registry — the single authoritative answer to
/// "which sessions run right now". Fixes the grid/tabsStore/disk split-brain (the grid can
/// ask the backend instead of inferring) and is the exact payload the future
/// `/orchestrator/sessions` route serves.
#[derive(serde::Serialize, Clone)]
pub struct ActiveSession {
    pub session_id: String,
    pub agent_id: String,
    pub working_dir: String,
    pub state: &'static str,
    pub spawned_at: String,
    /// B492: when the Claude Code process behind it started; None = unknown (no cutoff).
    pub process_started_at: Option<String>,
    /// B433: in Remote Control (started with it, or joined from the pane's menu).
    pub remote_control: bool,
}

pub(crate) fn session_state_label(state: SessionState) -> &'static str {
    match state {
        SessionState::Active => "active",
        SessionState::PausedExternal => "paused-external",
        SessionState::Crashed => "crashed",
    }
}

/// B686: off the main thread (`async`): it takes the registry's and every session's lock, and a
/// sync command waits on them ON the main thread, where every IPC call of the app is answered.
#[tauri::command(async)]
pub fn list_active_sessions(app: tauri::AppHandle) -> Vec<ActiveSession> {
    use tauri::Manager;
    active_sessions(&app.state::<SessionRegistry>())
}

/// The registry's sessions, oldest first.
pub fn active_sessions(registry: &SessionRegistry) -> Vec<ActiveSession> {
    let guard = registry.sessions.lock();
    let mut out: Vec<ActiveSession> = guard
        .iter()
        .map(|(id, handle)| {
            let h = handle.lock();
            let state = *h.state.lock();
            ActiveSession {
                session_id: id.clone(),
                agent_id: h.agent_id.clone(),
                working_dir: h.working_dir.clone(),
                state: session_state_label(state),
                spawned_at: h.spawned_at.clone(),
                process_started_at: h.process_started_at.clone(),
                remote_control: h.remote_control,
            }
        })
        .collect();
    out.sort_by(|a, b| a.spawned_at.cmp(&b.spawned_at));
    out
}

/// B459 (owner 2026-11-05: "all Claude Code sessions of the machine, not only what Mizar starts"):
/// a live Claude Code process this launcher did not start, from Claude Code's own registry. Sessions
/// a host of this launcher keeps are dropped by the frontend, which has that list already.
#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
pub struct MachineSession {
    pub session_uuid: String,
    pub pid: i32,
    pub cwd: String,
    /// `busy` | `idle` | whatever a later Claude Code writes.
    pub status: String,
    /// Claude Code's own name for the process (derived from the folder unless renamed).
    pub name: String,
    pub kind: String,
    pub entrypoint: String,
    /// Epoch ms; 0 = the registry does not say.
    pub started_at: u64,
    /// The transcript's `/rename` or generated title; `None` before Claude Code wrote one.
    pub title: Option<String>,
    /// B619: what it is doing, from the one status source (`cc_status`); `None` = only `status` is known.
    pub state: Option<String>,
    /// B651: the folder of the Claude Code session that started this one (the nearest ancestor
    /// process that is a session); `None` = a person or a program no session ran started it.
    pub spawned_by_cwd: Option<String>,
}

/// B459: who is left once this launcher's own and the dead are gone (a crashed process leaves its
/// file), oldest first, one row per session. Pure; `alive` injected.
pub(crate) fn outside_processes(
    procs: &[crate::occupancy::CcProcess],
    self_pid: i32,
    own_ids: &std::collections::HashSet<String>,
    own_pids: &std::collections::HashSet<i32>,
    alive: &dyn Fn(i32) -> bool,
) -> Vec<crate::occupancy::CcProcess> {
    let mut out: Vec<crate::occupancy::CcProcess> = procs
        .iter()
        .filter(|p| p.pid != self_pid && !own_pids.contains(&p.pid) && !own_ids.contains(&p.session_id))
        .filter(|p| alive(p.pid))
        .cloned()
        .collect();
    out.sort_by_key(|p| (p.started_at, p.pid));
    let mut seen = std::collections::HashSet::new();
    out.retain(|p| seen.insert(p.session_id.clone()));
    out
}

/// The generated titles already found: that one sits near the head of a transcript and never
/// changes, so the 15 s poll does not rescan it. Holds the live sessions only.
static OUTSIDE_TITLES: std::sync::OnceLock<parking_lot::Mutex<std::collections::HashMap<String, String>>> =
    std::sync::OnceLock::new();

/// B459: the title a Recent row would show, from the transcript Claude Code files for `cwd`.
fn outside_title(projects_root: &std::path::Path, p: &crate::occupancy::CcProcess) -> Option<String> {
    session_title(projects_root, &p.cwd, &p.session_id)
}

/// B459 / B540: a live session's name from its transcript: the newest `/rename`, else Claude Code's
/// generated title (memoised: it never changes).
pub(crate) fn session_title(projects_root: &std::path::Path, cwd: &str, session_id: &str) -> Option<String> {
    let dir = crate::path::sanitize_claude_project_dir(cwd);
    let path = projects_root.join(dir).join(format!("{session_id}.jsonl"));
    if !path.is_file() {
        return None;
    }
    if let Some(renamed) = crate::resume::read_tail_custom_title(&path) {
        return Some(renamed);
    }
    let memo = OUTSIDE_TITLES.get_or_init(Default::default);
    if let Some(known) = memo.lock().get(session_id) {
        return Some(known.clone());
    }
    let found = crate::resume::read_head_ai_title(&path)?;
    memo.lock().insert(session_id.to_string(), found.clone());
    Some(found)
}

/// B550: a process a program drives through the SDK or `claude -p` (`entrypoint` `sdk-cli`, `sdk-ts`,
/// ...), not a person at a terminal.
pub(crate) fn is_headless_entrypoint(entrypoint: &str) -> bool {
    entrypoint.starts_with("sdk")
}

/// B550 (owner 2026-11-19, 'sessions without transcripts - strange'): an eval script's
/// `claude -p --no-session-persistence` runs register as live sessions but never write a transcript,
/// so a row could neither be read nor taken over (a take over would end the script's run). A headless
/// process with no transcript on disk is left out; one that writes a transcript stays. Pure.
pub(crate) fn drop_headless_without_transcript(
    procs: Vec<crate::occupancy::CcProcess>,
    has_transcript: &dyn Fn(&crate::occupancy::CcProcess) -> bool,
) -> Vec<crate::occupancy::CcProcess> {
    procs
        .into_iter()
        .filter(|p| !is_headless_entrypoint(&p.entrypoint) || has_transcript(p))
        .collect()
}

fn transcript_path(projects_root: &std::path::Path, p: &crate::occupancy::CcProcess) -> std::path::PathBuf {
    let dir = crate::path::sanitize_claude_project_dir(&p.cwd);
    projects_root.join(dir).join(format!("{}.jsonl", p.session_id))
}

fn machine_sessions(
    own_ids: &std::collections::HashSet<String>,
    own_pids: &std::collections::HashSet<i32>,
) -> Vec<MachineSession> {
    let Some(procs) = crate::occupancy::read_cc_registry() else {
        return Vec::new();
    };
    let self_pid = std::process::id() as i32;
    let projects_root = dirs::home_dir().map(|h| h.join(".claude").join("projects"));
    let outside = drop_headless_without_transcript(
        outside_processes(&procs, self_pid, own_ids, own_pids, &crate::occupancy::pid_alive),
        &|p| {
            projects_root
                .as_deref()
                .is_some_and(|root| transcript_path(root, p).is_file())
        },
    );
    if let Some(memo) = OUTSIDE_TITLES.get() {
        memo.lock()
            .retain(|id, _| outside.iter().any(|p| &p.session_id == id));
    }
    let ids: Vec<&str> = outside.iter().map(|p| p.session_id.as_str()).collect();
    let states = crate::cc_status::states_for(&ids, &procs);
    let mut spawners = super::spawned_by::spawner_cwds(&outside, &procs);
    outside
        .into_iter()
        .zip(states)
        .map(|(p, st)| MachineSession {
            state: st.map(|(word, _)| word),
            spawned_by_cwd: spawners.remove(&p.session_id),
            title: projects_root.as_deref().and_then(|root| outside_title(root, &p)),
            session_uuid: p.session_id,
            pid: p.pid,
            cwd: p.cwd,
            status: p.status,
            name: p.name,
            kind: p.kind,
            entrypoint: p.entrypoint,
            started_at: p.started_at * 1000,
        })
        .collect()
}

#[tauri::command]
pub async fn list_machine_sessions(
    registry: State<'_, SessionRegistry>,
) -> Result<Vec<MachineSession>, String> {
    let (own_ids, own_pids) = {
        let guard = registry.sessions.lock();
        let mut ids = std::collections::HashSet::new();
        let mut pids = std::collections::HashSet::new();
        for (id, handle) in guard.iter() {
            let h = handle.lock();
            ids.insert(id.clone());
            ids.insert(h.session_uuid.clone());
            if let Some(pid) = h.child_pid() {
                pids.insert(pid);
            }
        }
        (ids, pids)
    };
    tauri::async_runtime::spawn_blocking(move || machine_sessions(&own_ids, &own_pids))
        .await
        .map_err(|e| format!("listing the machine's sessions failed: {e}"))
}

/// B461: a session a pane of this launcher runs that a later process resumed elsewhere.
#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
pub struct ContinuedElsewhere {
    /// The pane's session id, as `list_active_sessions` gives it.
    pub session_id: String,
    pub pid: i32,
    pub entrypoint: String,
    /// The pane's own claude waits for input: its turn has ended, it may let go.
    pub own_idle: bool,
}

/// B461: one pane as `continued_elsewhere` reads it.
pub(crate) struct PaneProcess {
    pub session_id: String,
    pub uuid: String,
    /// Epoch seconds the pane's session started or was attached.
    pub spawned_secs: u64,
    pub own_pids: std::collections::HashSet<i32>,
}

/// B461: which panes have a second live process on their session. Only a process that came AFTER the
/// pane counts (a pane opened beside a live one on the maintainer's word is not one to close), and only when the
/// pane's own process is among the holders: never close on a guess. Pure; `alive` injected.
pub(crate) fn continued_elsewhere(
    procs: &[crate::occupancy::CcProcess],
    panes: &[PaneProcess],
    self_pid: i32,
    alive: &dyn Fn(i32) -> bool,
    same: &dyn Fn(&crate::occupancy::CcProcess) -> bool,
) -> Vec<ContinuedElsewhere> {
    let mut out = Vec::new();
    for pane in panes {
        let holders: Vec<&crate::occupancy::CcProcess> = procs
            .iter()
            .filter(|p| p.session_id == pane.uuid && p.pid != self_pid && alive(p.pid))
            .collect();
        let Some(own) = holders.iter().find(|p| pane.own_pids.contains(&p.pid)) else {
            continue;
        };
        let foreign = holders
            .iter()
            .find(|p| !pane.own_pids.contains(&p.pid) && p.started_at > pane.spawned_secs && same(p));
        if let Some(f) = foreign {
            out.push(ContinuedElsewhere {
                session_id: pane.session_id.clone(),
                pid: f.pid,
                entrypoint: f.entrypoint.clone(),
                own_idle: own.status == "idle",
            });
        }
    }
    out
}

#[tauri::command]
pub async fn list_continued_elsewhere(
    app: tauri::AppHandle,
    registry: State<'_, SessionRegistry>,
) -> Result<Vec<ContinuedElsewhere>, String> {
    let mut panes: Vec<PaneProcess> = {
        let guard = registry.sessions.lock();
        guard
            .iter()
            .map(|(id, handle)| {
                let h = handle.lock();
                PaneProcess {
                    session_id: id.clone(),
                    uuid: h.session_uuid.clone(),
                    spawned_secs: chrono::DateTime::parse_from_rfc3339(&h.spawned_at)
                        .map(|t| t.timestamp().max(0) as u64)
                        .unwrap_or(u64::MAX),
                    own_pids: h.child_pid().into_iter().collect(),
                }
            })
            .collect()
    };
    let home = session_host_home(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let procs = crate::occupancy::read_cc_registry().unwrap_or_default();
        let alive = &crate::occupancy::pid_alive;
        let doubled = |uuid: &str| {
            procs
                .iter()
                .filter(|p| p.session_id == uuid && alive(p.pid))
                .count()
                > 1
        };
        // The usual answer costs one read of the registry: the hosts are asked only about a doubled one.
        panes.retain(|p| doubled(&p.uuid));
        if panes.is_empty() {
            return Vec::new();
        }
        if let Some(home) = home {
            for h in crate::host_client::list_hosted(&home) {
                if let (Some(pane), Some(pid)) =
                    (panes.iter_mut().find(|p| p.uuid == h.session_uuid), h.claude_pid)
                {
                    pane.own_pids.insert(pid as i32);
                }
            }
        }
        let same = |p: &crate::occupancy::CcProcess| {
            crate::session_liveness::same_claude(
                p.started_at,
                crate::session_liveness::process_identity(p.pid),
            )
        };
        continued_elsewhere(&procs, &panes, std::process::id() as i32, alive, &same)
    })
    .await
    .map_err(|e| format!("reading the session registry failed: {e}"))
}

/// B459: the processes to end before a pane takes `uuid`, whoever started them. A working one is a
/// refusal unless `force`: only the owner's "Now" cuts a turn. Pure; `alive` injected.
pub(crate) fn holders_to_end(
    procs: &[crate::occupancy::CcProcess],
    uuid: &str,
    self_pid: i32,
    force: bool,
    alive: &dyn Fn(i32) -> bool,
) -> Result<Vec<crate::occupancy::CcProcess>, String> {
    let holders: Vec<&crate::occupancy::CcProcess> = procs
        .iter()
        .filter(|p| p.session_id == uuid && p.pid != self_pid && alive(p.pid))
        .collect();
    if let Some(busy) = holders.iter().find(|p| !force && p.status != "idle") {
        return Err(format!("process {} is {}, not idle", busy.pid, busy.status));
    }
    Ok(holders.into_iter().cloned().collect())
}

fn end_outside_blocking(
    uuid: &str,
    force: bool,
    own_pids: &std::collections::HashSet<i32>,
) -> Result<bool, String> {
    let self_pid = std::process::id() as i32;
    let read = || {
        let procs = crate::occupancy::read_cc_registry()
            .ok_or_else(|| "Claude Code's session registry is not readable".to_string())?;
        holders_to_end(&procs, uuid, self_pid, force, &crate::occupancy::pid_alive)
    };
    let holders = read()?;
    // All of them are checked before any is ended: the check takes a second per process.
    for p in &holders {
        if own_pids.contains(&p.pid) {
            return Err("this launcher runs that session".to_string());
        }
        // A killed claude leaves its file and pids are reused: only that very claude is ever ended.
        let identity = crate::session_liveness::process_identity(p.pid);
        if !crate::session_liveness::same_claude(p.started_at, identity) {
            return Err(format!(
                "process {} is not the Claude Code that registered this session",
                p.pid
            ));
        }
    }
    // The checks took time, and a turn may have started: the rule is asked again, last.
    let pids: Vec<i32> = read()?.iter().map(|p| p.pid).collect();
    if pids.iter().any(|pid| !holders.iter().any(|h| h.pid == *pid)) {
        return Err("another process joined this session".to_string());
    }
    for pid in &pids {
        crate::session_liveness::stop_process(*pid);
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        if !pids.iter().any(|p| crate::occupancy::pid_alive(*p)) {
            return Ok(true);
        }
        if std::time::Instant::now() >= deadline {
            return Ok(false);
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// B459: end the process that holds a session this launcher does not run, so a pane can take it: an
/// idle one, or with `force` a working one (its turn is cut, not finished).
/// `true` = measurably gone. The session itself stays: it is its transcript.
#[tauri::command]
pub async fn end_outside_session(
    app: tauri::AppHandle,
    registry: State<'_, SessionRegistry>,
    session_id: String,
    force: bool,
) -> Result<bool, String> {
    let (own, mut own_pids) = {
        let guard = registry.sessions.lock();
        let mut pids = std::collections::HashSet::new();
        let mut own = false;
        for (id, handle) in guard.iter() {
            let h = handle.lock();
            own = own || id == &session_id || h.session_uuid == session_id;
            pids.extend(h.child_pid());
        }
        (own, pids)
    };
    if own {
        return Err("this launcher runs that session".to_string());
    }
    let home = session_host_home(&app);
    let uuid = session_id.clone();
    let ended = tauri::async_runtime::spawn_blocking(move || {
        // The sessions our hosts keep are ours too, whatever the frontend's list said at that moment.
        for h in home.iter().flat_map(|home| crate::host_client::list_hosted(home)) {
            if h.session_uuid == uuid {
                return Err("this launcher runs that session".to_string());
            }
            own_pids.extend(h.claude_pid.map(|p| p as i32));
        }
        end_outside_blocking(&uuid, force, &own_pids)
    })
    .await
    .map_err(|e| format!("ending session {session_id} failed: {e}"))?;
    log::info!("end_outside_session uuid={session_id}: {ended:?}");
    ended
}

/// B3 (s813-batch): what `close_session` actually did.
///
/// It used to return a bare `Ok(())` for all three outcomes — killed, unknown id, and kill-failed —
/// so a caller could not tell "the process is gone" from "there was nothing there" from "a live
/// claude is still holding that checkout". Additive: existing callers that ignore the value are
/// unaffected (`tauri.ts` closeSession is untyped, `tabsStore` awaits and discards).
/// T1872 (owner s851 09:15): the sessions a host of this launcher keeps alive - the relaunched
/// launcher's "Running in background" list. The frontend drops the ones a pane already shows.
#[tauri::command]
pub async fn list_background_sessions(
    app: tauri::AppHandle,
) -> Result<Vec<crate::host_client::HostedSession>, String> {
    let home = session_host_home(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let mut rows = home
            .map(|h| crate::host_client::list_hosted(&h))
            .unwrap_or_default();
        // B523: and the sessions Claude Code keeps in its own background that no host serves.
        let hosted: std::collections::HashSet<String> = rows.iter().map(|r| r.session_uuid.clone()).collect();
        let procs = crate::occupancy::read_cc_registry().unwrap_or_default();
        rows.extend(super::background::cc_background_rows(
            &procs,
            &hosted,
            &crate::occupancy::pid_alive,
        ));
        // B619: and what it is doing, from the one status source
        let ids: Vec<&str> = rows.iter().map(|r| r.session_uuid.as_str()).collect();
        let states = crate::cc_status::states_for(&ids, &procs);
        for (r, st) in rows.iter_mut().zip(states) {
            r.cc_state = st.map(|(word, _)| word);
        }
        // B540: each row carries its session's name, so a session is found by what it is called
        if let Some(root) = dirs::home_dir().map(|h| h.join(".claude").join("projects")) {
            for r in rows.iter_mut() {
                if let Some(cwd) = r.cwd.as_deref() {
                    r.title = session_title(&root, cwd, &r.session_uuid);
                }
            }
        }
        rows
    })
    .await
    .map_err(|e| format!("listing the session hosts failed: {e}"))
}

/// T1872: End a background session - its `claude` and its host. `true` = measurably gone.
#[tauri::command]
pub async fn end_background_session(
    app: tauri::AppHandle,
    registry: State<'_, SessionRegistry>,
    session_id: String,
) -> Result<bool, String> {
    let Some(home) = session_host_home(&app) else {
        return Ok(false);
    };
    registry.closed.lock().insert(session_id.clone());
    // B518: a session kept in Claude Code's background ends there too.
    let background_job = crate::occupancy::cc_background_job(&session_id);
    let uuid = session_id.clone();
    let ended = tauri::async_runtime::spawn_blocking(move || crate::host_client::end_hosted(&home, &uuid))
        .await
        .map_err(|e| format!("ending session {session_id} failed: {e}"))?;
    log::info!("end_background_session uuid={session_id}: ended={ended}");
    if let Some(job) = background_job {
        if let Ok(claude) = resolve_claude_path() {
            super::background::stop_background(claude, job).await;
        }
        return Ok(true);
    }
    Ok(ended)
}

/// B378: the keys of a background session's `/exit`: the bytes a pane's submit of `/exit` puts on
/// the wire (`submit_bytes`, bracketed, then Enter after the gap). Five bytes on one line are one
/// bracketed write whatever the ConPTY does with the markers (`pty::submit_is_typed`), and a
/// session that ran in the background for hours drew its prompt long ago (T1874: a re-attached
/// session starts bracketed).
pub(super) fn exit_keys<W: std::io::Write + ?Sized>(
    w: &mut W,
    timing: &SubmitTiming,
    session: &str,
) -> Result<bool, String> {
    submit_bytes(
        w,
        crate::pty::WriteDisposition::SubmitBracketed,
        "/exit",
        None,
        true,
        timing,
        session,
    )
}

/// B378: why `exit_background_session` must not even look at this session: an id that is not a
/// session uuid (it would become part of a pipe or tmux target name), or one a pane of this launcher
/// shows (then it is not in the background, and the person in front of it decides).
pub(super) fn exit_target_refusal(session_id: &str, shown_in_a_pane: bool) -> Option<&'static str> {
    if !crate::host_protocol::is_session_uuid(session_id) {
        return Some("not a session id");
    }
    shown_in_a_pane.then_some("a pane shows it")
}

/// B378: the screen verdict as `type_into_hosted` / `submit_if_hosted` take it.
fn screen_allows_exit(screen: &crate::idle_exit::Screen) -> Result<(), String> {
    match crate::idle_exit::exit_screen_refusal(screen) {
        None => Ok(()),
        Some(why) => Err(format!("left alone: {why}")),
    }
}

/// B378 (owner's pick 2026-10-26): end an idle background session the way a person would - type
/// `/exit` into it - so Claude Code closes on its own terms. Never a kill. It LOOKS first (the
/// host's replay on Windows, `capture-pane` on tmux) and types only onto the idle composer with an
/// empty input row (`idle_exit::exit_screen_refusal`): a permission prompt, a menu, a draft or a
/// running turn is left alone. `true` = the keys were written (Claude Code then exits and its host
/// follows); `false` = left alone (see the log for why), or no host of this launcher serves it.
/// B523 (b): a session Claude Code keeps in its own background, served by no host of ours, ends
/// there with `claude stop` when its registry entry says idle and nobody else shows it.
#[tauri::command]
pub async fn exit_background_session(
    app: tauri::AppHandle,
    registry: State<'_, SessionRegistry>,
    session_id: String,
) -> Result<bool, String> {
    let shown = registry.sessions.lock().contains_key(&session_id);
    if let Some(why) = exit_target_refusal(&session_id, shown) {
        log::info!("exit_background_session {session_id:?}: left alone, {why}");
        return Ok(false);
    }
    let home = session_host_home(&app);
    let uuid = session_id.clone();
    // Review 2026-10-27: a pane may open the session during the ~1.5 s quiet wait; the registry is
    // asked again right before the keys go, so /exit never lands in a pane he just opened.
    let app2 = app.clone();
    let free_id = session_id.clone();
    let still_free = move || {
        use tauri::Manager;
        !app2
            .state::<SessionRegistry>()
            .sessions
            .lock()
            .contains_key(&free_id)
    };
    let typed = tauri::async_runtime::spawn_blocking(move || {
        // The Windows session host first (a no-op elsewhere), then tmux (macOS; a no-op without it).
        let hosted = home.is_some_and(|home| {
            crate::host_client::type_into_hosted(
                &home,
                &uuid,
                |replay, cols, rows| {
                    screen_allows_exit(&crate::idle_exit::Screen::from_vt_bytes(replay, cols, rows))
                },
                |w| {
                    if !still_free() {
                        return Ok(false);
                    }
                    exit_keys(w, &SUBMIT_TIMING, &uuid)
                },
            )
        });
        hosted
            || crate::tmux_host::submit_if_hosted(
                &uuid,
                "/exit",
                SUBMIT_TIMING.enter_gap,
                |capture| screen_allows_exit(&crate::idle_exit::Screen::from_tmux_capture(capture)),
                &still_free,
            )
    })
    .await
    .map_err(|e| format!("typing /exit into session {session_id} failed: {e}"))?;
    log::info!("exit_background_session uuid={session_id}: typed={typed}");
    if typed {
        return Ok(true);
    }
    // B523 (b): no host of ours serves a session kept in Claude Code's own background: an idle one
    // nobody shows ends there (`claude stop`; its transcript stays, Open resumes it).
    let job = crate::occupancy::read_cc_registry().and_then(|procs| {
        super::background::idle_background_job(
            &procs,
            &session_id,
            std::process::id() as i32,
            &crate::occupancy::pid_alive,
        )
    });
    let (Some(job), true) = (job, still_free_now(&app, &session_id)) else {
        return Ok(false);
    };
    let claude = resolve_claude_path()?;
    log::info!(
        "exit_background_session uuid={session_id}: idle in Claude Code's background, stopping job {job}"
    );
    super::background::stop_background(claude, job).await;
    Ok(true)
}

/// B523 (b): is the session still in no pane of this launcher (asked right before it is stopped)?
fn still_free_now(app: &tauri::AppHandle, session_id: &str) -> bool {
    use tauri::Manager;
    !app.state::<SessionRegistry>()
        .sessions
        .lock()
        .contains_key(session_id)
}

#[cfg(test)]
mod b378_tests {
    use super::*;

    /// B378: `/exit` reaches a host as a pane's own submit - the keys that empty the line (B938), the
    /// paste, then a separate Enter - each in one `INPUT` frame.
    #[test]
    fn the_exit_keys_empty_the_line_then_a_bracketed_exit_then_enter_each_in_one_input_frame() {
        use crate::host_protocol::{encode_frame, FrameType};
        let now = SubmitTiming {
            enter_gap: std::time::Duration::ZERO,
            slice_gap: std::time::Duration::ZERO,
        };
        let mut w = crate::host_client::InputFrames(Vec::new());
        assert_eq!(exit_keys(&mut w, &now, "s"), Ok(true));
        assert_eq!(
            w.0,
            [
                encode_frame(FrameType::Input, &crate::pty::empty_input_line_keys()),
                encode_frame(FrameType::Input, b"\x1b[200~/exit\x1b[201~"),
                encode_frame(FrameType::Input, b"\r"),
            ]
            .concat()
        );
    }

    /// B378: an id that is not a session uuid never reaches a pipe or tmux name; a session a pane
    /// shows is not in the background.
    #[test]
    fn the_command_refuses_a_non_uuid_id_and_a_session_a_pane_shows() {
        let uuid = "e685864b-0467-45a9-8133-e6db1348949a";
        assert_eq!(exit_target_refusal(uuid, false), None);
        assert_eq!(exit_target_refusal(uuid, true), Some("a pane shows it"));
        for bad in [
            "",
            "../token",
            "lc-x:0",
            "e685864b-0467-45a9-8133-e6db1348949a;kill",
            "abc",
        ] {
            assert_eq!(
                exit_target_refusal(bad, false),
                Some("not a session id"),
                "{bad:?}"
            );
        }
    }
}

#[cfg(test)]
mod machine_session_tests {
    use super::{
        continued_elsewhere, drop_headless_without_transcript, holders_to_end, outside_processes, PaneProcess,
    };
    use crate::occupancy::CcProcess;
    use std::collections::HashSet;

    fn cc(pid: i32, id: &str, started_at: u64) -> CcProcess {
        CcProcess {
            pid,
            session_id: id.into(),
            cwd: "/mock/alpha".into(),
            status: "busy".into(),
            status_updated_at: 0,
            started_at,
            name: "alpha-01".into(),
            kind: "interactive".into(),
            entrypoint: "sdk-cli".into(),
            job_id: None,
        }
    }

    #[test]
    fn this_launchers_own_and_the_dead_are_left_out_and_the_oldest_leads() {
        let procs = [
            cc(1, "self", 5),
            cc(2, "own-id", 5),
            cc(3, "own-pid", 5),
            cc(4, "dead", 5),
            cc(5, "new", 9),
            cc(6, "old", 2),
        ];
        let ids = HashSet::from(["own-id".to_string()]);
        let pids = HashSet::from([3]);
        let out = outside_processes(&procs, 1, &ids, &pids, &|pid| pid != 4);
        let got: Vec<&str> = out.iter().map(|p| p.session_id.as_str()).collect();
        assert_eq!(got, ["old", "new"]);
    }

    #[test]
    fn a_headless_run_without_a_transcript_is_not_a_row() {
        // B550: an eval's `claude -p --no-session-persistence` (sdk-cli, no transcript) is left out; a
        // headless run that writes one, and a terminal session without one yet, stay.
        let mut eval_run = cc(11, "eval", 1);
        eval_run.entrypoint = "sdk-cli".into();
        let mut sdk_app = cc(12, "app", 2);
        sdk_app.entrypoint = "sdk-ts".into();
        let mut fresh = cc(13, "fresh", 3);
        fresh.entrypoint = "cli".into();
        let kept =
            drop_headless_without_transcript(vec![eval_run, sdk_app, fresh], &|p| p.session_id == "app");
        let ids: Vec<&str> = kept.iter().map(|p| p.session_id.as_str()).collect();
        assert_eq!(ids, ["app", "fresh"]);
    }

    #[test]
    fn a_session_held_by_two_processes_is_one_row() {
        let procs = [cc(5, "same", 9), cc(6, "same", 2)];
        let out = outside_processes(&procs, 1, &HashSet::new(), &HashSet::new(), &|_| true);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].pid, 6);
    }

    #[test]
    fn a_take_over_ends_idle_holders_of_any_origin_and_never_cuts_a_turn() {
        let idle = |pid, entrypoint: &str| CcProcess {
            status: "idle".into(),
            entrypoint: entrypoint.into(),
            ..cc(pid, "s", 1)
        };
        let procs = [
            idle(2, "cli"),
            idle(3, "sdk-cli"),
            idle(4, "cli"),
            cc(9, "other", 1),
        ];
        assert_eq!(
            pids(holders_to_end(&procs, "s", 1, false, &|pid| pid != 4)),
            Ok(vec![2, 3])
        );
        assert_eq!(
            pids(holders_to_end(&procs, "s", 2, false, &|pid| pid != 4)),
            Ok(vec![3])
        );
        assert_eq!(
            pids(holders_to_end(&procs, "gone", 1, false, &|_| true)),
            Ok(vec![])
        );
        let working = [idle(2, "cli"), cc(3, "s", 1)];
        assert!(holders_to_end(&working, "s", 1, false, &|_| true)
            .unwrap_err()
            .contains("busy"));
    }

    fn pids(r: Result<Vec<CcProcess>, String>) -> Result<Vec<i32>, String> {
        r.map(|v| v.iter().map(|p| p.pid).collect())
    }

    fn pane(own: &[i32]) -> PaneProcess {
        PaneProcess {
            session_id: "pane".into(),
            uuid: "s".into(),
            spawned_secs: 100,
            own_pids: own.iter().copied().collect(),
        }
    }

    #[test]
    fn a_later_process_on_a_panes_session_is_found_with_the_panes_own_state() {
        let own = CcProcess {
            status: "idle".into(),
            ..cc(2, "s", 101)
        };
        let found = continued_elsewhere(
            &[own.clone(), cc(3, "s", 200)],
            &[pane(&[2])],
            1,
            &|_| true,
            &|_| true,
        );
        assert_eq!(found.len(), 1);
        assert_eq!(
            (found[0].session_id.as_str(), found[0].pid, found[0].own_idle),
            ("pane", 3, true)
        );
        let busy = continued_elsewhere(
            &[cc(2, "s", 101), cc(3, "s", 200)],
            &[pane(&[2])],
            1,
            &|_| true,
            &|_| true,
        );
        assert!(!busy[0].own_idle);
    }

    #[test]
    fn nothing_is_claimed_on_a_guess() {
        let procs = [cc(2, "s", 101), cc(3, "s", 200)];
        // the pane's own process is not among the holders: which one is it?
        assert!(continued_elsewhere(&procs, &[pane(&[9])], 1, &|_| true, &|_| true).is_empty());
        // the pane was opened beside a process that already ran
        let earlier = [cc(2, "s", 101), cc(3, "s", 50)];
        assert!(continued_elsewhere(&earlier, &[pane(&[2])], 1, &|_| true, &|_| true).is_empty());
        // the other one is dead, or is another session
        assert!(continued_elsewhere(&procs, &[pane(&[2])], 1, &|pid| pid != 3, &|_| true).is_empty());
        assert!(continued_elsewhere(
            &[cc(2, "s", 101), cc(3, "x", 200)],
            &[pane(&[2])],
            1,
            &|_| true,
            &|_| true
        )
        .is_empty());
    }

    #[test]
    fn a_reused_pid_is_not_a_session_elsewhere() {
        let procs = [cc(2, "s", 101), cc(3, "s", 200)];
        assert!(continued_elsewhere(&procs, &[pane(&[2])], 1, &|_| true, &|_| false).is_empty());
    }

    #[test]
    fn only_the_very_claude_that_registered_counts() {
        use crate::session_liveness::same_claude;
        let claude = |line: &str, at| Some((line.to_string(), at));
        assert!(same_claude(
            1000,
            claude(r#"C:\mock\.local\bin\claude.EXE -p --resume x"#, 998)
        ));
        assert!(same_claude(
            1000,
            claude("node /opt/lib/@anthropic-ai/claude-code/cli.js", 1001)
        ));
        // the pid went to something else, or to a claude started later
        assert!(!same_claude(
            1000,
            claude(r#"C:\mock\claude-session-host.exe"#, 1000)
        ));
        assert!(!same_claude(
            1000,
            claude(r#"node C:\mock\claude-projects\app\server.js"#, 1000)
        ));
        assert!(!same_claude(1000, claude(r#"C:\mock\Claude.exe"#, 5000)));
        assert!(!same_claude(0, claude("claude", 0)));
        assert!(!same_claude(1000, None));
    }

    #[test]
    fn only_the_owners_now_ends_a_working_process() {
        let working = [cc(3, "s", 1)];
        assert_eq!(
            pids(holders_to_end(&working, "s", 1, true, &|_| true)),
            Ok(vec![3])
        );
    }

    #[test]
    fn started_at_comes_from_the_file_in_seconds() {
        let text =
            r#"{"pid":7,"sessionId":"s","cwd":"/mock/alpha","startedAt":1793900131947,"status":"idle"}"#;
        assert_eq!(
            crate::occupancy::parse_cc_process(text).unwrap().started_at,
            1793900131
        );
    }
}
