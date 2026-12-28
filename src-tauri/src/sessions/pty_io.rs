//! The PTY transport's moving parts: starting claude on the session host, the PTY reader /
//! responder thread, and the transcript tail task.
//! B83: moved out of `spawn_session_pty` unchanged inside; their state comes in as named fields.

use super::*;

/// A spawned PTY's two ends: the master the launcher reads and writes, and the claude child.
pub(super) type PtyPair = (
    Box<dyn portable_pty::MasterPty + Send>,
    Box<dyn portable_pty::Child + Send + Sync>,
);

/// T1819 H3: on the session host (Windows) there is no local PTY - `claude` runs in its own detached
/// host process, found or started here, reached over the host's pipe; same plan and argv.
/// `Ok(Some((pair, reattached, started_dir)))` on the host, `started_dir` being the folder of a host
/// this spawn started; `Ok(None)` = use the direct host (logged, the banner learns it); `Err` = a host
/// may hold this session, so a direct claude would be a second writer.
pub(super) async fn start_on_session_host(
    app: &tauri::AppHandle,
    session_uuid: &str,
    plan: &SpawnPlan,
) -> Result<Option<(PtyPair, bool, Option<std::path::PathBuf>, u64)>, String> {
    Ok(match session_host_home(app) {
        Some(home) => {
            // Only a NEW host needs the binary (it is copied from here); a re-attach does not.
            let source_exe = crate::host_client::host_exe_beside_current().unwrap_or_default();
            let host_plan = crate::host_protocol::HostPlan {
                session_uuid: session_uuid.to_string(),
                program: plan.program.to_string_lossy().into_owned(),
                args: plan.args.clone(),
                env: crate::host_client::complete_env(&plan.env, &plan.env_remove),
                cwd: plan.cwd.clone(),
                cols: 200,
                rows: 50,
                token: String::new(),
                log_path: String::new(),
                exit_grace_secs: None,
            };
            log::info!(
                "spawn_session_pty: session host plan program={} args={:?} cwd={}",
                host_plan.program,
                host_plan.args,
                host_plan.cwd
            );
            let cfg = crate::host_client::HostConfig {
                home,
                source_exe,
                breakaway: true,
            };
            // B704: how long the host's start (or attach) takes, said beside it
            let host_at = std::time::Instant::now();
            match tauri::async_runtime::spawn_blocking(move || {
                crate::host_client::spawn_or_attach(&cfg, host_plan)
            })
            .await
            .map_err(|e| format!("session host task: {e}"))?
            {
                Ok(a) => {
                    log::info!(
                            "spawn_session_pty: session host {} for {session_uuid} (host pid {}, claude pid {:?}) in {} ms",
                            if a.reattached { "re-attached" } else { "started" },
                            a.hello.host_pid,
                            a.hello.claude_pid,
                            host_at.elapsed().as_millis()
                        );
                    // B492: the host's start (epoch ms) - on a re-attach, when its claude started.
                    Some((
                        (a.master, a.child),
                        a.reattached,
                        a.started_dir,
                        a.hello.started_at,
                    ))
                }
                Err(crate::host_client::HostError::Fallback(why)) => {
                    // "Start the session at all" beats "keep it alive" (the tmux host's rule); the
                    // banner learns it through `fell_back`.
                    crate::host_client::note_fallback();
                    log::error!("spawn_session_pty: session host not used ({why}) — using direct");
                    None
                }
                Err(e @ crate::host_client::HostError::Refused(_)) => {
                    // A host may hold this session: a direct claude would be a second writer.
                    log::error!("spawn_session_pty: {e}");
                    return Err(e.to_string());
                }
            }
        }
        None => {
            crate::host_client::note_fallback();
            log::error!("spawn_session_pty: session host has no local data dir — using direct");
            None
        }
    })
}

/// What the PTY reader thread owns: the PTY's read end, the writer it answers start-up queries on,
/// and the shared flags and buffers it keeps current for the rest of the session.
pub(super) struct PtyReader {
    pub reader: Box<dyn std::io::Read + Send>,
    pub writer_resp: Arc<parking_lot::Mutex<Box<dyn std::io::Write + Send>>>,
    pub app_resp: tauri::AppHandle,
    pub uuid_resp: String,
    pub bracketed_resp: Arc<std::sync::atomic::AtomicBool>,
    pub backlog_resp: Arc<parking_lot::Mutex<Vec<u8>>>,
    pub seq_resp: Arc<std::sync::atomic::AtomicU64>,
    pub bytes_resp: Arc<std::sync::atomic::AtomicU64>,
    pub last_out_resp: Arc<std::sync::atomic::AtomicU64>,
    pub cc_ready_resp: Arc<std::sync::atomic::AtomicBool>,
    pub pty_exited_reader: Arc<std::sync::atomic::AtomicBool>,
    pub ledger_resp: Option<Arc<parking_lot::Mutex<crate::pty::QueryLedger>>>,
    pub trust_acc_reader: Arc<parking_lot::Mutex<String>>,
    pub pty_host: PtyHost,
}

/// --- PTY responder thread: minimal terminal emulation ---
/// Interactive `claude` blocks at init on a DSR query (ESC[6n) until the terminal replies, and
/// issues Primary-DA. Streams every raw chunk to the pane, keeps the replay backlog and the paste /
/// "prompt drawn" flags, publishes the stripped screen for the trust watchdog, beats the activity
/// heartbeat and marks the PTY's end. Ends when the master drops (EOF).
pub(super) fn spawn_pty_reader(r: PtyReader) {
    let PtyReader {
        mut reader,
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
    } = r;
    std::thread::spawn(move || {
        let activity_event = format!("claude-pty-activity:{uuid_resp}");
        let mut buf = [0u8; 8192];
        // R02: a glyph split by the 8 KB read boundary is decoded whole (`pty::Utf8Carry`).
        let mut utf8 = crate::pty::Utf8Carry::default();
        let mut acc = String::new();
        let started = Instant::now();
        let mut err_streak: u32 = 0;
        // T1772: the CURRENT bracketed-paste mode, carried across chunks; the capability flag is
        // set from it and never cleared.
        let mut bracketed_mode = false;
        let mut ready_scan =
            crate::pty::CcReadyScan::new(cc_ready_resp.load(std::sync::atomic::Ordering::Relaxed));
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut last_activity = String::new();
        // B94: the OSC 7501 questions in the live output (see `program_status`).
        let mut program_status = crate::program_status::ProgramStatusProbe::default();
        // B411 stage 2a: the Rust screen model, off unless `LC_SCREEN_MODEL` is set (shadow mode:
        // fed and framed, nothing reads it yet). Dropping it (the reader's end, or this thread
        // unwinding) takes it out of the registry.
        // B411 part 2a: in `read` mode the model answers the terminal's queries through this sink
        // (from this thread after a feed, or from the pump when a synchronized update times out).
        let mut screen = crate::screen_model::attach(&app_resp, &uuid_resp, || {
            model_answer_sink(
                Arc::clone(&writer_resp),
                ledger_resp.clone(),
                pty_host == PtyHost::Host,
                started,
                uuid_resp.clone(),
            )
        });
        // B586: the direct ConPTY (no session host) gets the host's guard against a child that
        // resizes its own console (`CSI 8 ; rows ; cols t`, B571 part 2).
        #[cfg(windows)]
        let mut console_size = crate::console_size::ConsoleSizeReports::default();
        loop {
            match reader.read(&mut buf) {
                Ok(0) => {
                    // EOF — PTY closed (session ended). Signal the tail (T939).
                    pty_exited_reader.store(true, std::sync::atomic::Ordering::Relaxed);
                    break;
                }
                Err(_) => {
                    // A transient read error must NOT kill the reader: a dead responder stops draining
                    // the PTY (claude stalls) and stops DSR replies.
                    err_streak += 1;
                    if err_streak > 200 {
                        // PTY truly gone (claude exited). Signal the tail (T939).
                        pty_exited_reader.store(true, std::sync::atomic::Ordering::Relaxed);
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(15));
                    continue;
                }
                Ok(n) => {
                    err_streak = 0;
                    let chunk = utf8.decode(&buf[..n]);
                    // T1371: append to the backlog and bump the seq UNDER ONE LOCK (`read_session_backlog`
                    // reads both under it), so a chunk is in the backlog or arrives live with seq > last_seq.
                    let seq;
                    {
                        let mut b = backlog_resp.lock();
                        append_capped(&mut b, &buf[..n], PTY_BACKLOG_CAP);
                        bytes_resp.fetch_add(n as u64, std::sync::atomic::Ordering::Relaxed);
                        seq = seq_resp.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                        last_out_resp.store(now_epoch_ms(), std::sync::atomic::Ordering::Relaxed);
                    }
                    // s842 batch 10: the raw bytes, before anything interprets them. Off unless
                    // `LC_PTY_RAW_DUMP` names a directory (see `pty::raw_tap`).
                    crate::pty::raw_tap(&uuid_resp, &buf[..n]);
                    #[cfg(windows)]
                    if pty_host == PtyHost::Direct {
                        let request = console_size.last_request(&buf[..n]);
                        if request.is_some() || console_size.has_pending() {
                            put_back_console_size(&app_resp, &uuid_resp, &mut console_size, request);
                        }
                    }
                    if ready_scan.observe(&buf[..n]) {
                        cc_ready_resp.store(true, std::sync::atomic::Ordering::Relaxed);
                        log::info!(
                            "session {uuid_resp}: Claude Code drew its prompt {} ms after spawn",
                            started.elapsed().as_millis()
                        );
                    }
                    // Counted BEFORE the chunk reaches xterm.js, so its answers find the question.
                    if let Some(l) = &ledger_resp {
                        if crate::pty::ledger_counts_questions(pty_host == PtyHost::Host, started.elapsed()) {
                            l.lock().observe_output(&buf[..n]);
                        }
                    }
                    // T617 M1: the RAW chunk goes to xterm.js, which renders claude at full FPS and
                    // answers every query via onData -> write_session. Payload = `listenSessionStream`.
                    let _ = app_resp.emit(
                        &format!("session:{uuid_resp}"),
                        serde_json::json!({ "type": "data", "chunk": chunk.as_str(), "seq": seq }),
                    );
                    // T616 / T1772: track bracketed-paste mode so write_session can submit safely.
                    // Claude Code toggles paste mode around its menus, so one chunk often carries BOTH
                    // toggles; the last one wins (a wrong "disabled" made a long paste start at char
                    // 782). The CAPABILITY ("saw ESC[?2004h") is a separate fact and never cleared.
                    bracketed_mode = crate::pty::bracketed_state_after(chunk.as_ref(), bracketed_mode);
                    if bracketed_mode {
                        bracketed_resp.store(true, std::sync::atomic::Ordering::Relaxed);
                    }
                    // B94: Claude Code's OSC 7501 query is answered here, at any time, and BEFORE
                    // the start-up DA reply: Claude Code ends its probe batch with a DA query, and a
                    // question still open when the DA reply lands counts as unsupported (an answer
                    // from xterm.js would always arrive too late). Direct path only (tmux swallows
                    // the OSC). B620: Windows too - MEASURED on 2.1.332, ConPTY passes the query out and
                    // the reply in cleanly; the session host answers in its own reader.
                    let osc7501_asked = if pty_host == PtyHost::Direct {
                        program_status.observe(&buf[..n])
                    } else {
                        0
                    };
                    // Answer init queries ONLY during startup (<3s); after that xterm.js owns the
                    // handshake, so claude renders for a FULL terminal (T617). T1819 H3: on the session
                    // host the HOST already answered them; answering again types into claude's input.
                    let startup = pty_host != PtyHost::Host && started.elapsed() < Duration::from_secs(3);
                    // B411 part 2a: a model that answers (`read` mode) answers these too, with the
                    // real cursor, when it is fed below; the start-up CPR / DA here would be a second.
                    let startup = startup
                        && !(screen.is_some()
                            && crate::screen_model::mode() == crate::screen_model::Mode::Read);
                    if startup || osc7501_asked > 0 {
                        // B7: a poisoned mutex must not skip the capability replies in silence
                        // (claude would wait at init forever).
                        let mut w = crate::pty::lock_pty_writer(&writer_resp);
                        // Stray `C` (s849): xterm.js answers the same questions; the ledger
                        // (locked after the writer, the order `write_session` uses) lets one
                        // answer per question through, in the order asked.
                        let mut ledger = if startup {
                            ledger_resp.as_ref().map(|l| l.lock())
                        } else {
                            None
                        };
                        let admit = |reply: &[u8]| ledger.as_mut().map_or(true, |l| l.admit_reply(reply));
                        // The order is `reader_replies`' (tested): the 7501 answer, then CPR, then DA.
                        for reply in crate::program_status::reader_replies(
                            chunk.as_bytes(),
                            osc7501_asked,
                            startup,
                            admit,
                        ) {
                            let _ = w.write_all(reply);
                            let _ = w.flush();
                        }
                        if osc7501_asked > 0 {
                            log::info!("session {uuid_resp}: answered Claude Code's OSC 7501 query");
                        }
                    }
                    // Bounded, char-safe ANSI-stripped accumulator (trust + live activity).
                    let fresh = pty_transcript::strip_ansi(&chunk);
                    acc.push_str(&fresh);
                    if acc.len() > 8192 {
                        let mut idx = acc.len() - 8192;
                        while idx < acc.len() && !acc.is_char_boundary(idx) {
                            idx += 1;
                        }
                        acc.drain(..idx);
                    }
                    // Workspace-trust dialog: publish what was seen during the startup window only.
                    // B4: a bare substring over rolling output matched REPLAYED conversation text on a
                    // resume (`looks_like_trust_prompt` needs the question AND a menu row on screen).
                    // s829: CC 2.1.269's caret DEFAULTS TO "No, exit", so `trust_prompt_drive` reads it
                    // and writes NOTHING when unreadable (a visible hang beats a silent exit).
                    // s842 point 1: the decision is NOT taken here - a chunk-driven check judged the
                    // last partial frame and never revisited it when the pane went silent (MEASURED under
                    // tmux). `spawn_trust_watchdog` re-reads the screen on a CLOCK, per-host window.
                    if started.elapsed() < TRUST_OBSERVE_WINDOW {
                        let mut shared = trust_acc_reader.lock();
                        shared.clear();
                        shared.push_str(&acc);
                    }
                    // T611 live-activity: a heartbeat while claude's TUI spinner status changes. O6: the
                    // frontend reads it only as "working", so the parsed text decides WHEN and is not sent.
                    if last_emit.elapsed() >= Duration::from_millis(250) {
                        let from = acc.len().saturating_sub(fresh.len());
                        if let Some(act) = pty_transcript::extract_activity_since(&acc, from) {
                            if act != last_activity {
                                last_activity = act;
                                let _ = app_resp.emit(&activity_event, serde_json::json!({}));
                                last_emit = Instant::now();
                            }
                        }
                    }
                    // B411: last in the arm, so the replies above never wait on the parse or the
                    // model's lock. A caught emulator panic drops the model; the reader carries on.
                    if let Some(m) = &screen {
                        if !m.feed(&buf[..n]) {
                            screen = None;
                        }
                    }
                }
            }
        }
    });
}

/// B411 part 2a: where the screen model's query answers go in `read` mode - the PTY, under the
/// writer lock and then the ledger (the order `write_session` takes them), each start-up CPR / DA
/// only when the ledger counted its question. On the session host nothing in its first
/// `HOST_ANSWERS_WINDOW`: the host answered the start-up questions, and a re-attach replays old ones.
/// Written by a thread of the session's own, in order: the writer lock is held for a whole submit
/// (typed slices, the Enter gap), and neither the PTY reader (which must keep draining Claude
/// Code's output) nor the frame pump (every session's frames) may wait on it. The ledger is
/// released before the write (the reader takes it on every chunk; a full PTY input buffer must not
/// stall the reader). The thread ends with the model (the sink is its only sender).
pub(super) fn model_answer_sink(
    writer: Arc<parking_lot::Mutex<Box<dyn std::io::Write + Send>>>,
    ledger: Option<Arc<parking_lot::Mutex<crate::pty::QueryLedger>>>,
    on_host: bool,
    started: Instant,
    session: String,
) -> crate::screen_model::AnswerSink {
    let (tx, rx) = std::sync::mpsc::channel::<Vec<String>>();
    std::thread::spawn(move || {
        for answers in rx {
            let admitted: Vec<String> = {
                let mut l = ledger.as_ref().map(|l| l.lock());
                crate::pty::admitted_answers(&answers, l.as_deref_mut())
                    .into_iter()
                    .map(str::to_owned)
                    .collect()
            };
            if admitted.is_empty() {
                continue;
            }
            let mut w = crate::pty::lock_pty_writer(&writer);
            for a in admitted {
                if let Err(e) = w.write_all(a.as_bytes()).and_then(|_| w.flush()) {
                    log::warn!("session {session}: a terminal query answer was not written: {e}");
                }
            }
        }
    });
    Arc::new(move |answers: Vec<String>| {
        if crate::pty::ledger_counts_questions(on_host, started.elapsed()) {
            let _ = tx.send(answers);
        }
    })
}

/// What the transcript tail task owns.
pub(super) struct TranscriptTail {
    pub app_emit: tauri::AppHandle,
    pub emit_uuid: String,
    pub pty_exited_tail: Arc<std::sync::atomic::AtomicBool>,
    pub backlog_tail: Arc<parking_lot::Mutex<Vec<u8>>>,
    pub obs_cwd_tail: std::path::PathBuf,
    pub jsonl_path: std::path::PathBuf,
    pub resuming: bool,
    /// B596: the transcript of the session this resume FORKED (a background resume answers with a
    /// new id whose file starts with a copy of this one's history).
    pub forked_from: Option<std::path::PathBuf>,
    /// B273: when the PTY last printed anything (epoch ms, beaten by the reader) - the tail polls
    /// fast while the session is live and slows down while it sits idle.
    pub last_out_tail: Arc<std::sync::atomic::AtomicU64>,
    /// B360: Claude Code drew its prompt (the reader's CcReadyScan) - a dialog in the backlog is
    /// behind it.
    pub cc_ready_tail: Arc<std::sync::atomic::AtomicBool>,
}

/// B273 (resource use at rest): how long the transcript tail waits before its next read. 60 ms
/// while the session is doing something - the terminal printed within the last 5 s, or the last
/// few reads brought lines - and 400 ms once it has sat quiet, so an idle pane no longer stats its
/// transcript 16 times a second for ever. A live turn always prints (Claude Code's spinner), so a
/// row still lands within 60 ms of being written while anything is happening.
pub(crate) const TAIL_FAST_MS: u64 = 60;
pub(crate) const TAIL_IDLE_MS: u64 = 400;
const TAIL_LIVE_WINDOW_MS: u64 = 5_000;
const TAIL_QUIET_READS: u32 = 10;

pub(crate) fn tail_poll_delay_ms(now_ms: u64, last_out_ms: u64, empty_reads: u32) -> u64 {
    let printed_recently = last_out_ms != 0 && now_ms.saturating_sub(last_out_ms) < TAIL_LIVE_WINDOW_MS;
    if printed_recently || empty_reads < TAIL_QUIET_READS {
        TAIL_FAST_MS
    } else {
        TAIL_IDLE_MS
    }
}

/// B765: how often a tail says in the log what it read and forwarded.
const TAIL_TALLY_EVERY: std::time::Duration = std::time::Duration::from_secs(60);

/// B765 (reports 2026-12-02-0041: a re-attached pane stopped showing records while Claude Code
/// wrote on): one log line per minute per tail, so the next time it happens the log says where the
/// records stop - not read (the file grew past the tail's offset), read but not forwarded, or
/// forwarded to the page (then the page dropped them). Quiet when nothing was read and nothing waits.
pub(crate) fn tail_tally_line(
    uuid: &str,
    file: &std::path::Path,
    read: u64,
    forwarded: u64,
    offset: u64,
    file_len: Option<u64>,
) -> Option<String> {
    let unread = file_len.is_some_and(|len| len > offset);
    if read == 0 && !unread {
        return None;
    }
    let name = file.file_name().and_then(|n| n.to_str()).unwrap_or("?");
    let len = file_len.map_or_else(|| "missing".to_string(), |l| l.to_string());
    Some(format!(
        "B765 tail {uuid}: {read} line(s) read, {forwarded} forwarded to the pane in the last minute; \
         {name} read to byte {offset} of {len}{}",
        if unread { " (UNREAD bytes wait)" } else { "" }
    ))
}

/// --- Transcript JSONL tail task: emit the SAME events as the `-p` reader ---
/// Forwards transcript rows to the pane, records observability events, synthesizes the turn-end
/// `result`, follows a conversation CC continued under a new id (B49), warns once about a session
/// parked on a first-run dialog, and on the PTY's end reports why it ended (exit code + last output).
pub(super) fn spawn_transcript_tail(t: TranscriptTail) -> tokio::task::JoinHandle<()> {
    let TranscriptTail {
        app_emit,
        emit_uuid,
        pty_exited_tail,
        backlog_tail,
        obs_cwd_tail,
        jsonl_path,
        resuming,
        forked_from,
        last_out_tail,
        cc_ready_tail,
    } = t;
    tokio::spawn(async move {
        let event_name = format!("claude-stream:{emit_uuid}");
        // T1368 F1: on resume the jsonl holds the FULL history (StreamView prepends it via
        // read_resume_transcript), so the tail starts at EOF. s703: a spawn whose transcript never
        // appears is almost always parked on a first-run dialog - probe it rather than call it active.
        let ready_probe = jsonl_path.clone();
        let spawned_at_probe = std::time::Instant::now();
        let mut warned_not_ready = false;
        let mut last_not_ready_check = std::time::Instant::now();
        let mut tail = if let Some(old) = forked_from.as_deref() {
            pty_transcript::JsonlTail::new_forked_from(jsonl_path, old)
        } else if resuming {
            pty_transcript::JsonlTail::new_from_end(jsonl_path)
        } else {
            pty_transcript::JsonlTail::new(jsonl_path)
        };
        let mut consecutive_errs = 0u32;
        let mut empty_reads = 0u32;
        // B765: what this tail read and forwarded since its last log line
        let (mut tally_read, mut tally_fwd) = (0u64, 0u64);
        let mut tally_since = std::time::Instant::now();
        // B483: the conversation this session's process holds (`/clear` starts a new one).
        let mut follow = crate::transcript_follow::ProcessFollow::new();
        loop {
            match tail.read_new_lines() {
                Ok(lines) => {
                    consecutive_errs = 0;
                    empty_reads = if lines.is_empty() {
                        empty_reads.saturating_add(1)
                    } else {
                        0
                    };
                    // B49: the conversation moved to a new session id (`←` on an empty prompt,
                    // CC 2.1.287) - followed after this batch, see below.
                    let continued_in = lines
                        .iter()
                        .rev()
                        .find_map(|l| pty_transcript::continued_in_target(l));
                    tally_read += lines.len() as u64;
                    for raw in lines {
                        // s825: context loads ride attachment rows the forwarder DROPS - read them raw.
                        {
                            let turn = app_emit
                                .state::<observability::ObservabilityState>()
                                .current_turn(&emit_uuid);
                            observability::publish(
                                &app_emit,
                                observability::extract_context_load_events(&emit_uuid, &raw, turn),
                            );
                        }
                        if let Some(line) = tail.forward(&raw) {
                            tally_fwd += 1;
                            let _ = app_emit
                                .emit(&event_name, serde_json::json!({ "type": "stdout", "line": line }));
                            // T617 s256: PTY AUQ is handled by the inline PtyAuqPrompt from the live
                            // xterm buffer; the AUQ tool_use reaches the transcript only AFTER the
                            // answer, so a modal raised from it would pop a duplicate.
                            let obs_state = app_emit.state::<observability::ObservabilityState>();
                            let turn = obs_state.current_turn(&emit_uuid);
                            observability::publish(
                                &app_emit,
                                observability::line_events(&emit_uuid, &line, turn, Some(&obs_cwd_tail)),
                            );
                            if observability::is_turn_boundary_line(&line) {
                                obs_state.bump_turn(&emit_uuid);
                            }
                            // T611: interactive turn end = system/turn_duration -> synthesize `result`
                            // so the frontend clears the "Generating" spinner.
                            if pty_transcript::is_turn_end_marker(&line) {
                                let _ = app_emit
                                    .emit(&event_name, pty_transcript::turn_end_result(&emit_uuid, &line));
                                obs_state.bump_turn(&emit_uuid);
                            }
                        }
                    }
                    if let Some(new_id) = continued_in {
                        log::info!(
                            "session {emit_uuid}: Claude Code continued the conversation as {new_id} \
                             (moved to its background) - the tail follows {:?}",
                            tail.path().with_file_name(format!("{new_id}.jsonl"))
                        );
                        tail.continue_in(&new_id);
                        crate::transcript_follow::set(&emit_uuid, &new_id);
                        follow.relearn();
                        let _ = app_emit.emit(
                            &event_name,
                            serde_json::json!({
                                "type": "stdout",
                                "line": serde_json::json!({
                                    "type": "system",
                                    "subtype": "session_continued",
                                    "session_id": emit_uuid,
                                    "continued_in": new_id,
                                }).to_string(),
                            }),
                        );
                    }
                    // B483: `/clear` (his, or a plugin's queued command) started a new conversation
                    // in this process: follow it, and say so, as Claude Code clears its own screen.
                    let tailing = tail.uuid();
                    let own_pid = || {
                        app_emit
                            .try_state::<SessionRegistry>()
                            .and_then(|reg| reg.sessions.lock().get(&emit_uuid).cloned())
                            .and_then(|h| h.lock().child_pid())
                    };
                    // B636: not while its process boots (its registry row may name a passing id).
                    let may_follow = crate::transcript_follow::may_follow(
                        cc_ready_tail.load(std::sync::atomic::Ordering::Relaxed),
                        spawned_at_probe.elapsed(),
                    );
                    let has_transcript =
                        |id: &str| tail.path().with_file_name(format!("{id}.jsonl")).is_file();
                    let switched = may_follow.then(|| follow.poll(&tailing, own_pid, has_transcript));
                    if let Some(new_id) = switched.flatten() {
                        log::info!(
                            "session {emit_uuid}: Claude Code's process now holds conversation {new_id} \
                             (was {tailing}; /clear starts a new one) - the tail follows it"
                        );
                        // B736: a /branch copies the conversation into the new session - continue
                        // there with the copies skipped (B49's way), not a /clear's fresh start
                        let branched = crate::transcript_follow::branched_from(
                            &tail.path().with_file_name(format!("{new_id}.jsonl")),
                            &tailing,
                        );
                        if branched {
                            tail.continue_in(&new_id);
                        } else {
                            tail.switch_to(&new_id);
                        }
                        crate::transcript_follow::set(&emit_uuid, &new_id);
                        empty_reads = 0;
                        let _ = app_emit.emit(
                            &event_name,
                            serde_json::json!({
                                "type": "stdout",
                                "line": serde_json::json!({
                                    "type": "system",
                                    "subtype": if branched { "session_branched" } else { "session_cleared" },
                                    "session_id": emit_uuid,
                                    "was": tailing,
                                    "now": new_id,
                                }).to_string(),
                            }),
                        );
                    }
                }
                Err(e) => {
                    consecutive_errs += 1;
                    log::warn!("spawn_session_pty tail error ({consecutive_errs}): {e}");
                    // Persistent failure (transcript removed mid-session, e.g. worktree cleanup): after
                    // ~3s signal the frontend once and exit (mirrors the `-p` reader).
                    if consecutive_errs >= 50 {
                        let _ = app_emit.emit(
                            &event_name,
                            serde_json::json!({
                                "type": "error",
                                "message": format!("transcript tail stopped after repeated read errors: {e}"),
                            }),
                        );
                        break;
                    }
                }
            }
            // s703: no transcript 30s after spawn AND the screen shows the first-run dialog -> say so
            // ONCE, in the log and to the frontend. T1822: no transcript alone is normal (written on
            // the first message); the screen is read at most once a second. B847: a first-run setup
            // screen (theme, sign-in, security notes) is said after 3 s.
            if !warned_not_ready
                && last_not_ready_check.elapsed().as_secs() >= 1
                && spawned_at_probe.elapsed().as_secs() >= FIRST_RUN_NOTICE_SECS
                && {
                    last_not_ready_check = std::time::Instant::now();
                    let screen = backlog_tail.lock();
                    not_ready_warning_due(
                        spawned_at_probe.elapsed().as_secs(),
                        resuming,
                        ready_probe.exists(),
                        cc_ready_tail.load(std::sync::atomic::Ordering::Relaxed),
                        &screen,
                    )
                }
            {
                warned_not_ready = true;
                log::warn!(
                    "session {emit_uuid}: Claude Code is parked on a start-up screen (first-run \
                     setup / folder trust) {} s after spawn; it is NOT processing anything yet",
                    spawned_at_probe.elapsed().as_secs()
                );
                let _ = app_emit.emit(
                    &event_name,
                    serde_json::json!({
                        "type": "stdout",
                        "line": serde_json::json!({
                            "type": "system",
                            "subtype": "not_ready_warning",
                            "session_id": emit_uuid,
                            "message": "Claude Code has not started this session: it is waiting on a start-up screen (first-run setup or folder trust). Answer it in the session's terminal; nothing is running yet.",
                        }).to_string(),
                    }),
                );
            }
            if tally_since.elapsed() >= TAIL_TALLY_EVERY {
                let len = std::fs::metadata(tail.path()).ok().map(|m| m.len());
                if let Some(line) =
                    tail_tally_line(&emit_uuid, tail.path(), tally_read, tally_fwd, tail.offset(), len)
                {
                    log::info!("{line}");
                }
                (tally_read, tally_fwd) = (0, 0);
                tally_since = std::time::Instant::now();
            }
            // 60 ms while the session is live (a snappy segment render), 400 ms while it sits idle.
            let delay = tail_poll_delay_ms(
                crate::now_epoch_ms(),
                last_out_tail.load(std::sync::atomic::Ordering::Relaxed),
                empty_reads,
            );
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            // T939: the raw reader saw the PTY exit -> flush final lines, emit "end" (mirrors `-p`),
            // then stop polling a static file.
            if pty_exited_tail.load(std::sync::atomic::Ordering::Relaxed) {
                if let Ok(lines) = tail.read_new_lines() {
                    for raw in lines {
                        if let Some(line) = tail.forward(&raw) {
                            let _ = app_emit
                                .emit(&event_name, serde_json::json!({ "type": "stdout", "line": line }));
                        }
                    }
                }
                // s836 point 15: a child that dies at boot writes no transcript; the end event
                // carries its exit code and last output lines, and the pane prints them. T1833: the pid.
                // B417 review: the signal (a Unix crash reads exit code 1 in portable-pty) and a gone
                // host travel apart from the code, so neither looks like an exit 1 of Claude Code's own.
                let (status, claude_pid): (Option<portable_pty::ExitStatus>, Option<u32>) = app_emit
                    .try_state::<SessionRegistry>()
                    .and_then(|reg| reg.sessions.lock().get(&emit_uuid).cloned())
                    .map(|h| {
                        let mut g = h.lock();
                        let SessionChild::Pty { child, .. } = &mut g._child;
                        (child.try_wait().ok().flatten(), child.process_id())
                    })
                    .unwrap_or((None, None));
                let EndStatus {
                    exit_code,
                    signal,
                    host_gone,
                } = end_status(status.as_ref());
                let tail_lines = {
                    let b = backlog_tail.lock();
                    crate::pty::tail_text_lines(&b, 50)
                };
                log::info!(
                    "session {emit_uuid} ended: exit_code={exit_code:?} signal={signal:?} host_gone={host_gone} last_line={:?}",
                    tail_lines.last()
                );
                // T1833 (s849): two sessions died in one second with no exit code and nothing on
                // disk could say why. Evidence at that moment; reads and logs only.
                if exit_code.is_none() {
                    crate::death_capture::capture(&emit_uuid, claude_pid, app_emit.path().app_log_dir().ok());
                }
                let _ = app_emit.emit(
                    &event_name,
                    serde_json::json!({
                        "type": "end",
                        "exit_code": exit_code,
                        "signal": signal,
                        "host_gone": host_gone,
                        "tail": tail_lines,
                    }),
                );
                break;
            }
        }
    })
}

/// B586: on the direct host the app runs the ConPTY itself, so a child's console-resize request
/// (`CSI 8 ; rows ; cols t`, e.g. around the repaint nudge) that differs from the viewer's grid is
/// answered here as the session host answers it (`crate::console_size`): the ConPTY is resized back
/// to the grid the panes parse. Serialised with `pty_resize` by the session's resize gate.
#[cfg(windows)]
fn put_back_console_size(
    app: &tauri::AppHandle,
    uuid: &str,
    reports: &mut crate::console_size::ConsoleSizeReports,
    request: Option<(u16, u16)>,
) {
    use crate::console_size::Correction;
    use tauri::Manager;
    // B586 review: the reader starts before the session is registered; a request read then is
    // kept and decided by a later read.
    let Some(registry) = app.try_state::<crate::SessionRegistry>() else {
        reports.keep(request);
        return;
    };
    let Some(handle) = registry.sessions.lock().get(uuid).cloned() else {
        reports.keep(request);
        return;
    };
    let gate = handle.lock().resize_gate.clone();
    let _serial = gate.lock();
    let g = handle.lock();
    let crate::SessionChild::Pty { _master, .. } = &g._child;
    let master = _master.get_size().ok().map(|s| (s.cols, s.rows));
    let packed = g.grid_size.load(std::sync::atomic::Ordering::SeqCst);
    let Some(grid) = crate::pty::reported_grid(packed, master) else {
        return;
    };
    match reports.decide(request, grid, now_epoch_ms()) {
        Correction::None => {}
        Correction::Capped {
            asked: (cols, rows),
            log,
        } => {
            if log {
                log::warn!("session {uuid}: the child keeps resizing its console ({cols}x{rows}); corrected again later");
            }
        }
        Correction::PutBack { asked: (cols, rows) } => {
            let size = PtySize {
                rows: grid.1,
                cols: grid.0,
                pixel_width: 0,
                pixel_height: 0,
            };
            match _master.resize(size) {
                Ok(()) => log::info!(
                    "session {uuid}: the child resized its console to {cols}x{rows}; put back on the viewer's {}x{}",
                    grid.0,
                    grid.1
                ),
                Err(e) => log::warn!("session {uuid}: putting the console back on {}x{} failed: {e}", grid.0, grid.1),
            }
        }
    }
}

/// The direct (or tmux) host: a local PTY running the plan's claude, or on the tmux host the
/// `tmux attach-session` client for a detached tmux session that runs it (T1753).
pub(super) fn open_direct_pty(
    pty_host: PtyHost,
    tmux: Option<&crate::tmux_host::TmuxHost>,
    session_uuid: &str,
    plan: &SpawnPlan,
    working_dir: &std::path::Path,
) -> Result<(PtyPair, bool), String> {
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 50,
            cols: 200,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("openpty: {e}"))?;

    // T1753 batch 2: on the tmux host the PTY runs `tmux attach-session`; `claude` lives in a
    // detached tmux session created (or found) below, from the SAME plan as the direct host.
    // B492: true when the tmux host re-attached a claude that was already running.
    let mut reattached = false;
    let (pty_program, pty_args) = match (pty_host, tmux) {
        (PtyHost::Tmux, Some(host)) => {
            match host_the_session(host, session_uuid, plan) {
                Ok((argv, again)) => {
                    reattached = again;
                    (host.bin.clone(), argv)
                }
                Err(e) => {
                    // "Start the session at all" beats "keep it alive": report and fall back to direct.
                    log::error!("spawn_session_pty: tmux host failed ({e}) — using direct");
                    (plan.program.clone(), plan.args.clone())
                }
            }
        }
        _ => (plan.program.clone(), plan.args.clone()),
    };

    let mut cmd = CommandBuilder::new(&pty_program);
    for a in &pty_args {
        cmd.arg(a);
    }
    // s698: CC-nesting vars are SCRUBBED (see is_cc_nesting_env, T1415). CommandBuilder inherits the
    // parent env, so only env_remove does the real work.
    for key in &plan.env_remove {
        cmd.env_remove(key);
    }
    for (key, value) in &plan.env {
        cmd.env(key, value);
    }
    // The plan's TERM reaches the direct child via `plan.env`; on the tmux host that loop configures
    // the ATTACH CLIENT (tmux refuses to attach without one), and the PANE's TERM is forced last in
    // its env file (B334) because `env -i` would wipe it.
    cmd.cwd(&plan.cwd);

    // s836 point 15: the EXACT argv, once, at session start (assembled from three config layers).
    log::info!(
        "spawn_session_pty: argv={:?} cwd={}",
        cmd.get_argv(),
        working_dir.display()
    );
    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("pty spawn: {e}"))?;
    drop(pair.slave);
    Ok(((pair.master, child), reattached))
}

/// B417 review: what the "end" event says about how the child ended.
#[derive(Debug, PartialEq)]
pub(super) struct EndStatus {
    /// the child's exit code; `None` when unknown or when the session host is gone.
    pub exit_code: Option<i32>,
    /// the signal that ended it (Unix; portable-pty then reports exit code 1 whatever the signal).
    pub signal: Option<String>,
    /// the session host died (its pipe closed without an `EXITED`): not Claude Code's exit at all.
    pub host_gone: bool,
}

pub(super) fn end_status(status: Option<&portable_pty::ExitStatus>) -> EndStatus {
    match status {
        None => EndStatus {
            exit_code: None,
            signal: None,
            host_gone: false,
        },
        Some(s) if s.signal() == Some(crate::host_client::HOST_GONE_SIGNAL) => EndStatus {
            exit_code: None,
            signal: None,
            host_gone: true,
        },
        Some(s) => EndStatus {
            exit_code: Some(s.exit_code() as i32),
            signal: s.signal().map(str::to_string),
            host_gone: false,
        },
    }
}

#[cfg(test)]
mod end_status_tests {
    use super::{end_status, EndStatus};
    use portable_pty::ExitStatus;

    #[test]
    fn b417_a_plain_exit_keeps_its_code() {
        let s = ExitStatus::with_exit_code(1);
        assert_eq!(
            end_status(Some(&s)),
            EndStatus {
                exit_code: Some(1),
                signal: None,
                host_gone: false
            }
        );
        assert_eq!(
            end_status(None),
            EndStatus {
                exit_code: None,
                signal: None,
                host_gone: false
            }
        );
    }

    #[test]
    fn b417_a_signal_travels_beside_the_code_portable_pty_sets_to_1() {
        let s = ExitStatus::with_signal("Segmentation fault");
        assert_eq!(
            end_status(Some(&s)),
            EndStatus {
                exit_code: Some(1),
                signal: Some("Segmentation fault".into()),
                host_gone: false
            }
        );
    }

    #[test]
    fn b417_a_gone_session_host_is_no_exit_code() {
        let s = ExitStatus::with_signal(crate::host_client::HOST_GONE_SIGNAL);
        assert_eq!(
            end_status(Some(&s)),
            EndStatus {
                exit_code: None,
                signal: None,
                host_gone: true
            }
        );
    }
}

#[cfg(test)]
mod b765_tail_tally_tests {
    use super::tail_tally_line;
    use std::path::Path;

    #[test]
    fn b765_a_quiet_tail_logs_nothing() {
        assert_eq!(
            tail_tally_line("u", Path::new("/p/u.jsonl"), 0, 0, 100, Some(100)),
            None
        );
    }

    #[test]
    fn b765_says_what_was_read_and_forwarded() {
        let l = tail_tally_line("u", Path::new("/p/u.jsonl"), 12, 9, 500, Some(500)).unwrap();
        assert!(l.contains("12 line(s) read, 9 forwarded"), "{l}");
        assert!(l.contains("u.jsonl read to byte 500 of 500"), "{l}");
        assert!(!l.contains("UNREAD"), "{l}");
    }

    #[test]
    fn b765_bytes_past_the_offset_are_named_even_with_nothing_read() {
        let l = tail_tally_line("u", Path::new("/p/u.jsonl"), 0, 0, 100, Some(4096)).unwrap();
        assert!(l.contains("read to byte 100 of 4096 (UNREAD bytes wait)"), "{l}");
    }
}

#[cfg(test)]
mod tail_pace_tests {
    use super::{tail_poll_delay_ms, TAIL_FAST_MS, TAIL_IDLE_MS};

    #[test]
    fn a_live_terminal_keeps_the_tail_fast() {
        // printed 1 s ago, even after many empty reads
        assert_eq!(tail_poll_delay_ms(100_000, 99_000, 500), TAIL_FAST_MS);
    }

    #[test]
    fn the_first_quiet_reads_stay_fast() {
        assert_eq!(tail_poll_delay_ms(100_000, 10_000, 0), TAIL_FAST_MS);
        assert_eq!(tail_poll_delay_ms(100_000, 10_000, 9), TAIL_FAST_MS);
    }

    #[test]
    fn an_idle_session_slows_down() {
        assert_eq!(tail_poll_delay_ms(100_000, 10_000, 10), TAIL_IDLE_MS);
        // never printed at all (a session parked before its first screen)
        assert_eq!(tail_poll_delay_ms(100_000, 0, 50), TAIL_IDLE_MS);
    }
}

/// B411 part 2a review: the writer of the screen model's query answers (`read` mode).
#[cfg(test)]
mod model_answer_sink_tests {
    use super::model_answer_sink;
    use crate::pty::{QueryLedger, HOST_ANSWERS_WINDOW};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    /// A PTY writer that records what reaches it.
    #[derive(Clone, Default)]
    struct Wire(Arc<parking_lot::Mutex<Vec<u8>>>);
    impl std::io::Write for Wire {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    type Writer = Arc<parking_lot::Mutex<Box<dyn std::io::Write + Send>>>;

    fn writer(wire: &Wire) -> Writer {
        Arc::new(parking_lot::Mutex::new(Box::new(wire.clone())))
    }

    /// Waits (bounded) until the wire holds `want`; returns what it holds.
    fn settle(wire: &Wire, want: &[u8]) -> Vec<u8> {
        let until = Instant::now() + Duration::from_secs(2);
        while Instant::now() < until && wire.0.lock().as_slice() != want {
            std::thread::sleep(Duration::from_millis(5));
        }
        wire.0.lock().clone()
    }

    fn answers(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn answers_are_written_in_order_and_the_ledger_drops_one_nobody_asked() {
        let wire = Wire::default();
        let ledger = Arc::new(parking_lot::Mutex::new(QueryLedger::default()));
        ledger.lock().observe_output(b"\x1b[6n");
        let sink = model_answer_sink(
            writer(&wire),
            Some(Arc::clone(&ledger)),
            false,
            Instant::now(),
            "alpha".into(),
        );
        // The CPR was asked; the DA1 was not (already answered); the DA2 is not the ledger's.
        sink(answers(&["\x1b[3;5R", "\x1b[?1;2c", "\x1b[>0;276;0c"]));
        sink(answers(&["\x1b[?2026;0$y"]));
        let want = b"\x1b[3;5R\x1b[>0;276;0c\x1b[?2026;0$y";
        assert_eq!(settle(&wire, want), want.to_vec());
    }

    #[test]
    fn on_the_session_host_nothing_is_written_in_its_first_window() {
        let wire = Wire::default();
        let sink = model_answer_sink(writer(&wire), None, true, Instant::now(), "beta".into());
        sink(answers(&["\x1b[1;1R", "\x1b[>0;276;0c"]));
        std::thread::sleep(Duration::from_millis(50));
        assert!(
            wire.0.lock().is_empty(),
            "the host answered these (or they are replayed)"
        );
        let Some(attached) = Instant::now().checked_sub(HOST_ANSWERS_WINDOW + Duration::from_millis(10))
        else {
            return; // a clock too young to go back (never on a running machine)
        };
        let late = model_answer_sink(writer(&wire), None, true, attached, "beta".into());
        late(answers(&["\x1b[>0;276;0c"]));
        assert_eq!(settle(&wire, b"\x1b[>0;276;0c"), b"\x1b[>0;276;0c".to_vec());
    }

    #[test]
    fn the_writer_thread_ends_with_the_sink_and_lets_go_of_the_pty() {
        let wire = Wire::default();
        let w = writer(&wire);
        let sink = model_answer_sink(Arc::clone(&w), None, false, Instant::now(), "gamma".into());
        assert_eq!(Arc::strong_count(&w), 2, "the thread holds the writer");
        sink(answers(&["\x1b[0n"]));
        assert_eq!(settle(&wire, b"\x1b[0n"), b"\x1b[0n".to_vec());
        drop(sink);
        let until = Instant::now() + Duration::from_secs(2);
        while Instant::now() < until && Arc::strong_count(&w) > 1 {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            Arc::strong_count(&w),
            1,
            "the thread ended and dropped its writer"
        );
    }

    /// The review's deadlock: the ledger is not held while the PTY write blocks.
    #[test]
    fn a_blocked_pty_write_does_not_hold_the_ledger() {
        struct Stuck(Arc<parking_lot::Mutex<()>>);
        impl std::io::Write for Stuck {
            fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
                drop(self.0.lock()); // blocks while the test holds the gate
                Ok(buf.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let gate = Arc::new(parking_lot::Mutex::new(()));
        let held = gate.lock();
        let w: Writer = Arc::new(parking_lot::Mutex::new(Box::new(Stuck(Arc::clone(&gate)))));
        let ledger = Arc::new(parking_lot::Mutex::new(QueryLedger::default()));
        let sink = model_answer_sink(
            Arc::clone(&w),
            Some(Arc::clone(&ledger)),
            false,
            Instant::now(),
            "alpha".into(),
        );
        sink(answers(&["\x1b[>0;276;0c"]));
        // The writer thread is now stuck in the write; the reader's ledger stays free.
        std::thread::sleep(Duration::from_millis(50));
        let free = ledger.try_lock_for(Duration::from_millis(200)).is_some();
        drop(held);
        assert!(free, "the ledger was held across a blocked PTY write");
    }
}
