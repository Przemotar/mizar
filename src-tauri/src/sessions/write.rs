//! Writing to a session: the hold until Claude Code has drawn its prompt,
//! the start-up dialog a blind Enter must never answer, and the exact bytes a PTY submit writes.
//! B83: moved out of `write_session` unchanged in behaviour; the PTY byte sequence is a function
//! of a writer now, so its order is tested (it was only ever seen live).

use super::*;
use crate::pty::WriteDisposition;

/// T1865: a send that reaches Claude Code before it drew its prompt sat 20-110+ s unconfirmed (7
/// of 17 accept runs). HOLD it - never refuse it - until the prompt is up, at most
/// `CC_READY_WAIT_MS`, then send anyway and say so. The flag is sticky, so this only ever waits on
/// a session's first send(s); the composer shows the wait via `cc-starting:<id>`.
///
/// B847: the wait ends at once when Claude Code shows its first-run setup instead (nothing answers
/// it by itself); the refusal after it (`trust_dialog_refusal_in`) keeps the message in the tray.
/// B877: and at once when he stopped the message (`HeldSend`).
pub(super) async fn hold_until_cc_ready(
    app: &tauri::AppHandle,
    session_id: &str,
    send: &HeldSend,
    cc_ready: &std::sync::atomic::AtomicBool,
    backlog: &parking_lot::Mutex<Vec<u8>>,
) {
    use std::sync::atomic::Ordering::Relaxed;
    if cc_ready.load(Relaxed) {
        return;
    }
    let event = format!("cc-starting:{session_id}");
    let _ = app.emit(&event, serde_json::json!({ "held": true }));
    let t0 = std::time::Instant::now();
    let limit = std::time::Duration::from_millis(crate::pty::CC_READY_WAIT_MS);
    let mut looked = std::time::Instant::now();
    while !cc_ready.load(Relaxed) && !send.stopped() && t0.elapsed() < limit {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        if looked.elapsed() >= std::time::Duration::from_millis(500) {
            looked = std::time::Instant::now();
            if first_run_in(&backlog.lock()) {
                break;
            }
        }
    }
    let _ = app.emit(&event, serde_json::json!({ "held": false }));
    if send.stopped() {
        return;
    }
    if cc_ready.load(Relaxed) {
        log::info!(
            "write_session held (session={session_id}) {} ms until Claude Code drew its prompt",
            t0.elapsed().as_millis()
        );
        // B783 (the Mac QA run 2.12, C35): the first message written the moment the prompt was
        // drawn stayed in Claude Code's input box unsent while later ones went through; its input
        // takes a moment more than its first frame. Only a held send pays this.
        tokio::time::sleep(std::time::Duration::from_millis(AFTER_PROMPT_SETTLE_MS)).await;
    } else if first_run_in(&backlog.lock()) {
        log::warn!(
            "write_session (session={session_id}): Claude Code shows its first-run setup after {} ms - not sent",
            t0.elapsed().as_millis()
        );
    } else {
        log::warn!(
            "write_session (session={session_id}): no Claude Code prompt within {} ms - sending anyway",
            crate::pty::CC_READY_WAIT_MS
        );
    }
}

/// B783: the pause after Claude Code's first prompt before a held send is written.
pub(super) const AFTER_PROMPT_SETTLE_MS: u64 = 400;

/// B877: what the composer gets back for a message he stopped before a byte of it was written.
pub(super) const STOPPED_BEFORE_SENT: &str = "stopped before it was sent";

/// B877 (code review 21.12): a message still waiting here for Claude Code's first prompt, or for the send
/// before it, ran up to 30 s after he had pressed Esc on it. Each waiting send is counted per session with
/// the number of stops it has seen; `stop_held_sends` adds one, and `commit` - the last step before the
/// first byte - refuses a send that was stopped, under the same lock.
pub(super) struct HeldSend {
    session: String,
    stops_seen: u64,
}

#[derive(Default)]
struct Held {
    waiting: usize,
    stops: u64,
}

fn held_sends() -> &'static parking_lot::Mutex<std::collections::HashMap<String, Held>> {
    static HELD: std::sync::OnceLock<parking_lot::Mutex<std::collections::HashMap<String, Held>>> =
        std::sync::OnceLock::new();
    HELD.get_or_init(Default::default)
}

impl HeldSend {
    pub(super) fn enter(session: &str) -> Self {
        let mut all = held_sends().lock();
        let held = all.entry(session.to_string()).or_default();
        held.waiting += 1;
        Self {
            session: session.to_string(),
            stops_seen: held.stops,
        }
    }

    pub(super) fn stopped(&self) -> bool {
        held_sends()
            .lock()
            .get(&self.session)
            .is_some_and(|h| h.stops != self.stops_seen)
    }

    /// The message is written now: a stop from here on is an interrupt (`stop_held_sends` no longer
    /// counts it). Asked and taken off the count under one lock.
    pub(super) fn commit(mut self) -> Result<(), String> {
        let session = std::mem::take(&mut self.session); // the drop has nothing left to take off
        match leave(&session, Some(self.stops_seen)) {
            true => Err(STOPPED_BEFORE_SENT.to_string()),
            false => Ok(()),
        }
    }
}

impl Drop for HeldSend {
    fn drop(&mut self) {
        leave(&self.session, None);
    }
}

/// One send fewer waits; was it stopped (when asked with the stops it had seen)?
fn leave(session: &str, seen: Option<u64>) -> bool {
    let mut all = held_sends().lock();
    let Some(h) = all.get_mut(session) else {
        return false;
    };
    let stopped = seen.is_some_and(|s| s != h.stops);
    h.waiting -= 1;
    if h.waiting == 0 {
        all.remove(session);
    }
    stopped
}

/// Stops every message of the session that has not been written yet; false = none was waiting.
#[tauri::command(async)]
pub fn stop_held_sends(session_id: String) -> bool {
    match held_sends().lock().get_mut(&session_id) {
        Some(h) => {
            h.stops += 1;
            true
        }
        None => false,
    }
}

/// B783 (the Mac QA run 2.12, C35): a session's user sends go out one at a time, in the order they
/// were made. Each send used to wait for Claude Code's prompt on its own; when the prompt came
/// they all woke within one 50 ms tick and raced, so the first message typed during start-up was
/// run last. The turn is held from before the wait until the write is done (tokio's mutex is
/// first-come, first-served).
pub(super) async fn send_turn(session_id: &str) -> tokio::sync::OwnedMutexGuard<()> {
    type Turns = parking_lot::Mutex<std::collections::HashMap<String, Arc<tokio::sync::Mutex<()>>>>;
    static ORDER: std::sync::OnceLock<Turns> = std::sync::OnceLock::new();
    let turn = ORDER
        .get_or_init(Default::default)
        .lock()
        .entry(session_id.to_string())
        .or_default()
        .clone();
    turn.lock_owned().await
}

/// The one screen a blind CR must never land on (see `pty::trust_dialog_refusal`): a start-up
/// confirm dialog, whose defaulted answer is "No, exit". Read off the last 8 KB of the backlog.
/// B847: and Claude Code's first-run setup (theme, sign-in, security notes), where the text would go
/// into the picker and its Enter choose for him - only while Claude Code has not drawn its first
/// prompt (`prompt_drawn`, the sticky `cc_ready`): the setup comes before it and never after, while
/// its words ("Let's get started.") can sit in a reply's tail long after (the review of 12.12: every
/// send was refused after such a reply, the footer not being redrawn).
pub(super) fn trust_dialog_refusal_in(backlog: &[u8], prompt_drawn: bool) -> Option<String> {
    let screen = pty_transcript::screen_text(backlog, pty_transcript::SCREEN_TAIL);
    crate::pty::trust_dialog_refusal(&screen).or_else(|| {
        if prompt_drawn {
            None
        } else {
            crate::first_run::first_run_refusal(&screen)
        }
    })
}

/// B847: is Claude Code's first-run setup current in this backlog?
fn first_run_in(backlog: &[u8]) -> bool {
    crate::first_run::first_run_screen_is_current(&pty_transcript::screen_text(
        backlog,
        pty_transcript::SCREEN_TAIL,
    ))
}

/// The two pauses of a PTY submit.
/// B637: a write error that means the pane's terminal end is gone for good: the pipe is closed
/// (Windows 232 "the pipe is being closed", 109 "the pipe has been ended", 233 "no process is on the
/// other end") or broken (Unix EPIPE, os error 32). The OS words are localised (his PC said "Trwa
/// zamykanie potoku"), so the code decides, not the text.
pub(super) fn pipe_closed(err: &str) -> bool {
    ["(os error 232)", "(os error 109)", "(os error 233)"]
        .iter()
        .any(|c| err.contains(c))
        || (cfg!(unix) && err.contains("(os error 32)"))
}

/// B637: what the composer says when the pane's terminal end is gone (the pane ends with it). E3: the
/// composer knows these words (src/lib/lost-terminal.ts), attaches the session again and sends the
/// message from the new pane; they reach him only when that take back did not happen.
pub(super) const LOST_TERMINAL: &str =
    "the pane lost its connection to this session (Claude Code may still be running) - Resume attaches it again";

/// B637 (reports 2026-11-24-1839 / 1840, MEASURED in his log): the `claude attach` client of a pane
/// crashed at its start (exit 0xC0000409) while the background session itself went on; the pane's
/// "end" went out before the pane listened, so it stayed live-looking and every send failed on the
/// closed pipe ("os error 232"), the text back in the box each time. A write that finds the pipe
/// closed now ends the pane (Resume attaches it again) instead of failing silently forever.
pub(super) fn dead_pipe_ends_the_pane(
    app: &tauri::AppHandle,
    handle: &Arc<parking_lot::Mutex<SessionHandle>>,
    session_id: &str,
    err: String,
) -> String {
    if !pipe_closed(&err) {
        return err;
    }
    end_the_pane(app, handle, session_id, &err)
}

/// E3 (B637), MEASURED 2026-11-25 on the audit instance: on the session host the ConPTY outlives
/// the pane's `claude attach` client, so a write after the client died "succeeds" into nothing (no
/// os error 232; the log said delivered, the message never arrived). A child that already exited
/// is therefore a lost terminal before any byte goes: the same end and the same answer, which the
/// composer takes as "attach again and send again".
pub(super) fn lost_before_write(
    app: &tauri::AppHandle,
    handle: &Arc<parking_lot::Mutex<SessionHandle>>,
    session_id: &str,
) -> Result<(), String> {
    if child_exit(handle).is_none() {
        return Ok(());
    }
    Err(end_the_pane(
        app,
        handle,
        session_id,
        "the pane's terminal process has exited",
    ))
}

fn child_exit(handle: &Arc<parking_lot::Mutex<SessionHandle>>) -> Option<portable_pty::ExitStatus> {
    let mut g = handle.lock();
    let SessionChild::Pty { child, .. } = &mut g._child;
    child.try_wait().ok().flatten()
}

fn end_the_pane(
    app: &tauri::AppHandle,
    handle: &Arc<parking_lot::Mutex<SessionHandle>>,
    session_id: &str,
    err: &str,
) -> String {
    let status = child_exit(handle);
    let tail = crate::pty::tail_text_lines(&handle.lock().out_backlog.lock(), 50);
    let end = super::pty_io::end_status(status.as_ref());
    log::warn!(
        "write_session (session={session_id}): {err} - the pane's terminal is gone \
         (exit_code={:?} host_gone={}); the pane ends so Resume can attach it again",
        end.exit_code,
        end.host_gone
    );
    let _ = app.emit(
        &format!("claude-stream:{session_id}"),
        serde_json::json!({
            "type": "end",
            "exit_code": end.exit_code,
            "signal": end.signal,
            "host_gone": end.host_gone,
            "tail": tail,
        }),
    );
    LOST_TERMINAL.to_string()
}

pub(super) struct SubmitTiming {
    /// Between the text and its Enter: a CR concatenated onto a paste was eaten mid-ingest (s256).
    pub enter_gap: std::time::Duration,
    /// Between typed slices (T1772 reopened).
    pub slice_gap: std::time::Duration,
}

pub(super) const SUBMIT_TIMING: SubmitTiming = SubmitTiming {
    enter_gap: std::time::Duration::from_millis(350),
    slice_gap: std::time::Duration::from_millis(crate::pty::TYPED_SLICE_GAP_MS),
};

/// The bytes one write to a PTY session puts on the wire, in order. `Ok(false)` = a protocol reply
/// dropped because the start-up responder already answered that question; `Ok(true)` = written.
/// The caller holds the writer lock for the whole sequence, so a concurrent interrupt or second
/// submit cannot interleave its bytes mid-submit (T1368 F2, audit M5).
pub(super) fn submit_bytes<W: std::io::Write + ?Sized>(
    w: &mut W,
    disposition: WriteDisposition,
    data: &str,
    query_ledger: Option<&Arc<parking_lot::Mutex<crate::pty::QueryLedger>>>,
    markers_reach_child: bool,
    timing: &SubmitTiming,
    session: &str,
) -> Result<bool, String> {
    use WriteDisposition as D;
    if disposition == D::RawPassthrough {
        // Raw passthrough. A capability reply is a byte sequence the application is parsing
        // byte-for-byte; bracketed-wrapping it (and appending CR) turns `ESC[?1;2c` into a
        // SUBMITTED user message — which is how a terminal handshake ends up in the conversation
        // as if someone typed it.
        //
        // Stray `C` (s849): the start-up responder may already have answered this question; a
        // second `ESC[1;1R` reaches claude as the F3 key, shown as `C`.
        if let Some(l) = query_ledger {
            if !l.lock().admit_reply(data.as_bytes()) {
                log::info!("pty protocol reply dropped, already answered (session={session}): {data:?}");
                return Ok(false);
            }
        }
        w.write_all(data.as_bytes())
            .map_err(|e| format!("pty protocol write: {e}"))?;
        w.flush().map_err(|e| format!("pty flush: {e}"))?;
        return Ok(true);
    }
    let enter = |w: &mut W| -> Result<(), String> {
        std::thread::sleep(timing.enter_gap);
        w.write_all(b"\r").map_err(|e| format!("pty enter: {e}"))?;
        w.flush().map_err(|e| format!("pty flush: {e}"))
    };
    // B938: never typed after what the line still holds. Only at Claude Code's own prompt (paste mode on).
    if disposition == D::SubmitBracketed {
        w.write_all(&crate::pty::empty_input_line_keys())
            .map_err(|e| format!("pty empty line: {e}"))?;
    }
    if crate::pty::submit_is_typed(data, markers_reach_child) {
        // T1772 reopened (s849): the SYSTEM ConPTY strips the paste markers and hands the child
        // ~1 KB reads, which Claude Code turned into several paste blocks cut mid-word. Without
        // the sidecar ConPTY, long or multi-line text is TYPED in small slices instead (see
        // `pty::typed_submit_slices`), then Enter after the gap. With it, the bracketed write
        // below arrives as one paste block.
        for slice in crate::pty::typed_submit_slices(data) {
            w.write_all(&slice).map_err(|e| format!("pty typed write: {e}"))?;
            w.flush().map_err(|e| format!("pty flush: {e}"))?;
            std::thread::sleep(timing.slice_gap);
        }
        enter(w)?;
    } else if disposition == D::SubmitBracketed {
        // Bracketed-paste wrap, THEN the CR after a gap (a CR concatenated onto the paste was
        // eaten mid-ingest — s256 submit regression).
        let bytes = build_pty_submit(data, true);
        w.write_all(&bytes).map_err(|e| format!("pty paste: {e}"))?;
        w.flush().map_err(|e| format!("pty flush: {e}"))?;
        enter(w)?;
    } else {
        let (first, delay_cr) = build_pty_submit_legacy(data);
        w.write_all(&first).map_err(|e| format!("pty write: {e}"))?;
        w.flush().map_err(|e| format!("pty flush: {e}"))?;
        if delay_cr {
            enter(w)?;
        }
    }
    Ok(true)
}

/// B656: what an echo-confirmed submit did, for its log line (the evidence for `repaste_after`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct EchoOutcome {
    pub enters: u32,
    pub shown: bool,
    pub pastes: u32,
    /// ms from the first paste to the text showing, when it showed
    pub echo_ms: Option<u128>,
}

/// B541 / B656: the pauses of a submit that waits for its echo and confirms its Enter.
pub(super) struct EchoTiming {
    /// How long an Enter may take to start the turn (or queue the message) before it is sent again.
    pub attempt: std::time::Duration,
    /// How long the pasted text may take to show; after this the Enter goes anyway, logged.
    pub deadline: std::time::Duration,
    pub poll: std::time::Duration,
    /// B656: the Enters a submit sends at most (an Enter on an empty input line does nothing).
    pub max_enters: u32,
    /// B656: no trace of the text this long after the paste = Claude Code dropped it (measured
    /// 2026-11-26 on 2.1.332: a kept paste showed 1.1 s late in a probe and ~3.4 s late on his
    /// machine; a dropped one never showed in 15 s), so it is pasted once more, never sooner.
    /// 12.12 (qa-run on the audit instance, 2.1.332, the machine loaded by a Windows Sandbox and
    /// builds): kept first pastes showed 6-9 s late, so the second paste at 6 s doubled 6 of 16
    /// first messages ("B541 echo seen after 2 paste(s) ... text showed at 6036-8794 ms"); 12 s.
    pub repaste_after: std::time::Duration,
}

#[cfg(test)]
mod echo_timing_tests {
    /// 12.12: a kept first paste drawn up to ~9 s late (a loaded machine) is never pasted again.
    #[test]
    fn a_paste_drawn_9_s_late_is_not_pasted_again() {
        assert!(super::ECHO_TIMING.repaste_after > std::time::Duration::from_secs(9));
        assert!(super::ECHO_TIMING.deadline > super::ECHO_TIMING.repaste_after);
    }
}

pub(super) const ECHO_TIMING: EchoTiming = EchoTiming {
    attempt: std::time::Duration::from_millis(2000),
    deadline: std::time::Duration::from_secs(20),
    poll: std::time::Duration::from_millis(25),
    max_enters: 3,
    repaste_after: std::time::Duration::from_secs(12),
};

/// B656: the most of the output since the paste that is read for "already busy" (a frame is a few KB).
const RECENT_SCREEN_BYTES: usize = 32 * 1024;

/// B759: was a turn already running at the Enter? Read only from what Claude Code drew since the
/// paste (a running turn redraws its spinner with the echo); the last 32 KB of the ring could hold
/// an earlier turn's spinner or 'Queued' line (a re-attach repaints the history), which switched the
/// B656 retry off for a session that was not busy at all. A miss here is the safe side: in a running
/// turn the spinner redraws within a second of the Enter, so `started` is true before any retry.
pub(crate) fn busy_since(ring: &[u8], total_then: u64, total_now: u64) -> bool {
    let start = ring_start_since(ring.len(), total_then, total_now);
    submit_started(&pty_transcript::screen_text(&ring[start..], RECENT_SCREEN_BYTES))
}

/// B656: an Enter took the message once a turn runs (its spinner) or it is `Queued` behind one.
pub(crate) fn submit_started(drawn_since: &str) -> bool {
    let drawn = pty_transcript::squash_ws(drawn_since);
    drawn.contains(pty_transcript::RUNNING_TURN) || drawn.contains("Queued")
}

/// B655: where in the capped ring the bytes drawn since a moment start. `total_then` / `total_now`
/// count every byte ever appended; the ring holds only the newest `ring_len` of them (at its cap
/// it drops the oldest, so an index taken at the paste stops marking it: the slice from there was
/// empty for good and every message was pasted again and again).
pub(crate) fn ring_start_since(ring_len: usize, total_then: u64, total_now: u64) -> usize {
    let since = total_now.saturating_sub(total_then);
    ring_len - (since.min(ring_len as u64) as usize)
}

/// B541: what shows on Claude Code's input line once it took `data`: the first 40 characters of its
/// first non-empty line, whitespace dropped (a repaint may move the cursor instead of writing spaces).
/// E3 (B637), MEASURED 2026-11-25: 12 were too few - an attach repaints the history, and an earlier
/// message with the same start ("Reply with exactly one word: pineapple" before "...: mango") read
/// as the echo of a paste the attach had dropped.
pub(crate) fn echo_needle(data: &str) -> String {
    let line = first_line(data);
    // B656 (review): a leading `!` turns Claude Code's input to bash mode, drawn as a mode, not text
    let line = line.trim_start_matches('!').trim_start();
    pty_transcript::squash_ws(line).chars().take(40).collect()
}

fn first_line(data: &str) -> &str {
    data.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("")
}

/// B541: does the screen drawn since the paste show it? The needle, or Claude Code's
/// `[Pasted text #N ...]` that stands for a long paste.
pub(crate) fn echo_seen(drawn_since: &str, needle: &str) -> bool {
    let drawn = pty_transcript::squash_ws(drawn_since);
    (!needle.is_empty() && drawn.contains(needle)) || drawn.contains("[Pastedtext")
}

/// B899: `echo_seen`, or the picture `data` starts with. Claude Code draws a pasted picture's path
/// as `[Image #N]`, so the needle never shows. Read from the whole line: the needle's 40
/// characters end before a real path's extension.
pub(crate) fn paste_seen(drawn_since: &str, data: &str) -> bool {
    echo_seen(drawn_since, &echo_needle(data))
        || (names_a_picture(first_line(data))
            && picture_waits_in_input(&pty_transcript::squash_ws(drawn_since)))
}

fn names_a_picture(line: &str) -> bool {
    let line = line.to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp"]
        .iter()
        .any(|ext| line.contains(ext))
}

/// B899: a picture sits in the input line: an `[Image #N]` with no `⎿ [Image #N]` row. MEASURED on
/// 2.1.354: every picture of a message already sent has that row under it, so a history repainted by
/// an attach or a resize is not taken for the echo.
fn picture_waits_in_input(drawn: &str) -> bool {
    drawn.match_indices("[Image#").any(|(at, _)| {
        let mark = &drawn[at..];
        mark.find(']')
            .is_some_and(|end| !drawn.contains(&format!("⎿{}", &mark[..=end])))
    })
}

/// B541 (report 2026-11-19-1029, MEASURED on 2.1.328): input sent to a session just started with
/// `--bg` while its SessionStart hooks ran was dropped, so the text was pasted again until it
/// showed. B656 (his screenshots 2026-11-26, MEASURED on 2.1.332 with a 6 s SessionStart hook):
/// Claude Code mostly KEEPS that input and draws it late (1.1 s in a probe, ~3.4 s on his machine),
/// so every re-paste after 1.2 s was a copy on its input line (3 copies, and an Enter that did not
/// take); but it still DROPS one sometimes (QA C33 the same night: nothing in 15 s, the message
/// lost). The text is pasted once, and once more only when no trace of it showed for
/// `repaste_after` (12 s, past the latest late draw measured); the Enter waits for it to show (or
/// the deadline); then the Enter itself is confirmed - a turn starts or the message is queued -
/// and only the Enter is sent again (`retry_enter`: never for a slash command, where a second
/// Enter picks a menu row). B899: `taken` = a turn began since the paste, so another Enter (the
/// page's own, for a message left in the input line) sent it: it is not pasted again. Returns the
/// Enters sent and whether the text showed.
pub(super) fn submit_until_echoed(
    write_text: &mut dyn FnMut() -> Result<(), String>,
    echoed: &mut dyn FnMut() -> bool,
    taken: &mut dyn FnMut() -> bool,
    enter: &mut dyn FnMut() -> Result<(), String>,
    started: &mut dyn FnMut() -> bool,
    retry_enter: bool,
    timing: &EchoTiming,
) -> Result<EchoOutcome, String> {
    write_text()?;
    let t0 = std::time::Instant::now();
    let mut shown = false;
    let mut repasted = false;
    let mut echo_ms = None;
    while t0.elapsed() < timing.deadline {
        if echoed() {
            shown = true;
            echo_ms = Some(t0.elapsed().as_millis());
            break;
        }
        if !repasted && t0.elapsed() >= timing.repaste_after {
            if taken() {
                break;
            }
            repasted = true;
            write_text()?;
        }
        std::thread::sleep(timing.poll);
    }
    let mut enters = 0u32;
    loop {
        enter()?;
        enters += 1;
        if !retry_enter || enters >= timing.max_enters {
            return Ok(EchoOutcome {
                enters,
                shown,
                pastes: 1 + u32::from(repasted),
                echo_ms,
            });
        }
        let te = std::time::Instant::now();
        while te.elapsed() < timing.attempt {
            if started() {
                return Ok(EchoOutcome {
                    enters,
                    shown,
                    pastes: 1 + u32::from(repasted),
                    echo_ms,
                });
            }
            std::thread::sleep(timing.poll);
        }
    }
}

/// B541: `submit_until_echoed` on a live PTY: the bracketed paste, the screen drawn since the first
/// paste (the backlog), and the Enter after the usual gap. The writer lock is taken per write, not
/// across the wait, so the terminal-query responder can still answer in between.
pub(super) fn submit_echo_confirmed(
    writer: &crate::pty::PtyWriter,
    backlog: &Arc<parking_lot::Mutex<Vec<u8>>>,
    out_bytes: &Arc<std::sync::atomic::AtomicU64>,
    data: &str,
) -> Result<EchoOutcome, String> {
    // B655: the byte total, read under the ring's lock (the reader appends and counts under it)
    let (total_at_paste, busy_at_paste) = {
        let b = backlog.lock();
        (
            out_bytes.load(std::sync::atomic::Ordering::Relaxed),
            submit_started(&pty_transcript::screen_text(&b, RECENT_SCREEN_BYTES)),
        )
    };
    let paste = crate::pty::build_pty_submit(data, true);
    let mut write_text = || -> Result<(), String> {
        let mut w = crate::pty::lock_pty_writer(writer);
        // B938: a second paste never doubles a first one that was only late
        w.write_all(&crate::pty::empty_input_line_keys())
            .map_err(|e| format!("pty empty line: {e}"))?;
        w.write_all(&paste).map_err(|e| format!("pty paste: {e}"))?;
        w.flush().map_err(|e| format!("pty flush: {e}"))
    };
    let mut echoed = || {
        let b = backlog.lock();
        let start = ring_start_since(
            b.len(),
            total_at_paste,
            out_bytes.load(std::sync::atomic::Ordering::Relaxed),
        );
        paste_seen(&pty_transcript::screen_text(&b[start..], usize::MAX), data)
    };
    // B899: only for a picture, whose mark leaves the input line with it; words still show once sent, so
    // a turn that begins without them is another one's. A turn that ran at the paste proves nothing.
    let picture = names_a_picture(first_line(data));
    let mut taken = || {
        picture
            && !busy_at_paste
            && busy_since(
                &backlog.lock(),
                total_at_paste,
                out_bytes.load(std::sync::atomic::Ordering::Relaxed),
            )
    };
    // B656: the byte total at the last Enter, for "did that Enter start the turn"
    let total_at_enter = std::cell::Cell::new(total_at_paste);
    // B656 (independent review): a session already in a turn redraws its spinner all the time, so
    // "a spinner after the Enter" proves nothing there; such a submit gets its one Enter only (the
    // retry is for a session that is starting, where no spinner runs yet).
    let busy_before = std::cell::Cell::new(None::<bool>);
    let mut enter = || -> Result<(), String> {
        std::thread::sleep(SUBMIT_TIMING.enter_gap);
        let mut w = crate::pty::lock_pty_writer(writer);
        {
            let b = backlog.lock();
            total_at_enter.set(out_bytes.load(std::sync::atomic::Ordering::Relaxed));
            if busy_before.get().is_none() {
                busy_before.set(Some(busy_since(&b, total_at_paste, total_at_enter.get())));
            }
        }
        w.write_all(b"\r").map_err(|e| format!("pty enter: {e}"))?;
        w.flush().map_err(|e| format!("pty flush: {e}"))
    };
    let mut started = || {
        if busy_before.get() == Some(true) {
            return true;
        }
        let b = backlog.lock();
        let start = ring_start_since(
            b.len(),
            total_at_enter.get(),
            out_bytes.load(std::sync::atomic::Ordering::Relaxed),
        );
        submit_started(&pty_transcript::screen_text(&b[start..], usize::MAX))
    };
    let retry_enter = !data.trim_start().starts_with('/');
    submit_until_echoed(
        &mut write_text,
        &mut echoed,
        &mut taken,
        &mut enter,
        &mut started,
        retry_enter,
        &ECHO_TIMING,
    )
}

#[cfg(test)]
mod echo_tests {
    use super::*;

    // B759 (the 0.2 code review): an earlier turn's spinner or 'Queued' line in the ring before the
    // paste does not make the session busy; a spinner drawn since the paste does
    #[test]
    fn b759_busy_is_read_from_what_was_drawn_since_the_paste() {
        let old = format!("{} (12s)\r\nQueued · ctrl+x\r\n", pty_transcript::RUNNING_TURN);
        let echo = "> hello there\r\n";
        let ring = format!("{old}{echo}").into_bytes();
        let total_now = ring.len() as u64;
        let at_paste = old.len() as u64;
        assert!(!busy_since(&ring, at_paste, total_now), "an old spinner counted");
        let busy = format!("{old}{echo}{} (3s)\r\n", pty_transcript::RUNNING_TURN).into_bytes();
        assert!(busy_since(&busy, at_paste, busy.len() as u64));
    }

    const FAST: EchoTiming = EchoTiming {
        attempt: std::time::Duration::from_millis(20),
        deadline: std::time::Duration::from_millis(1000),
        poll: std::time::Duration::from_millis(1),
        max_enters: 3,
        repaste_after: std::time::Duration::from_millis(100),
    };

    // B655 (reports 2026-11-25-2319 / -2320, his log: 'echo NOT seen ... after 13 paste(s)'): in a
    // long session the ring is at its 2 MB cap, the index taken at the paste equalled its length
    // for good, the slice after it stayed empty and every message was pasted 13 times. The bytes
    // drawn since the paste are found by the running total, full ring or not.
    #[test]
    fn b655_a_full_ring_still_shows_what_was_drawn_since_the_paste() {
        let cap = 64;
        let mut ring = Vec::new();
        let mut total = 0u64;
        let push = |ring: &mut Vec<u8>, total: &mut u64, bytes: &[u8]| {
            crate::sessions::append_capped(ring, bytes, cap);
            *total += bytes.len() as u64;
        };
        push(&mut ring, &mut total, &[b'x'; 200]); // a long session: the ring is full
        let at_paste = total;
        assert_eq!(ring_start_since(ring.len(), at_paste, total), ring.len());
        push(&mut ring, &mut total, b"> Why are we in a worktree?");
        let start = ring_start_since(ring.len(), at_paste, total);
        let drawn = String::from_utf8_lossy(&ring[start..]).to_string();
        assert!(echo_seen(&drawn, &echo_needle("Why are we in a worktree?")));
        // more than the ring holds since the paste: the whole ring is new
        push(&mut ring, &mut total, &[b'y'; 100]);
        assert_eq!(ring_start_since(ring.len(), at_paste, total), 0);
    }

    // B656 (his screenshots 2026-11-26; MEASURED on 2.1.332 with a 6 s SessionStart hook: the text
    // showed 1.1 s after the paste, longer on his machine): a text that shows late is never pasted
    // again - one paste, then the Enter once it shows.
    #[test]
    fn b656_a_late_echo_is_one_paste_and_one_enter() {
        let needle = echo_needle("  \nGrüße, what is new?");
        assert_eq!(needle, "Grüße,whatisnew?");
        assert_eq!(echo_needle("! git status"), "gitstatus");
        let screen = std::cell::RefCell::new(String::from("Claude Code v2.1.332 ... Try \"how do I\""));
        let polls = std::cell::Cell::new(0u32);
        let log = std::cell::RefCell::new(Vec::<&str>::new());
        let r = submit_until_echoed(
            &mut || {
                log.borrow_mut().push("paste");
                Ok(())
            },
            &mut || {
                // drawn late, with a cursor move inside, well past the old 1.2 s re-paste window
                polls.set(polls.get() + 1);
                if polls.get() == 40 {
                    screen.borrow_mut().push_str("> Grüße,\x1b[1Cwhat is new?");
                }
                echo_seen(&crate::pty_transcript::strip_ansi(&screen.borrow()), &needle)
            },
            &mut || false,
            &mut || {
                log.borrow_mut().push("enter");
                Ok(())
            },
            &mut || true,
            true,
            &EchoTiming {
                deadline: std::time::Duration::from_secs(5),
                repaste_after: std::time::Duration::from_secs(4),
                ..FAST
            },
        )
        .unwrap();
        assert_eq!((r.enters, r.shown, r.pastes), (1, true, 1));
        assert!(r.echo_ms.is_some());
        assert_eq!(*log.borrow(), vec!["paste", "enter"]);
        assert!(echo_seen("[Pasted text #1 +40 lines]", "x"));
    }

    // B656: his case - the text showed, the Enter did not start the turn: only the Enter goes again,
    // until the spinner (or Claude Code's queue mark) shows; a text that never shows is still one paste.
    #[test]
    fn b656_an_enter_that_did_not_take_is_sent_again_the_text_never() {
        let log = std::cell::RefCell::new(Vec::<&str>::new());
        let starts = std::cell::Cell::new(0u32);
        let r = submit_until_echoed(
            &mut || {
                log.borrow_mut().push("paste");
                Ok(())
            },
            &mut || true,
            &mut || false,
            &mut || {
                log.borrow_mut().push("enter");
                Ok(())
            },
            &mut || {
                // the second Enter is the one Claude Code takes
                starts.set(starts.get() + 1);
                log.borrow().iter().filter(|e| **e == "enter").count() == 2
            },
            true,
            &FAST,
        )
        .unwrap();
        assert_eq!((r.enters, r.shown, r.pastes), (2, true, 1));
        assert_eq!(*log.borrow(), vec!["paste", "enter", "enter"]);
        // never shown, never started: one paste, at most max_enters Enters
        let (mut pastes, mut enters) = (0, 0);
        let r = submit_until_echoed(
            &mut || {
                pastes += 1;
                Ok(())
            },
            &mut || false,
            &mut || false,
            &mut || {
                enters += 1;
                Ok(())
            },
            &mut || false,
            true,
            &FAST,
        )
        .unwrap();
        // never shown: pasted once more after repaste_after (it was dropped), never a third time
        assert_eq!((pastes, enters, r.enters, r.shown, r.pastes), (2, 3, 3, false, 2));
        assert!(submit_started("✻ Fermenting… (3s · esc to interrupt)"));
        assert!(submit_started("  ⎿  Queued · ctrl+x ctrl+s to send now"));
        assert!(!submit_started("> Reply with exactly one word: mango"));
    }

    // B656 (QA C33, 2.1.332): a paste Claude Code dropped (no trace of it for repaste_after) is
    // pasted once more, and the Enter follows once that one shows.
    #[test]
    fn b656_a_dropped_paste_is_pasted_once_more_after_the_wait() {
        let log = std::cell::RefCell::new(Vec::<&str>::new());
        let r = submit_until_echoed(
            &mut || {
                log.borrow_mut().push("paste");
                Ok(())
            },
            &mut || log.borrow().iter().filter(|e| **e == "paste").count() == 2,
            &mut || false,
            &mut || {
                log.borrow_mut().push("enter");
                Ok(())
            },
            &mut || true,
            true,
            &FAST,
        )
        .unwrap();
        assert_eq!((r.enters, r.shown, r.pastes), (1, true, 2));
        assert_eq!(*log.borrow(), vec!["paste", "paste", "enter"]);
    }

    // B656: a slash command gets one Enter only (a second one would pick a row of its menu).
    #[test]
    fn b656_a_slash_command_is_never_entered_twice() {
        let mut enters = 0;
        let r = submit_until_echoed(
            &mut || Ok(()),
            &mut || true,
            &mut || false,
            &mut || {
                enters += 1;
                Ok(())
            },
            &mut || false,
            false,
            &FAST,
        )
        .unwrap();
        assert_eq!((enters, r.enters, r.shown), (1, 1, true));
    }

    // B899 (report 2026-12-20-1415, his log: 'echo NOT seen ... after 2 paste(s)'): a picture sent
    // alone to a session just attached is drawn as `[Image #N]`, never as its path.
    #[test]
    fn b899_a_picture_is_seen_by_its_mark_and_an_earlier_one_is_not() {
        let data = "C:\\mock\\alpha\\AppData\\Local\\Temp\\claude-launcher-images\\clipboard-1.png \
                    C:\\mock\\alpha\\clip two.png";
        assert!(!echo_needle(data).contains(".png")); // a real path outruns the needle
        let history =
            "❯ [Image #6] what is this?\n  ⎿  [Image #6]\n● a chart\n❯ [Image #7]\n  ⎿  [Image #7]\n";
        assert!(!paste_seen(history, data));
        assert!(paste_seen(
            &format!("{history}❯ [Image #8] [Image #9]\n────"),
            data
        ));
        assert!(paste_seen("[Image #1]", data));
        // words are still looked for as words
        assert!(!paste_seen("❯ [Image #8]", "what is new?"));
        assert!(paste_seen("❯ what is new?", "what is new?"));
    }

    // B899: the page's own Enter sent it while the echo was awaited: never pasted a second time.
    #[test]
    fn b899_a_message_already_taken_is_not_pasted_again() {
        let mut pastes = 0;
        let r = submit_until_echoed(
            &mut || {
                pastes += 1;
                Ok(())
            },
            &mut || false,
            &mut || true,
            &mut || Ok(()),
            &mut || true,
            true,
            &FAST,
        )
        .unwrap();
        assert_eq!((pastes, r.pastes, r.enters, r.shown), (1, 1, 1, false));
    }

    // E3 (B637), the re-attach's send: the attach repaints the history, and an earlier message with
    // the same start is not the echo of the one just pasted (measured: the paste had been dropped).
    #[test]
    fn b637_a_repainted_earlier_message_is_not_the_echo() {
        let repaint = "> Reply with exactly one word: pineapple\n● pineapple\n> ";
        let needle = echo_needle("Reply with exactly one word: mango");
        assert!(!echo_seen(repaint, &needle));
        assert!(echo_seen(
            &format!("{repaint}Reply with exactly one word: mango"),
            &needle
        ));
    }

    // E3 (B637): his report's error, in his Windows language, is a closed pipe; a full buffer is not.
    #[test]
    fn b637_a_closed_pipe_is_known_by_its_code() {
        assert!(pipe_closed("pty write: Trwa zamykanie potoku. (os error 232)"));
        assert!(pipe_closed("pty paste: The pipe has been ended. (os error 109)"));
        assert!(!pipe_closed(
            "pty write: Resource temporarily unavailable (os error 11)"
        ));
        assert!(!pipe_closed(
            "session paused — external terminal owns this session"
        ));
        // the composer's re-attach and retry (src/lib/lost-terminal.ts) knows the answer by these words
        assert!(LOST_TERMINAL.starts_with("the pane lost its connection to this session"));
    }
}

#[cfg(test)]
mod submit_bytes_tests {
    use super::*;
    use crate::pty::WriteDisposition as D;

    const NOW: SubmitTiming = SubmitTiming {
        enter_gap: std::time::Duration::ZERO,
        slice_gap: std::time::Duration::ZERO,
    };

    /// A writer that records each write as its own chunk, so the ORDER and the split are visible.
    #[derive(Default)]
    struct Wire(Vec<Vec<u8>>);
    impl std::io::Write for Wire {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.push(buf.to_vec());
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    // B83: the sequence write_session put on the wire, pinned (it was only ever observed live).
    #[test]
    fn a_bracketed_submit_is_the_paste_then_a_separate_enter() {
        let mut w = Wire::default();
        assert_eq!(
            submit_bytes(&mut w, D::SubmitBracketed, "hello", None, true, &NOW, "s"),
            Ok(true)
        );
        assert_eq!(
            w.0,
            vec![
                crate::pty::empty_input_line_keys(),
                build_pty_submit("hello", true),
                b"\r".to_vec()
            ],
            "B938: the line is emptied before the paste"
        );
    }

    #[test]
    fn a_protocol_reply_is_written_verbatim_with_no_enter() {
        let mut w = Wire::default();
        assert_eq!(
            submit_bytes(&mut w, D::RawPassthrough, "\x1b[?1;2c", None, true, &NOW, "s"),
            Ok(true)
        );
        assert_eq!(w.0, vec![b"\x1b[?1;2c".to_vec()]);
    }

    #[test]
    fn a_reply_to_a_question_already_answered_is_dropped() {
        let ledger = Arc::new(parking_lot::Mutex::new(crate::pty::QueryLedger::default()));
        ledger.lock().observe_output(b"\x1b[6n");
        let mut w = Wire::default();
        assert_eq!(
            submit_bytes(
                &mut w,
                D::RawPassthrough,
                "\x1b[1;1R",
                Some(&ledger),
                true,
                &NOW,
                "s"
            ),
            Ok(true)
        );
        assert_eq!(
            submit_bytes(
                &mut w,
                D::RawPassthrough,
                "\x1b[1;1R",
                Some(&ledger),
                true,
                &NOW,
                "s"
            ),
            Ok(false)
        );
        assert_eq!(w.0.len(), 1, "the second answer never reaches the wire");
    }

    #[test]
    fn multi_line_text_without_paste_markers_is_typed_in_slices_then_enter() {
        let mut w = Wire::default();
        let text = "line one\nline two";
        assert_eq!(
            submit_bytes(&mut w, D::SubmitBracketed, text, None, false, &NOW, "s"),
            Ok(true)
        );
        let mut want = vec![crate::pty::empty_input_line_keys()];
        want.extend(crate::pty::typed_submit_slices(text));
        want.push(b"\r".to_vec());
        assert_eq!(w.0, want);
        assert!(
            !w.0.concat().windows(6).any(|x| x == b"\x1b[200~"),
            "no paste markers on a typed submit"
        );
    }

    #[test]
    fn the_legacy_path_is_the_one_build_pty_submit_legacy_describes() {
        let mut w = Wire::default();
        assert_eq!(
            submit_bytes(&mut w, D::SubmitLegacy, "hi", None, true, &NOW, "s"),
            Ok(true)
        );
        let (first, delay_cr) = build_pty_submit_legacy("hi");
        let mut want = vec![first];
        if delay_cr {
            want.push(b"\r".to_vec());
        }
        assert_eq!(w.0, want);
    }

    #[test]
    fn a_trust_dialog_on_the_last_screen_is_refused_and_ordinary_output_is_not() {
        assert_eq!(
            trust_dialog_refusal_in(b"plain output, a prompt\n> ", false),
            None
        );
        let tail = b"lots of earlier output\n".repeat(10);
        assert_eq!(
            trust_dialog_refusal_in(&tail, false),
            crate::pty::trust_dialog_refusal(&String::from_utf8_lossy(&tail))
        );
    }

    /// B847 review: the first-run words in a reply after the prompt was drawn refuse nothing; the
    /// real setup before the first prompt does.
    #[test]
    fn b847_first_run_words_refuse_only_before_the_first_prompt() {
        let reply = "\u{276f} hi\r\n  ? for shortcuts\r\n\u{25cf} Great, let's get started.\r\n  Security notes: none\r\n";
        assert_eq!(trust_dialog_refusal_in(reply.as_bytes(), true), None);
        let theme = include_bytes!("../../../src/lib/tui-fixtures/first-run-theme-2.1.332.bytes");
        assert!(trust_dialog_refusal_in(theme, false).is_some());
        assert!(trust_dialog_refusal_in(theme, true).is_none());
    }
}

#[cfg(test)]
mod held_send_tests {
    use super::*;

    // B877: a stop reaches every send of the session still waiting, and none after its first byte
    #[test]
    fn b877_a_stop_reaches_only_what_is_not_written_yet() {
        let id = format!("s-{}", uuid::Uuid::new_v4());
        assert!(!stop_held_sends(id.clone()), "nothing waits");
        let (a, b) = (HeldSend::enter(&id), HeldSend::enter(&id));
        let other = HeldSend::enter("another session");
        assert!(!a.stopped());
        assert!(stop_held_sends(id.clone()));
        assert!(a.stopped() && b.stopped() && !other.stopped());
        let later = HeldSend::enter(&id); // sent after the stop: it goes
        assert_eq!(a.commit(), Err(STOPPED_BEFORE_SENT.to_string()));
        assert_eq!(b.commit(), Err(STOPPED_BEFORE_SENT.to_string()));
        assert_eq!(later.commit(), Ok(()));
        assert!(!stop_held_sends(id.clone()), "a written one is no longer held");
        drop(HeldSend::enter(&id)); // refused on the way (a lost terminal)
        assert!(!stop_held_sends(id), "a refused one neither");
        assert_eq!(other.commit(), Ok(()));
    }
}

#[cfg(test)]
mod send_turn_tests {
    /// B783: three sends made while Claude Code starts go out in the order they were made, one at a
    /// time - before, each waited on its own and all woke in the same tick, in any order.
    #[test]
    fn b783_sends_of_one_session_go_out_in_order() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()
            .unwrap();
        let out = std::sync::Arc::new(parking_lot::Mutex::new(Vec::new()));
        rt.block_on(async {
            let first = super::send_turn("b783-session").await; // the session is "starting"
            let mut tasks = Vec::new();
            for i in 0..3 {
                let out = out.clone();
                tasks.push(tokio::spawn(async move {
                    let _turn = super::send_turn("b783-session").await;
                    out.lock().push(format!("start {i}"));
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                    out.lock().push(format!("end {i}"));
                }));
                tokio::time::sleep(std::time::Duration::from_millis(15)).await; // typed a moment apart
            }
            drop(first); // the prompt is up
            for t in tasks {
                t.await.unwrap();
            }
            // another session is never held behind this one
            let _other = super::send_turn("b783-other").await;
        });
        assert_eq!(
            *out.lock(),
            ["start 0", "end 0", "start 1", "end 1", "start 2", "end 2"]
        );
    }
}
