//! Claude Code's workspace-trust dialog at start-up: answered on a clock, and the warning for a pane parked on it.
//! B83: split out of `sessions.rs`; every item is re-exported from `crate::sessions`.

use super::*;

/// s842 point 1 — how long after the PTY opens the responder will answer Claude Code's
/// workspace-trust dialog, per host.
///
/// ## The measured defect
///
/// Under `pty_host: tmux` a first session in a NEW project never started: the dialog stayed up, and
/// every send came back `session not started: Claude Code is waiting for an answer to its own
/// start-up question`. The launcher's log carried NEITHER the confirm line NOR the
/// "selection is not readable" warning — so the responder never even considered the screen.
///
/// The predicates were not the cause, and that was checked rather than assumed: the raw bytes a
/// `tmux attach-session` client receives on a 200x50 PTY (the grid `openpty` uses below) were
/// captured live from a real `claude` sitting on the dialog, and run through the shipping
/// `strip_ansi` → `looks_like_trust_prompt` → `trust_prompt_drive` chain. It returns
/// `looks=true drive=Some(MoveDownThenConfirm(1))` — correct, on the real transport. What the same
/// capture also showed is the TIMING: the first pane bytes arrive at 0.06 s and the dialog is not
/// painted until **5.0 s**, because on this host the spawn has to cold-start a tmux SERVER, then a
/// pane, then a `claude` inside it, before the attach client can be shown anything. On the direct
/// host `claude` is the PTY child and paints inside the same window.
///
/// 8 s was sized for the direct host and is not a safety property — the safety is
/// `looks_like_trust_prompt`, which demands the question AND both menu rows AND exactly one caret on
/// the CURRENT screen (s813's scar). The clock is only there so a long-running session can never
/// re-arm the write. So it is widened for the host whose boot is measurably longer, and left exactly
/// as it was for the host it was measured on.
pub(crate) fn trust_confirm_window(host: PtyHost) -> Duration {
    match host {
        PtyHost::Direct => Duration::from_secs(8),
        // The launcher's own "no transcript 30 s after spawn" warning already treats 30 s as the
        // horizon for a session parked on a boot dialog; 45 s clears it with room for a cold server.
        PtyHost::Tmux => Duration::from_secs(45),
        // T1819: starts at the tmux value until measured (design § (6)); no server cold start, so
        // HYPOTHESIS: its boot is closer to the direct host's.
        PtyHost::Host => Duration::from_secs(45),
    }
}

/// How long the responder keeps LOOKING for the dialog at all. Past the confirm window it writes
/// nothing and only says so (once) — a silent miss is what made the defect above cost a whole run.
pub(crate) const TRUST_OBSERVE_WINDOW: Duration = Duration::from_secs(150);

/// How often the watchdog re-reads the screen. Short enough that the confirm still looks instant,
/// long enough that a silent PTY costs nothing.
pub(super) const TRUST_POLL: Duration = Duration::from_millis(300);

/// s842 point 1 — the workspace-trust dialog is answered on a CLOCK, not on the next byte.
///
/// The reader thread publishes its ANSI-stripped screen into `screen`; this thread re-reads it
/// every [`TRUST_POLL`] until the dialog is answered or the host's window ([`trust_confirm_window`])
/// expires. That is the whole fix for the measured defect: under `pty_host: tmux` the dialog
/// arrives as one burst and the pane then goes silent, so a check that only runs when bytes arrive
/// takes its verdict on a half-painted frame and is never asked again. A clock asks again.
///
/// Everything the old in-reader check refused to do, it still refuses: `looks_like_trust_prompt`
/// must recognise the dialog on the CURRENT screen, `trust_prompt_drive` must be able to READ the
/// caret, and when it cannot the thread writes nothing and says why (s813's scar — a blind `\r`
/// answered "No, exit" and killed the session).
pub(super) fn spawn_trust_watchdog(
    screen: Arc<parking_lot::Mutex<String>>,
    writer: Arc<parking_lot::Mutex<Box<dyn std::io::Write + Send>>>,
    window: Duration,
    session_uuid: String,
) {
    std::thread::spawn(move || {
        let started = Instant::now();
        let mut unreadable_logged = false;
        while started.elapsed() < window {
            std::thread::sleep(TRUST_POLL);
            let acc = screen.lock().clone();
            if acc.is_empty() || !pty_transcript::looks_like_trust_prompt(&acc) {
                continue;
            }
            match pty_transcript::trust_prompt_drive(&acc) {
                Some(drive) => {
                    // The same 300 ms settle the in-reader check used: the dialog has just been
                    // painted and CC discards input it receives mid-render.
                    std::thread::sleep(Duration::from_millis(300));
                    let keys = drive.keys();
                    {
                        let mut w = crate::pty::lock_pty_writer(&writer);
                        let _ = w.write_all(keys.as_bytes());
                        let _ = w.flush();
                    }
                    log::info!(
                        "spawn_session_pty: confirmed workspace-trust dialog ({drive:?}) for \
                         {session_uuid} after {:.1}s",
                        started.elapsed().as_secs_f32()
                    );
                    return;
                }
                None if !unreadable_logged => {
                    unreadable_logged = true;
                    log::warn!(
                        "spawn_session_pty: workspace-trust dialog is on screen but its selection \
                         is not readable — writing NOTHING, still watching. [{}]",
                        pty_transcript::trust_prompt_diagnosis(&acc)
                    );
                }
                None => {}
            }
        }
        // Only a dialog that was SEEN and never answered is worth a line; a session that never had
        // one must not learn to produce a warning at every start-up.
        let acc = screen.lock().clone();
        if pty_transcript::looks_like_trust_prompt(&acc) {
            log::warn!(
                "spawn_session_pty: workspace-trust dialog for {session_uuid} was still on screen \
                 when the {}s auto-confirm window closed — the session is waiting on it; answer it \
                 in the raw terminal. [{}]",
                window.as_secs(),
                pty_transcript::trust_prompt_diagnosis(&acc)
            );
        }
    });
}

/// T1822 B2 row 4 (s849): is the "parked on a first-run dialog" warning due? Only when, 30 s
/// after a fresh spawn, no transcript exists AND the last 8 KB of the PTY screen really is the
/// folder-trust dialog (`looks_like_trust_prompt`, the same reader the auto-answer uses).
/// B360 (MEASURED 2026-10-26 on the Mac twin, 2.1.310): the dialog, answered at 0.9 s, was still in
/// the last 8 KB of a quiet session's raw output, so a pane idle at its prompt for 30 s got the
/// warning; once Claude Code has drawn its prompt (`prompt_drawn`, the reader's CcReadyScan) the
/// dialog is behind it, whatever the backlog still holds.
///
/// B847: a Claude Code that never finished its first-run setup (theme, sign-in,
/// security notes) sat on it with no word in the pane, and the first message went into the theme
/// picker. Those screens are due too, and sooner ([`FIRST_RUN_NOTICE_SECS`]): nothing answers them
/// by itself (the trust dialog has its auto-answer and gets its 30 s).
pub(crate) fn not_ready_warning_due(
    elapsed_secs: u64,
    resuming: bool,
    transcript_exists: bool,
    prompt_drawn: bool,
    screen_tail: &[u8],
) -> bool {
    if resuming || transcript_exists || prompt_drawn || elapsed_secs < FIRST_RUN_NOTICE_SECS {
        return false;
    }
    let text = pty_transcript::screen_text(screen_tail, pty_transcript::SCREEN_TAIL);
    crate::first_run::first_run_screen_is_current(&text)
        || (elapsed_secs >= 30 && pty_transcript::looks_like_trust_prompt(&text))
}

/// B847: how soon after spawn a first-run setup screen on the pane's terminal is said in the pane.
pub(crate) const FIRST_RUN_NOTICE_SECS: u64 = 3;

/// T1822 B2 row 4 (s849): the "parked on a first-run dialog" warning fired 14 times in one audit
/// run for panes that sat at an empty composer - Claude Code writes the transcript only on the
/// first message, so "no transcript after 30 s" alone is normal. It is due only when the screen
/// really shows the dialog.
#[cfg(test)]
mod not_ready_warning_tests {
    use super::not_ready_warning_due;

    const TRUST: &str = "\x1b[1mDo you trust the files in this folder?\x1b[0m\r\n\r\n\
        C:\\Repo\\alpha\r\n\r\n\x1b[36m\u{276f} 1. Yes, proceed\x1b[0m\r\n  2. No, exit\r\n";
    const COMPOSER: &str =
        "Claude Code v2.1.280\r\n\r\n\u{276f} Try \"fix lint errors\"\r\n  ? for shortcuts\r\n";

    #[test]
    fn an_idle_composer_with_no_transcript_is_not_a_parked_dialog() {
        assert!(!not_ready_warning_due(
            45,
            false,
            false,
            false,
            COMPOSER.as_bytes()
        ));
    }

    #[test]
    fn the_trust_dialog_on_screen_after_30_s_is() {
        assert!(not_ready_warning_due(45, false, false, false, TRUST.as_bytes()));
    }

    #[test]
    fn never_before_30_s_never_on_resume_never_once_the_transcript_exists() {
        assert!(!not_ready_warning_due(10, false, false, false, TRUST.as_bytes()));
        assert!(!not_ready_warning_due(45, true, false, false, TRUST.as_bytes()));
        assert!(!not_ready_warning_due(45, false, true, false, TRUST.as_bytes()));
        // B360: an answered dialog still in the backlog of a session at its prompt
        assert!(!not_ready_warning_due(45, false, false, true, TRUST.as_bytes()));
    }

    /// B847: Claude Code 2.1.332's first-run theme picker and login method, captured from a fresh
    /// config folder (120x30 ConPTY), are due at once (3 s), not after 30 s; never once the prompt
    /// was drawn.
    #[test]
    fn b847_the_first_run_screens_are_due_after_3_s() {
        for raw in [
            &include_bytes!("../../../src/lib/tui-fixtures/first-run-theme-2.1.332.bytes")[..],
            &include_bytes!("../../../src/lib/tui-fixtures/first-run-login-2.1.332.bytes")[..],
        ] {
            assert!(!not_ready_warning_due(2, false, false, false, raw));
            assert!(not_ready_warning_due(3, false, false, false, raw));
            assert!(not_ready_warning_due(45, false, false, false, raw));
            assert!(!not_ready_warning_due(45, false, false, true, raw));
            assert!(!not_ready_warning_due(45, true, false, false, raw));
        }
        // the trust dialog keeps its 30 s
        assert!(!not_ready_warning_due(10, false, false, false, TRUST.as_bytes()));
    }
}

/// E1 (run task 55): the raw bytes Claude Code 2.1.332 wrote for its trust question in a short
/// terminal (120x18, a ConPTY, a fresh git repository) go through the chain this file drives:
/// recognised from the stripped stream and driven one row down to "Yes, I trust this folder" (the
/// caret sits on "No, exit").
#[cfg(test)]
mod e1_trust_capture_tests {
    use crate::pty_transcript::{looks_like_trust_prompt, screen_text, trust_prompt_drive, TrustDrive};

    #[test]
    fn e1_the_2_1_332_trust_screen_in_a_short_terminal_is_driven_to_yes() {
        let raw = include_bytes!("../../../src/lib/tui-fixtures/trust-dialog-short-2.1.332.bytes");
        let acc = screen_text(raw, usize::MAX);
        assert!(looks_like_trust_prompt(&acc));
        assert_eq!(trust_prompt_drive(&acc), Some(TrustDrive::MoveDownThenConfirm(1)));
    }
}
