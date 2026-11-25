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
pub(super) async fn hold_until_cc_ready(
    app: &tauri::AppHandle,
    session_id: &str,
    cc_ready: &std::sync::atomic::AtomicBool,
) {
    use std::sync::atomic::Ordering::Relaxed;
    if cc_ready.load(Relaxed) {
        return;
    }
    let event = format!("cc-starting:{session_id}");
    let _ = app.emit(&event, serde_json::json!({ "held": true }));
    let t0 = std::time::Instant::now();
    let limit = std::time::Duration::from_millis(crate::pty::CC_READY_WAIT_MS);
    while !cc_ready.load(Relaxed) && t0.elapsed() < limit {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let _ = app.emit(&event, serde_json::json!({ "held": false }));
    if cc_ready.load(Relaxed) {
        log::info!(
            "write_session held (session={session_id}) {} ms until Claude Code drew its prompt",
            t0.elapsed().as_millis()
        );
    } else {
        log::warn!(
            "write_session (session={session_id}): no Claude Code prompt within {} ms - sending anyway",
            crate::pty::CC_READY_WAIT_MS
        );
    }
}

/// The one screen a blind CR must never land on (see `pty::trust_dialog_refusal`): a start-up
/// confirm dialog, whose defaulted answer is "No, exit". Read off the last 8 KB of the backlog.
pub(super) fn trust_dialog_refusal_in(backlog: &[u8]) -> Option<String> {
    let from = backlog.len().saturating_sub(8192);
    let screen = pty_transcript::strip_ansi(&String::from_utf8_lossy(&backlog[from..]));
    crate::pty::trust_dialog_refusal(&screen)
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

/// B541: the pauses of a submit that waits for its echo.
pub(super) struct EchoTiming {
    /// How long one paste may take to show on the input line before it is pasted again.
    pub attempt: std::time::Duration,
    /// After this the Enter goes anyway (the old behaviour), logged.
    pub deadline: std::time::Duration,
    pub poll: std::time::Duration,
}

pub(super) const ECHO_TIMING: EchoTiming = EchoTiming {
    attempt: std::time::Duration::from_millis(1200),
    deadline: std::time::Duration::from_secs(15),
    poll: std::time::Duration::from_millis(25),
};

/// B541: what shows on Claude Code's input line once it took `data`: the first 40 characters of its
/// first non-empty line, whitespace dropped (a repaint may move the cursor instead of writing spaces).
/// E3 (B637), MEASURED 2026-11-25: 12 were too few - an attach repaints the history, and an earlier
/// message with the same start ("Reply with exactly one word: pineapple" before "...: mango") read
/// as the echo of a paste the attach had dropped.
pub(crate) fn echo_needle(data: &str) -> String {
    let line = data.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    line.chars().filter(|c| !c.is_whitespace()).take(40).collect()
}

/// B541: does the screen drawn since the paste show it? The needle, or Claude Code's
/// `[Pasted text #N ...]` that stands for a long paste.
pub(crate) fn echo_seen(drawn_since: &str, needle: &str) -> bool {
    let drawn: String = drawn_since.chars().filter(|c| !c.is_whitespace()).collect();
    (!needle.is_empty() && drawn.contains(needle)) || drawn.contains("[Pastedtext")
}

/// B541 (report 2026-11-19-1029, MEASURED on 2.1.328): `claude attach` to a session just started
/// with `--bg` draws its prompt ~1.4 s in, but what reaches it while the background session still
/// runs its SessionStart hooks is dropped - not queued, never shown (sent 2.6 / 3.0 / 3.4 s after
/// the attach: lost; 4 / 5 / 6 s: landed; with hooks off, 2.2 s landed). So until a session's
/// input is confirmed once, the text is pasted, and pasted again while it does not show on the
/// input line; the Enter follows only once it shows (or at the deadline, as before). Returns the
/// number of pastes and whether it showed.
pub(super) fn submit_until_echoed(
    write_text: &mut dyn FnMut() -> Result<(), String>,
    echoed: &mut dyn FnMut() -> bool,
    enter: &mut dyn FnMut() -> Result<(), String>,
    timing: &EchoTiming,
) -> Result<(u32, bool), String> {
    let t0 = std::time::Instant::now();
    let mut pastes = 0u32;
    loop {
        write_text()?;
        pastes += 1;
        let ta = std::time::Instant::now();
        while ta.elapsed() < timing.attempt {
            if echoed() {
                enter()?;
                return Ok((pastes, true));
            }
            std::thread::sleep(timing.poll);
        }
        if t0.elapsed() >= timing.deadline {
            enter()?;
            return Ok((pastes, false));
        }
    }
}

/// B541: `submit_until_echoed` on a live PTY: the bracketed paste, the screen drawn since the first
/// paste (the backlog), and the Enter after the usual gap. The writer lock is taken per write, not
/// across the wait, so the terminal-query responder can still answer in between.
pub(super) fn submit_echo_confirmed(
    writer: &crate::pty::PtyWriter,
    backlog: &Arc<parking_lot::Mutex<Vec<u8>>>,
    data: &str,
) -> Result<(u32, bool), String> {
    let needle = echo_needle(data);
    let from = backlog.lock().len();
    let paste = crate::pty::build_pty_submit(data, true);
    let mut write_text = || -> Result<(), String> {
        let mut w = crate::pty::lock_pty_writer(writer);
        w.write_all(&paste).map_err(|e| format!("pty paste: {e}"))?;
        w.flush().map_err(|e| format!("pty flush: {e}"))
    };
    let mut echoed = || {
        let b = backlog.lock();
        // a fresh session's ring is far below its 2 MB cap, so `from` still marks the paste
        let start = from.min(b.len());
        echo_seen(
            &pty_transcript::strip_ansi(&String::from_utf8_lossy(&b[start..])),
            &needle,
        )
    };
    let mut enter = || -> Result<(), String> {
        std::thread::sleep(SUBMIT_TIMING.enter_gap);
        let mut w = crate::pty::lock_pty_writer(writer);
        w.write_all(b"\r").map_err(|e| format!("pty enter: {e}"))?;
        w.flush().map_err(|e| format!("pty flush: {e}"))
    };
    submit_until_echoed(&mut write_text, &mut echoed, &mut enter, &ECHO_TIMING)
}

#[cfg(test)]
mod echo_tests {
    use super::*;

    const FAST: EchoTiming = EchoTiming {
        attempt: std::time::Duration::from_millis(20),
        deadline: std::time::Duration::from_millis(200),
        poll: std::time::Duration::from_millis(1),
    };

    // B541: a paste dropped while the hooks run is pasted again; the Enter goes once, after it shows.
    #[test]
    fn b541_a_dropped_paste_is_pasted_again_and_entered_once_it_shows() {
        let needle = echo_needle("  \nGrüße, what is new?");
        assert_eq!(needle, "Grüße,whatisnew?");
        let screen = std::cell::RefCell::new(String::from("Claude Code v2.1.328 ... Try \"how do I\""));
        let log = std::cell::RefCell::new(Vec::<&str>::new());
        let mut write_text = || {
            log.borrow_mut().push("paste");
            // the third paste is the first one Claude Code takes (drawn with a cursor move inside)
            if log.borrow().iter().filter(|e| **e == "paste").count() == 3 {
                screen.borrow_mut().push_str("> Grüße,\x1b[1Cwhat is new?");
            }
            Ok(())
        };
        let mut echoed = || echo_seen(&crate::pty_transcript::strip_ansi(&screen.borrow()), &needle);
        let mut enter = || {
            log.borrow_mut().push("enter");
            Ok(())
        };
        let r = submit_until_echoed(&mut write_text, &mut echoed, &mut enter, &FAST).unwrap();
        assert_eq!(r, (3, true));
        assert_eq!(*log.borrow(), vec!["paste", "paste", "paste", "enter"]);
        // never shown: the Enter still goes at the deadline (the old behaviour)
        let mut n = 0;
        let r = submit_until_echoed(
            &mut || {
                n += 1;
                Ok(())
            },
            &mut || false,
            &mut || Ok(()),
            &FAST,
        )
        .unwrap();
        assert!(!r.1 && r.0 >= 2);
        assert!(echo_seen("[Pasted text #1 +40 lines]", "x"));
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
        assert_eq!(w.0, vec![build_pty_submit("hello", true), b"\r".to_vec()]);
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
        let mut want = crate::pty::typed_submit_slices(text);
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
        assert_eq!(trust_dialog_refusal_in(b"plain output, a prompt\n> "), None);
        let tail = b"lots of earlier output\n".repeat(10);
        assert_eq!(
            trust_dialog_refusal_in(&tail),
            crate::pty::trust_dialog_refusal(&String::from_utf8_lossy(&tail))
        );
    }
}
