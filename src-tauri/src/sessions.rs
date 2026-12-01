//! Session spawn machinery (split out of lib.rs, s541) - the app's central PTY spawn core.
//!
//! `spawn_session` + `spawn_session_pty` (the portable-pty path whose reader loops feed observability,
//! AUQ detection and activity). The session STATE types stay at the crate root.

use crate::agents::load_agents_config;
use crate::chrono_now_rfc3339;
use crate::model::{permission_args, resolve_cli_effort, resolve_cli_fallback_model, resolve_cli_model};
use crate::now_epoch_ms;
use crate::path::{claude_project_slug, resolve_claude_path, resolve_working_dir};
use crate::pty::{build_pty_submit, build_pty_submit_legacy};
use crate::{ensure_external_workspace, sanitize_env_for_windows};
use crate::{observability, pty_transcript};
use crate::{
    AgentConfig, SessionChild, SessionHandle, SessionInfo, SessionOverrides, SessionRegistry, SessionState,
    SessionWriter,
};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager, State};

// B83: the parts of the session machinery live in sessions/; this file keeps spawning, writing to
// and interrupting a session.
mod host;
pub(crate) use host::*;
mod trust;
pub(crate) use trust::*;
pub(crate) mod resume_hint;
pub(crate) mod spawn_plan; // B623: the program Claude Code's exit hint names
                           // B614: the AppImage runtime's variables kept out of a session's environment (Linux).
mod appimage_env;
// B518: new sessions in Claude Code's own background, shown through `claude attach`.
mod background;
pub(crate) use spawn_plan::*;
mod toast;
pub(crate) use toast::*;
mod backlog;
pub(crate) use backlog::*;
mod listing;
pub(crate) use listing::*;
mod close;
pub(crate) use close::*;
mod guard;
use guard::*;
mod pty_io;
use pty_io::*;
mod write;
use write::*;

/// The interactive session's transcript JSONL path (`<home>/.claude/projects/<sanitized>/<uuid>.jsonl`).
/// Fallible ON PURPOSE (T1107 #1): a post-spawn failure must kill-guard the child, because
/// portable-pty's Child has no kill-on-drop and it is not in `SessionChild` yet.
///
/// T1907: a RESUMED session's transcript may sit under another project dir (EnterWorktree moved
/// it); the tail then starts on the file that exists.
fn transcript_jsonl_path(
    home: Option<PathBuf>,
    sanitized: &str,
    session_uuid: &str,
    resuming: bool,
) -> Result<PathBuf, String> {
    let home = home.ok_or_else(|| "no home dir".to_string())?;
    let projects = home.join(".claude").join("projects");
    if resuming {
        if let Some(p) = crate::path::locate_transcript(&projects, sanitized, session_uuid) {
            return Ok(p);
        }
    }
    Ok(projects.join(sanitized).join(format!("{session_uuid}.jsonl")))
}

/// T1753 batch 2: put (or find) this session's `claude` inside the detached tmux host and return
/// the argv the PTY runs to SEE it (`tmux attach-session`).
///
/// Dead launcher sessions are reaped (never re-attach to a corpse), an EXISTING session with this
/// uuid is re-attached, and only a genuinely new uuid creates a tmux session.
/// B492: the flag is true for a re-attach (a claude that was already running, start unknown).
fn host_the_session(
    host: &crate::tmux_host::TmuxHost,
    session_uuid: &str,
    plan: &SpawnPlan,
) -> Result<(Vec<String>, bool), String> {
    host.ensure_config()?;
    for reaped in host.cleanup_dead_sessions() {
        log::info!("spawn_session_pty: reaped dead tmux session {reaped}");
    }
    let name = crate::tmux_host::session_name(session_uuid);
    if host.has_session(&name) {
        // A session that outlived the launcher kept its LAST size (`window-size manual`); the PTY
        // opens at the parser grid, so the window goes back to it. `pty_resize` follows for both ends.
        host.resize_window(
            &name,
            crate::tmux_host::PARSER_COLS,
            crate::tmux_host::PARSER_ROWS,
        )?;
        log::info!("spawn_session_pty: re-attaching to live tmux session {name}");
    } else {
        // s842 point 2 - replace an EMPTY server first. With `exit-empty off` the server keeps the
        // cwd it started in; when that dir is gone (a removed worktree) every new pane dies with
        // `getcwd: cannot access parent directories` (MEASURED; `-c <cwd>` does not prevent it).
        host.recycle_empty_server();
        // B334: the environment goes through a 0600 file the pane reads and removes; `env_file`
        // removes it on every path out of here (a pane that never read it included).
        let env_file = host.create_session(
            &name,
            crate::tmux_host::PARSER_COLS,
            crate::tmux_host::PARSER_ROWS,
            &plan.cwd,
            &plan.program,
            &plan.args,
            &plan.env,
        )?;
        // Failure is not fatal: the caller falls back to the direct host (the session is killed
        // first, so that never makes a second claude).
        host.await_pane_start(&name, &env_file, 8, Duration::from_millis(200))?;
        log::info!(
            "spawn_session_pty: created tmux session {name} ({}x{})",
            crate::tmux_host::PARSER_COLS,
            crate::tmux_host::PARSER_ROWS
        );
        return Ok((host.attach_argv(&name), false));
    }
    Ok((host.attach_argv(&name), true))
}

#[tauri::command]
pub async fn spawn_session(
    app: tauri::AppHandle,
    registry: State<'_, SessionRegistry>,
    agent_id: String,
    overrides: Option<SessionOverrides>,
) -> Result<SessionInfo, String> {
    // B273: no override value reaches claude's argv (cmd.exe for npm's claude.cmd) unchecked.
    if let Some(o) = overrides.as_ref() {
        validate_spawn_overrides(o)?;
    }
    let agents = load_agents_config(&app)?;
    let agent = agents
        .iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| format!("unknown agent: {agent_id}"))?
        .clone();
    if agent.locked {
        return Err(format!(
            "agent locked: {}",
            agent.locked_reason.as_deref().unwrap_or("(no reason)"),
        ));
    }

    let planned_cwd = resolve_spawn_cwd(&agent, overrides.as_ref());
    occupancy_guard(&registry, &planned_cwd, overrides.as_ref())?;

    // T611 / B264: every spawn is PTY. The `-p` (stream-json) transport is gone; a `transport` an
    // older caller still sends is ignored.
    spawn_session_pty(app, registry, agent, overrides.unwrap_or_default(), planned_cwd).await
}

/// T611: spawn interactive `claude` (NO `-p`) under a PTY and render the custom UI from a live tail
/// of the transcript JSONL. Spike: `examples/pty_claude_spike.rs`.
async fn spawn_session_pty(
    app: tauri::AppHandle,
    registry: State<'_, SessionRegistry>,
    agent: AgentConfig,
    overrides: SessionOverrides,
    // s702: resolved ONCE by the caller - the same PathBuf the T1411 occupancy guard checked.
    working_dir: std::path::PathBuf,
) -> Result<SessionInfo, String> {
    // T1368 F1: resuming reuses the SAME session uuid (claude appends to <uuid>.jsonl), so event
    // channel, registry key and transcript-tail path line up by construction.
    let resuming = overrides
        .resume_uuid
        .as_deref()
        .filter(|s| !s.is_empty())
        .is_some();
    let mut session_uuid = match overrides.resume_uuid.as_deref().filter(|s| !s.is_empty()) {
        Some(r) => r.to_string(),
        None => uuid::Uuid::new_v4().to_string(),
    };
    // T1411 (s702): remember the uuid on disk - a launcher-spawned session cannot outlive the
    // launcher, so the next run must know it is dead (else its transcript blocks the checkout 30 min).
    crate::occupancy::record_spawned(&app, &session_uuid);
    // B704: the spawn's own preparation, said once it is done (the host's start is timed apart)
    let prepare_at = std::time::Instant::now();
    let claude_path = resolve_claude_path().map_err(|e| {
        log::error!("spawn_session_pty resolve_claude_path FAILED: {e}");
        e
    })?;
    log::info!(
        "spawn_session_pty: {} uuid={session_uuid} cwd={}",
        claude_path.display(),
        working_dir.display()
    );

    // T1753 batch 1: argv/env live in `build_claude_spawn` (pure, unit-tested); what needs the
    // filesystem (model/effort, system-prompt lookup, PATH) is resolved HERE and handed in as data.
    if resuming {
        log::info!("spawn_session_pty: resuming uuid={session_uuid}");
    }
    // B49: Claude Code may hold the session in its own background (`←` on an empty prompt, 2.1.287);
    // `--resume` then exits 1, attaching opens it.
    let attach_job = if resuming {
        crate::occupancy::cc_background_job(&session_uuid)
    } else {
        None
    };
    if let Some(job) = &attach_job {
        log::info!(
            "spawn_session_pty: uuid={session_uuid} runs in Claude Code's background (job {job}) - attaching"
        );
    }
    // Flags only for a choice made for this launch (see the `-p` path).
    let permission = overrides.permission.as_deref().unwrap_or("").to_string();
    // B433: Settings > New sessions (kept in Rust, so outside spawns follow it too), else the
    // config key (B104 / B274). A caller cannot choose it.
    let remote_control = crate::agents::load_remote_control(&app);
    // Model / effort / fallback: the same rule as the `-p` path (`launch_flags`).
    let LaunchFlags {
        model: cli_model,
        effort: cli_effort,
        fallback_model: cli_fallback_model,
    } = launch_flags(
        &overrides,
        resuming,
        resumed_session_effort(&overrides, &working_dir).as_deref(),
    );
    if let Some(ref m) = cli_model {
        log::info!("spawn_session_pty: --model {m}");
    }
    if let Some(ref e) = cli_effort {
        log::info!("spawn_session_pty: --effort {e}");
    }
    let effort_resolved = cli_effort.clone();
    if let Some(ref fm) = cli_fallback_model {
        log::info!("spawn_session_pty: --fallback-model {fm}");
    }
    // System-prompt file: resolved + existence-checked here; the builder only decides the flag.
    let system_prompt_file = resolve_system_prompt_file(
        overrides.system_prompt_file.as_deref(),
        crate::projects_root::projects_root(),
    )
    .map(|p| p.to_string_lossy().to_string());
    // T1753: which PTY host runs claude (unset: `host` on Windows, `direct` elsewhere, T1819).
    // `direct` = child of the launcher's PTY; `host` = see `host_client`; `tmux` = a detached tmux
    // session this PTY attaches to. Resolved before the plan: a missing tmux degrades (logged) to direct.
    let tmux = crate::tmux_host::TmuxHost::detect();
    let configured_host = parse_pty_host(crate::agents::load_pty_host(&app).as_deref());
    let (pty_host, pty_host_note) = effective_pty_host(
        configured_host,
        tmux.is_some(),
        // Probed only when the host is asked for, explicitly or as the Windows default (T1819).
        configured_host == PtyHost::Host && session_host_available(),
    );
    if let Some(note) = pty_host_note {
        log::warn!("spawn_session_pty: {note}");
    }
    // T1819 H4: a resume of a session a live host still runs ATTACHES to it whatever the key says -
    // `pty_host: direct` must never start a second `claude` beside it.
    let resumed_is_hosted = resuming && crate::host_client::is_hosted(&session_uuid);
    let pty_host = host_for_spawn(pty_host, resumed_is_hosted);
    // B419 review 1/2: a spawn from outside the app may not join a running process that skips (or
    // may skip) permission prompts, and while the setting is off it is locked out of bypass mode.
    // Round 2 (4): a session started from outside stays "outside" when the app resumes it later (a
    // restored tab): the mark lives in the mode record.
    let joins_running = attach_job.is_some() || resumed_is_hosted;
    let record = if resuming {
        crate::spawn_policy::recorded_mode(&app, &session_uuid)
    } else {
        None
    };
    let outside = overrides.external || record.is_some_and(|r| r.outside);
    let outside_allowed = outside && crate::spawn_policy::external_bypass_allowed(&app);
    let recorded_bypass = record.and_then(|r| r.bypass);
    if overrides.external {
        if let Some(reason) =
            crate::spawn_policy::outside_join_refusal(joins_running, recorded_bypass, outside_allowed)
        {
            log::warn!("spawn_session_pty: outside resume of {session_uuid} refused: {reason}");
            return Err(format!("{}{reason}", crate::spawn_policy::REFUSAL_PREFIX));
        }
    }
    let lock_bypass = outside && !outside_allowed;
    let permission = if lock_bypass && crate::spawn_policy::is_bypass(Some(&permission)) {
        // Only an in-app resume of an outside session gets here (an outside spawn asking for it was
        // refused above): the lock wins, and the flag would only fight it.
        log::warn!(
            "spawn_session_pty: {session_uuid} was started from outside the app; resumed without \
             skipping permissions (the setting is off)"
        );
        String::new()
    } else {
        permission
    };
    let permission_resolved = permission.clone();
    // No mode flag ("" / "off"): Claude Code's own `defaultMode` decides, so read it the same way;
    // when it cannot be known, the mode is recorded as unknown (round 2 (3): fail-closed).
    let no_mode_flag = permission.is_empty() || permission == "off";
    let session_bypass = if joins_running {
        recorded_bypass
    } else if lock_bypass {
        Some(false)
    } else if crate::spawn_policy::is_bypass(Some(&permission)) {
        Some(true)
    } else if no_mode_flag {
        crate::model::cc_default_permission_mode_known(Some(working_dir.to_string_lossy().into_owned()))
            .await
            .ok()
            .map(|mode| crate::spawn_policy::is_bypass(mode.as_deref()))
    } else {
        Some(false)
    };
    // s703: a Finder-launched .app has the minimal system PATH; the PTY child must still find
    // claude/node/python.
    #[cfg(not(windows))]
    let path_override = {
        let inherited = std::env::var("PATH").unwrap_or_default();
        let home = dirs::home_dir();
        Some(crate::path::enrich_path(&inherited, home.as_deref(), false))
    };
    #[cfg(windows)]
    let path_override: Option<String> = None;

    let inputs = SpawnInputs {
        claude_path: claude_path.clone(),
        resuming,
        session_uuid: session_uuid.clone(),
        permission,
        cli_model: cli_model.clone(),
        cli_effort,
        cli_fallback_model,
        system_prompt_file,
        system_prompt_append: is_append_mode(overrides.system_prompt_mode.as_deref()),
        working_dir: working_dir.clone(),
        // B344: vars_os, so a non-UTF-8 variable is skipped rather than a panic.
        parent_env: utf8_env_snapshot(std::env::vars_os()),
        path_override,
        shim_exe: {
            // T1775: sweep day-old shims where shims are created - no timer, no background task.
            crate::statusline_shim::prune_old_readings();
            std::env::current_exe()
                .ok()
                .map(|p| p.to_string_lossy().into_owned())
        },
        attach_job,
        // B104: Remote Control when this launch or the launcher config asks; named after the project.
        remote_control: remote_control.then(|| agent.id.clone()),
        // B419 (4): the app-config folder (tokens, the setting, the mode ledger) is denied to it.
        protected_files: crate::spawn_policy::protected_files(&app),
        lock_bypass,
        // B618: the mod that tells the pane about a permission prompt and a turn's end
        mod_dir: crate::mizar_mod::ensure_installed(),
        resume_hint: resume_hint::resume_hint_here(), // B623 / O0067
    };
    let mut plan = build_claude_spawn(&inputs);
    // B518: true once the pane shows a session in Claude Code's background (`claude attach`).
    let mut shows_background = inputs.attach_job.is_some();
    // B596: the id this resume asked for, when Claude Code's background answered with another one
    // (a fork whose transcript starts with a copy of the old history).
    let mut forked_from_uuid: Option<String> = None;
    // B518 (the maintainer's pick 2026-11-17): a session that is not already running somewhere starts in Claude
    // Code's own background and the host shows it through `claude attach`; the uuid is Claude
    // Code's. A start that fails (an untrusted folder, a job that forbids breakaway, an older Claude
    // Code) falls back to the old spawn, logged.
    if crate::agents::load_cc_background(&app) && inputs.attach_job.is_none() && !resumed_is_hosted {
        // B597: a background session resumed with nothing chosen for this launch wakes under its
        // own id and saved options; any flag would make Claude Code start a copy of it.
        let wake = resuming
            && overrides.model.is_none()
            && overrides.effort.is_none()
            && background::keeps_saved_options(&session_uuid);
        let start = if wake {
            log::info!(
                "B597: {session_uuid} is a background session with saved options - waking it without flags"
            );
            background::wake_in_background(&plan, &session_uuid).await
        } else {
            background::start_in_background(&plan, resuming).await
        };
        match start {
            Ok(started) => {
                log::info!(
                    "B518: {session_uuid} started in Claude Code's background as job {} (uuid {})",
                    started.job,
                    started.uuid
                );
                if resuming && started.uuid != session_uuid {
                    forked_from_uuid = Some(session_uuid.clone());
                }
                session_uuid = started.uuid.clone();
                let mut attach = inputs.clone();
                attach.attach_job = Some(started.job);
                attach.session_uuid = started.uuid;
                plan = build_claude_spawn(&attach);
                shows_background = true;
            }
            Err(e) => {
                log::warn!("B518: background start of {session_uuid} failed ({e}); starting it the old way")
            }
        }
    }
    // s702: emit TURN 0 - what the session carries before its first message (the CLAUDE.md chain,
    // a custom system prompt), with sizes. B523 (c): after the background start, under the uuid
    // Claude Code picked (`--bg` ignores ours), or the Context panel misses its preload row.
    observability::publish(
        &app,
        observability::context_preload_events(
            &session_uuid,
            &working_dir,
            overrides.system_prompt_file.as_deref(),
            dirs::home_dir(),
            observability::now_unix_ms(),
        ),
    );
    log::info!(
        "spawn_session_pty: CC-nesting env scrubbed (receipt); prepared in {} ms",
        prepare_at.elapsed().as_millis()
    );

    // T1865: a re-attached host runs a Claude Code that is long past its boot.
    let mut host_reattached = false;
    let mut host_started_ms = 0u64;
    let mut started_host_dir = None;
    let hosted = if pty_host == PtyHost::Host {
        match start_on_session_host(&app, &session_uuid, &plan).await? {
            Some((pair, reattached, started_dir, started_ms)) => {
                host_reattached = reattached;
                host_started_ms = started_ms;
                started_host_dir = started_dir;
                Some(pair)
            }
            None => None,
        }
    } else {
        None
    };
    let pty_host = if pty_host == PtyHost::Host && hosted.is_none() {
        PtyHost::Direct
    } else {
        pty_host
    };

    // B492: a tmux re-attach joins a claude already running (its start is unknown here).
    let mut tmux_reattached = false;
    let (master, mut child) = match hosted {
        Some(pair) => pair,
        None => {
            let (pair, reattached) =
                open_direct_pty(pty_host, tmux.as_ref(), &session_uuid, &plan, &working_dir)?;
            tmux_reattached = reattached;
            pair
        }
    };

    // portable-pty's Child has NO kill-on-drop: kill it explicitly if take_writer /
    // try_clone_reader fail after the spawn (it is not in SessionChild yet).
    let writer = match master.take_writer() {
        Ok(w) => w,
        Err(e) => {
            let _ = child.kill();
            return Err(format!("pty take_writer: {e}"));
        }
    };
    let reader = match master.try_clone_reader() {
        Ok(r) => r,
        Err(e) => {
            let _ = child.kill();
            return Err(format!("pty clone_reader: {e}"));
        }
    };
    let writer_arc = Arc::new(parking_lot::Mutex::new(writer));

    // s842 point 1: the reader's ANSI-stripped screen for the trust watchdog, separate from the
    // reader's `acc` so the reader never blocks on the watchdog's lock.
    let trust_acc = Arc::new(parking_lot::Mutex::new(String::new()));
    let trust_acc_reader = Arc::clone(&trust_acc);
    // B476 / B477: trusting a folder is the maintainer's call: the dialog stays on screen as the trust card, or a
    // new folder's hooks would run with no question.
    if crate::spawn_policy::answers_trust_dialog(outside, crate::ui_driver::enabled()) {
        spawn_trust_watchdog(
            trust_acc,
            Arc::clone(&writer_arc),
            trust_confirm_window(pty_host),
            session_uuid.clone(),
        );
    }

    // --- PTY responder thread: minimal terminal emulation ---
    // Interactive `claude` blocks at init on a DSR query (ESC[6n) until the terminal replies; it
    // also issues Primary-DA. Self-terminates at EOF on close. Trust-dialog text is matched on
    // ANSI-STRIPPED output (rendered text interleaves escapes).
    let writer_resp = Arc::clone(&writer_arc);
    let app_resp = app.clone();
    let uuid_resp = session_uuid.clone();
    // T616: bracketed-paste flag, set by the responder from ESC[?2004h/l; write_session picks the
    // submit path from it. T1874: a re-attached host session enabled paste mode before we read.
    let bracketed_flag = Arc::new(std::sync::atomic::AtomicBool::new(
        crate::pty::bracketed_capability_at_attach(host_reattached),
    ));
    let bracketed_resp = Arc::clone(&bracketed_flag);
    // T1371: late-joiner replay buffer + chunk sequence (see SessionHandle docs); a consumer that
    // first reads the backlog skips the overlap by seq.
    let out_backlog = Arc::new(parking_lot::Mutex::new(Vec::<u8>::new()));
    let out_seq = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let out_bytes = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let bytes_resp = Arc::clone(&out_bytes);
    let backlog_resp = Arc::clone(&out_backlog);
    let seq_resp = Arc::clone(&out_seq);
    // s836 point A: when the PTY last spoke; the submit gate fails OPEN on a screen it cannot read.
    let last_out_ms = Arc::new(std::sync::atomic::AtomicU64::new(0));
    let last_out_resp = Arc::clone(&last_out_ms);
    // T1865: sticky "Claude Code has drawn its prompt" (`pty::CcReadyScan`), set from the live
    // stream below and read by `write_session`, which holds a send until it is set (bounded).
    let cc_ready = Arc::new(std::sync::atomic::AtomicBool::new(host_reattached));
    let cc_ready_resp = Arc::clone(&cc_ready);
    // T939: the raw PTY reader is the authoritative exit signal; this flag lets the transcript tail
    // flush, emit "end" and stop polling (else the spinner stuck on "Generating").
    let pty_exited = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let pty_exited_reader = Arc::clone(&pty_exited);
    // Stray `C` (s849): one answer per terminal question across this responder and xterm.js
    // (`pty::QueryLedger`). B1: on the session host too (`pty::HOST_ANSWERS_WINDOW`).
    let query_ledger = Some(Arc::new(parking_lot::Mutex::new(
        crate::pty::QueryLedger::default(),
    )));
    let ledger_resp = query_ledger.clone();
    spawn_pty_reader(PtyReader {
        reader,
        writer_resp,
        app_resp,
        uuid_resp,
        bracketed_resp,
        backlog_resp,
        seq_resp,
        bytes_resp,
        last_out_resp,
        cc_ready_resp,
        pty_exited_reader,
        ledger_resp,
        trust_acc_reader,
        pty_host,
    });

    // --- Transcript JSONL tail task: emit the SAME events as the `-p` reader ---
    let abs = working_dir.to_string_lossy().to_string();
    // B328: Claude Code names the folder from the REAL path (a symlinked `/tmp/x` is `-private-tmp-x`).
    let sanitized = claude_project_slug(&working_dir);
    // T1107 #1: a `dirs::home_dir()` miss must not orphan the child - kill it. The responder thread
    // self-terminates when the PTY closes.
    let jsonl_path = match transcript_jsonl_path(dirs::home_dir(), &sanitized, &session_uuid, resuming) {
        Ok(p) => p,
        Err(e) => {
            let _ = child.kill();
            return Err(e);
        }
    };
    log::info!("spawn_session_pty: tailing transcript {jsonl_path:?}");
    let forked_from = forked_from_uuid.and_then(|old| {
        let p = transcript_jsonl_path(dirs::home_dir(), &sanitized, &old, true).ok()?;
        log::info!("B596: {session_uuid} is a fork of {old}; its copied history is skipped");
        Some(p)
    });

    // T611: synthesize a system/init event so the banner resolves (the interactive transcript has no
    // init line). s792: emit the model the spawn RESOLVED, not `agent.default_model` (usually null,
    // which left the banner on "loading…" forever).
    let _ = app.emit(
        &format!("claude-stream:{session_uuid}"),
        serde_json::json!({
            "type": "stdout",
            "line": serde_json::json!({
                "type": "system",
                "subtype": "init",
                "session_id": session_uuid,
                // s811: the SAME value the spawn used. On resume (no --model) read the session's real
                // model from the transcript tail; null only when that is unknown too.
                "model": cli_model.clone().or_else(|| if resuming {
                    crate::resume::last_model_from_jsonl(&jsonl_path)
                } else {
                    None
                }),
                "tools": [],
                "cwd": abs.clone(),
            }).to_string()
        }),
    );

    let app_emit = app.clone();
    let emit_uuid = session_uuid.clone();
    let pty_exited_tail = Arc::clone(&pty_exited);
    // s836 point 15: the tail task reports WHY a session ended, from the child's last output.
    let backlog_tail = Arc::clone(&out_backlog);
    // s811: skill-size stat needs the session cwd (project skills live under <cwd>/.claude/skills).
    let obs_cwd_tail = working_dir.clone();
    let tail_handle = spawn_transcript_tail(TranscriptTail {
        app_emit,
        emit_uuid,
        pty_exited_tail,
        backlog_tail,
        obs_cwd_tail,
        jsonl_path,
        resuming,
        forked_from,
        last_out_tail: Arc::clone(&last_out_ms),
        cc_ready_tail: Arc::clone(&cc_ready),
    });

    // B419 review 1: the mode this session runs in, on the handle (`/orchestrator/write` reads it)
    // and in the ledger (a later attach / host re-attach passes no flag, so only the record knows;
    // the outside mark rides along). A host that turned out to be running already keeps its own
    // mode: the record, if any.
    let session_bypass = if host_reattached && !joins_running {
        crate::spawn_policy::recorded_mode(&app, &session_uuid).and_then(|r| r.bypass)
    } else {
        session_bypass
    };
    if !joins_running && !host_reattached {
        crate::spawn_policy::record_mode(
            &app,
            &session_uuid,
            crate::spawn_policy::ModeRecord {
                bypass: session_bypass,
                outside,
            },
        );
    }

    let state_arc = Arc::new(parking_lot::Mutex::new(SessionState::Active));
    let process_started = process_started_at(
        joins_running || tmux_reattached,
        host_reattached,
        host_started_ms,
        chrono_now_rfc3339(),
    );
    let handle = Arc::new(parking_lot::Mutex::new(SessionHandle {
        writer: SessionWriter::Pty(writer_arc),
        bracketed_paste: bracketed_flag.clone(),
        paste_markers_reach_child: crate::pty::paste_markers_reach_child_for(started_host_dir.as_deref()),
        cc_ready,
        // B541: a session `claude --bg` started just now drops input until its SessionStart hooks
        // end. E3 (B637), MEASURED 2026-11-25: a fresh `claude attach` to a background session that
        // was already running dropped a paste sent 0.5 s after its prompt too: every new attach
        // confirms its echo.
        echo_gate: Arc::new(parking_lot::Mutex::new(())),
        input_unconfirmed: Arc::new(std::sync::atomic::AtomicBool::new(
            shows_background && !host_reattached,
        )),
        out_backlog,
        out_seq,
        out_bytes,
        last_out_ms,
        query_ledger,
        _reader_handle: tail_handle,
        _child: SessionChild::Pty {
            child,
            _master: master,
        },
        session_uuid: session_uuid.clone(),
        remote_control,
        state: state_arc,
        agent_id: agent.id.clone(),
        working_dir: abs.clone(),
        spawned_at: chrono_now_rfc3339(),
        process_started_at: process_started.clone(),
        bypass: session_bypass,
        grid_size: Arc::new(std::sync::atomic::AtomicU32::new(0)),
        resize_gate: Arc::new(parking_lot::Mutex::new(())),
    }));
    registry.sessions.lock().insert(session_uuid.clone(), handle);

    // B518: a pane that shows Claude Code's background session (`claude attach`) or a session host's.
    let keepable = shows_background || pty_host == PtyHost::Host;
    Ok(SessionInfo {
        session_id: session_uuid,
        agent_id: agent.id,
        working_dir: abs,
        spawned_at: chrono_now_rfc3339(),
        // s811: on resume no --model was passed, so this must not claim the agent default.
        model: cli_model,
        permission: Some(permission_resolved),
        effort: effort_resolved,
        remote_control,
        process_started_at: process_started,
        keepable,
    })
}

/// B492: when the Claude Code process behind this pane started (see `SessionInfo::process_started_at`).
/// A session-host re-attach runs the claude the host started; joining any other running process
/// (Claude Code's own background job) has no known start, so no cutoff is sent.
pub(crate) fn process_started_at(
    joins_running: bool,
    host_reattached: bool,
    host_started_ms: u64,
    now: String,
) -> Option<String> {
    if host_reattached {
        return i64::try_from(host_started_ms)
            .ok()
            .filter(|ms| *ms > 0)
            .and_then(chrono::DateTime::from_timestamp_millis)
            .map(|t| t.to_rfc3339());
    }
    if joins_running {
        return None;
    }
    Some(now)
}

// ---------------------------------------------------------------------------
// Session lifecycle commands (write / interrupt / close / detach / notify), split out of lib.rs (T640).
// ---------------------------------------------------------------------------

/// B433: a running session joined Remote Control (the pane's menu sent `/remote-control` and the
/// write went through). Recorded on the live session, so every window that adopts it shows the
/// mark. `false` = no such live session.
#[tauri::command]
pub async fn mark_session_remote_control(
    registry: State<'_, SessionRegistry>,
    session_id: String,
) -> Result<bool, String> {
    let handle = registry.sessions.lock().get(&session_id).cloned();
    Ok(match handle {
        Some(h) => {
            h.lock().remote_control = true;
            true
        }
        None => false,
    })
}

/// T328: send the SDK interrupt control_request to claude's stdin
/// (`{ type: "control_request", request_id, request: { subtype: "interrupt" } }`, controlSchemas.ts);
/// the turn ends with stop_reason="interrupted".
#[tauri::command]
pub async fn interrupt_session(
    registry: State<'_, SessionRegistry>,
    session_id: String,
) -> Result<(), String> {
    let handle = registry
        .sessions
        .lock()
        .get(&session_id)
        .cloned()
        .ok_or_else(|| format!("unknown session: {session_id}"))?;
    let writer = {
        let h = handle.lock();
        h.writer.clone()
    };
    match writer {
        SessionWriter::Pty(writer_arc) => {
            // T611: interactive TUI - ESC cancels the turn. T935: the blocking write runs on
            // `spawn_blocking`, so a full PTY input buffer cannot stall an executor thread.
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let mut w = crate::pty::lock_pty_writer(&writer_arc);
                w.write_all(b"\x1b").map_err(|e| format!("pty interrupt: {e}"))?;
                w.flush().map_err(|e| format!("pty flush: {e}"))?;
                Ok(())
            })
            .await
            .map_err(|e| format!("pty interrupt task: {e}"))??;
            log::info!("interrupt_session (pty ESC) for session={session_id}");
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn write_session(
    app: tauri::AppHandle,
    registry: State<'_, SessionRegistry>,
    session_id: String,
    data: String,
    // T1488 (s736): WHO is writing - the operator, or the terminal answering the application's own
    // capability queries (DA / DSR / DECRQM / kitty, generated by xterm.js `onData`). MEASURED boot:
    //
    //     20ms  claude asks for the cursor position   ESC[6n
    //    739ms  claude enables bracketed paste        ESC[?2004h
    //
    // Replies after that took the submit path (wrapped + CR). `protocol: true` = never wrapped, never
    // a CR. Default false: a mislabelled protocol reply is noise, a mislabelled submit loses text.
    protocol: Option<bool>,
) -> Result<(), String> {
    let protocol = protocol.unwrap_or(false);
    let handle = registry
        .sessions
        .lock()
        .get(&session_id)
        .cloned()
        .ok_or_else(|| format!("unknown session: {session_id}"))?;

    // T320 P7.5: refuse the write when paused-external (an external terminal owns the session).
    let (writer, state) = {
        let h = handle.lock();
        let writer = h.writer.clone();
        let state = *h.state.lock();
        (writer, state)
    };
    if state == SessionState::PausedExternal {
        return Err("session paused — external terminal owns this session, close it first".into());
    }
    if state == SessionState::Crashed {
        return Err("session crashed — respawn pending".into());
    }

    match writer {
        SessionWriter::Pty(writer_arc) => {
            // T616: bracketed paste (timing-independent) when claude enabled it, else the split-CR
            // fallback. T1865: hold a first send until Claude Code has drawn its prompt (it sat
            // 20-110+ s unconfirmed otherwise) - never refuse, at most `CC_READY_WAIT_MS`. The flag is
            // sticky; the composer shows the wait via `cc-starting:<id>`.
            let cc_ready = handle.lock().cc_ready.clone();
            if !protocol {
                write::lost_before_write(&app, &handle, &session_id)?;
                hold_until_cc_ready(&app, &session_id, &cc_ready).await;
            }
            let (bracketed, markers_reach_child, spawned_at, query_ledger) = {
                let h = handle.lock();
                (
                    h.bracketed_paste.load(std::sync::atomic::Ordering::Relaxed),
                    h.paste_markers_reach_child,
                    h.spawned_at.clone(),
                    h.query_ledger.clone(),
                )
            };
            // s841 point 8 - NO READINESS GATE: a gate reading a repainting tail refused messages
            // for menus already answered, and Claude Code queues a mid-turn message itself (measured
            // on 2.1.272). The question MENU refusal (a CR would answer it) lives in the frontend,
            // which parses the LIVE screen.
            let disposition = crate::pty::write_disposition(protocol, bracketed);
            // B411 part 2a: with LC_SCREEN_MODEL=read the screen model answers the terminal's
            // queries in the PTY reader; the hidden xterm's answer would be a second one, typed
            // into Claude Code's input. A model dropped after a panic hands the answering back.
            if protocol
                && crate::pty::webview_answer_dropped(
                    crate::screen_model::answers_queries(&session_id),
                    data.as_bytes(),
                )
            {
                log::debug!(
                    "pty protocol reply dropped, the screen model answers (session={session_id}): {data:?}"
                );
                return Ok(());
            }
            // Captured before both are moved into the blocking task (s842 obs 22 log line below).
            let data_len = data.len();
            let disposition_label = format!("{disposition:?}");
            let _ = spawned_at;
            // A blind CR must never land on a start-up confirm dialog defaulting to "No, exit"
            // (see `pty::trust_dialog_refusal`; measured: the session ended).
            if !protocol {
                let refusal = {
                    let h = handle.lock();
                    let b = h.out_backlog.lock();
                    trust_dialog_refusal_in(&b)
                };
                if let Some(reason) = refusal {
                    log::warn!("write_session refused (session={session_id}): {reason}");
                    return Err(reason);
                }
            }
            // T1368 F2: the whole sequence runs in spawn_blocking (a backed-up PTY must not stall
            // shared tokio workers), and the writer lock is held across write -> 350ms -> CR so a
            // concurrent interrupt or submit cannot interleave MID-submit.
            let writer_submit = std::sync::Arc::clone(&writer_arc);
            let session_for_log = session_id.clone();
            // B541: the first submit(s) to a session `claude --bg` just started wait for their echo.
            let (input_unconfirmed, backlog, out_bytes, echo_gate) = {
                let h = handle.lock();
                (
                    h.input_unconfirmed.clone(),
                    h.out_backlog.clone(),
                    h.out_bytes.clone(),
                    h.echo_gate.clone(),
                )
            };
            if !protocol
                && disposition == crate::pty::WriteDisposition::SubmitBracketed
                && !crate::pty::submit_is_typed(&data, markers_reach_child)
                && input_unconfirmed.load(std::sync::atomic::Ordering::Relaxed)
            {
                let t0 = std::time::Instant::now();
                let outcome = tokio::task::spawn_blocking(move || {
                    let _one_at_a_time = echo_gate.lock();
                    submit_echo_confirmed(&writer_submit, &backlog, &out_bytes, &data)
                })
                .await
                .map_err(|e| format!("pty submit task: {e}"))?
                .map_err(|e| write::dead_pipe_ends_the_pane(&app, &handle, &session_id, e))?;
                if outcome.shown {
                    input_unconfirmed.store(false, std::sync::atomic::Ordering::Relaxed);
                }
                // B656: paste count and echo delay are the evidence for its 6 s re-paste threshold
                log::info!(
                    "write_session delivered (session={session_id}): {data_len} byte(s), disposition={disposition_label}, B541 echo {} after {} paste(s) and {} Enter(s), {} ms (text showed at {})",
                    if outcome.shown { "seen" } else { "NOT seen, Enter sent anyway" },
                    outcome.pastes,
                    outcome.enters,
                    t0.elapsed().as_millis(),
                    outcome.echo_ms.map_or("-".to_string(), |ms| format!("{ms} ms")),
                );
                return Ok(());
            }
            let written = tokio::task::spawn_blocking(move || -> Result<bool, String> {
                let mut w = crate::pty::lock_pty_writer(&writer_submit);
                submit_bytes(
                    &mut *w,
                    disposition,
                    &data,
                    query_ledger.as_ref(),
                    markers_reach_child,
                    &SUBMIT_TIMING,
                    &session_for_log,
                )
            })
            .await
            .map_err(|e| format!("pty submit task: {e}"))?
            .map_err(|e| write::dead_pipe_ends_the_pane(&app, &handle, &session_id, e))?;
            // s842 obs 22: one line per DELIVERED write. No line here plus no user record in the
            // transcript means the bytes never left the launcher.
            if written {
                log::info!(
                    "write_session delivered (session={session_id}): {data_len} byte(s), \
                     disposition={disposition_label}"
                );
            }
        }
    }
    Ok(())
}

/// Detach a running tab into its own WebviewWindow at `index.html?detached=<session_id>`; the window
/// uses the same SessionRegistry handle.
// s691: keep this command async FOREVER. A sync command runs ON the main thread in Tauri v2, and
// `WebviewWindowBuilder::build()` there deadlocks on Windows (white window, frozen app).
#[tauri::command]
pub async fn detach_tab_to_window(
    app: tauri::AppHandle,
    session_id: String,
    label: String,
) -> Result<String, String> {
    // Sanitize label for Tauri window id (alphanumeric + underscore).
    let safe_label: String = label
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let window_label = format!("detached_{safe_label}_{}", &session_id[..8.min(session_id.len())]);
    if app.webview_windows().contains_key(&window_label) {
        return Err(format!("window already open: {window_label}"));
    }
    // s672: a query param, not a #fragment - a fragment in a WebviewUrl::App PATH is mangled on
    // WebView2 in dev (white window). App.tsx reads ?detached=.
    let url = format!("index.html?detached={session_id}");
    crate::aux_window::open_aux_window(
        app,
        window_label.clone(),
        url,
        format!("Claude — {label}"),
        960.0,
        640.0,
    )
    .await?;
    log::info!("detached session {session_id} → window {window_label}");
    Ok(window_label)
}

#[cfg(test)]
mod tests {
    use super::transcript_jsonl_path;
    use std::path::PathBuf;

    /// B492: a new process starts now; a host re-attach keeps the host's start; joining a running
    /// process of unknown start sends no cutoff.
    #[test]
    fn process_started_at_follows_the_process_not_the_pane() {
        let now = "2026-11-08T10:00:00+00:00".to_string();
        assert_eq!(
            super::process_started_at(false, false, 0, now.clone()),
            Some(now.clone())
        );
        let hosted = super::process_started_at(true, true, 1_761_400_000_000, now.clone()).unwrap();
        assert_eq!(
            chrono::DateTime::parse_from_rfc3339(&hosted)
                .unwrap()
                .timestamp_millis(),
            1_761_400_000_000
        );
        assert_eq!(super::process_started_at(true, false, 0, now.clone()), None);
        assert_eq!(super::process_started_at(true, true, 0, now), None);
    }

    /// B25: a missing folder is refused with the machine-greppable prefix; an existing one passes.
    #[test]
    fn check_spawn_dir_refuses_a_missing_folder() {
        let here = std::env::temp_dir();
        assert!(super::check_spawn_dir(&here).is_ok());
        let gone = here.join("claude-launcher-b25-no-such-folder-7f3a");
        let err = super::check_spawn_dir(&gone).unwrap_err();
        assert!(err.starts_with("MISSING_DIR: "), "{err}");
        assert!(err.contains("claude-launcher-b25-no-such-folder-7f3a"), "{err}");
        // A FILE where the folder should be is not a folder either.
        let file = here.join("claude-launcher-b25-a-file.txt");
        std::fs::write(&file, "x").unwrap();
        assert!(super::check_spawn_dir(&file).is_err());
        let _ = std::fs::remove_file(&file);
    }

    /// s698 T1415: a child with the parent's CLAUDECODE / CLAUDE_CODE_SESSION_ID thinks it is nested
    /// and writes no transcript. The scrub drops identity/nesting vars and keeps auth, PATH, marker.
    #[test]
    fn cc_nesting_env_scrub_list() {
        for k in [
            "CLAUDECODE",
            "CLAUDE_CODE_CHILD_SESSION",
            "CLAUDE_CODE_SESSION_ID",
            "CLAUDE_CODE_ENTRYPOINT",
            "CLAUDE_PROJECT_DIR",
            "CLAUDE_EFFORT",
        ] {
            assert!(super::is_cc_nesting_env(k), "{k} must be scrubbed");
        }
        for k in [
            "PATH",
            "ANTHROPIC_API_KEY",
            "CLAUDE_LAUNCHER_SESSION",
            "HOME",
            "COMSPEC",
        ] {
            assert!(!super::is_cc_nesting_env(k), "{k} must be forwarded");
        }
    }

    #[test]
    fn backlog_append_capped_drops_oldest() {
        // T1371: the replay buffer keeps the NEWEST bytes (a late joiner needs the current screen).
        let mut b = Vec::new();
        super::append_capped(&mut b, b"aaaa", 8);
        super::append_capped(&mut b, b"bbbb", 8);
        assert_eq!(b, b"aaaabbbb");
        super::append_capped(&mut b, b"cc", 8);
        assert_eq!(b, b"aabbbbcc"); // oldest 2 dropped
                                    // One chunk larger than the cap → keep its TAIL.
        super::append_capped(&mut b, b"0123456789", 8);
        assert_eq!(b, b"23456789");
    }

    #[test]
    fn session_state_labels_are_stable_wire_format() {
        // T1371: these strings are an external contract (frontend + /orchestrator/sessions).
        use crate::SessionState;
        assert_eq!(super::session_state_label(SessionState::Active), "active");
        assert_eq!(
            super::session_state_label(SessionState::PausedExternal),
            "paused-external"
        );
        assert_eq!(super::session_state_label(SessionState::Crashed), "crashed");
    }

    #[test]
    fn pty_identity_args_resume_vs_fresh() {
        // Resume passes --resume with the SAME uuid; fresh passes --session-id (T1368 F1).
        assert_eq!(
            super::pty_identity_args(true, "abc-123"),
            ["--resume".to_string(), "abc-123".to_string()]
        );
        assert_eq!(
            super::pty_identity_args(false, "abc-123"),
            ["--session-id".to_string(), "abc-123".to_string()]
        );
    }

    // T1107 #1 - the None branch is the orphan-child path: it must surface an Err.
    #[test]
    fn transcript_path_errors_when_home_missing() {
        let r = transcript_jsonl_path(None, "C--proj", "uuid-1", false);
        assert!(r.is_err(), "missing home dir must be an error, got {r:?}");
    }

    /// T1907: resuming a session whose transcript EnterWorktree moved tails the moved file.
    #[test]
    fn a_resumed_session_tails_its_moved_transcript() {
        let home = std::env::temp_dir().join(format!("t1907-home-{}", uuid::Uuid::new_v4()));
        let moved = home
            .join(".claude")
            .join("projects")
            .join("C--Repo--claude-worktrees-wt");
        std::fs::create_dir_all(&moved).unwrap();
        std::fs::write(moved.join("abc-123.jsonl"), "{}\n").unwrap();
        let p = transcript_jsonl_path(Some(home.clone()), "C--Repo", "abc-123", true).unwrap();
        assert_eq!(p, moved.join("abc-123.jsonl"));
        // A fresh session never adopts another dir's file.
        let p = transcript_jsonl_path(Some(home.clone()), "C--Repo", "abc-123", false).unwrap();
        assert!(p.ends_with("C--Repo/abc-123.jsonl"), "{p:?}");
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn transcript_path_builds_under_home_claude_projects() {
        let p = transcript_jsonl_path(Some(PathBuf::from("/fakehome")), "C--Repo-x", "abc-123", false)
            .expect("home present → Ok");
        // Assert on the PathBuf components (separator-agnostic — avoids Windows `\` vs `/`).
        let comps: Vec<String> = p
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .collect();
        let tail = &comps[comps.len().saturating_sub(4)..];
        assert_eq!(
            tail,
            [".claude", "projects", "C--Repo-x", "abc-123.jsonl"],
            "unexpected transcript path tail: {tail:?}"
        );
    }
}
