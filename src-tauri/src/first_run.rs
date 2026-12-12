//! B847 (before 0.2): Claude Code's first-run setup (theme, sign-in, security
//! notes), read off a pane's raw output. A Claude Code that never finished it looked like a ready
//! pane, and the first message went into the theme picker.

/// B847: text only Claude Code's FIRST-RUN setup draws (a Claude Code that never finished it: a new
/// machine, a new config folder). MEASURED on 2.1.332 (a fresh `CLAUDE_CONFIG_DIR` in a 120x30
/// ConPTY, `tui-fixtures/first-run-*-2.1.332.bytes`): the theme picker ("Let's get started." /
/// "Choose the text style ...") and, after Enter, the login method. The security notes and the
/// terminal-setup question are read from 2.1.332's own strings (they come after a sign-in, which a
/// probe must not do with the owner's account). None of them is a prompt: a send's text went into
/// the picker and its Enter chose a theme, so the message was gone.
const FIRST_RUN_MARKERS: [&str; 5] = [
    "choosethetextstylethatlooksbestwithyourterminal",
    "selectloginmethod:",
    "securitynotes:",
    "useclaudecode'sterminalsetup?",
    "let'sgetstarted.",
];

/// B847: is one of Claude Code's first-run setup screens current in this ANSI-stripped tail? The
/// same order rule as the boot dialog: only while Claude Code has not drawn its prompt footer since.
pub(crate) fn first_run_screen_is_current(screen: &str) -> bool {
    let s = crate::pty_transcript::squash_ws(&screen.to_lowercase());
    let Some(at) = FIRST_RUN_MARKERS.iter().filter_map(|n| s.rfind(n)).max() else {
        return false;
    };
    match crate::pty::COMPOSER_FOOTER_MARKERS
        .iter()
        .filter_map(|n| s.rfind(n))
        .max()
    {
        Some(footer_at) => footer_at < at,
        None => true,
    }
}

/// B847: the refusal for a send made while Claude Code is still on its first-run setup. It starts
/// as the boot dialog's does, so the composer keeps the message in its tray ("sends by itself once
/// the session has started", B250 M2) instead of losing it.
pub(crate) fn first_run_refusal(screen: &str) -> Option<String> {
    first_run_screen_is_current(screen).then(|| {
        "session not started: Claude Code is waiting for an answer to its own start-up screens \
         (its first-run setup: theme, sign-in, security notes) - the text was NOT sent and waits in \
         the tray. Answer them in the session's terminal (Show terminal), then it goes by itself"
            .to_string()
    })
}

/// B847: Claude Code 2.1.332's first-run setup, captured from a fresh config folder, is current until
/// its prompt is drawn; a send meets the start-up refusal the composer keeps in its tray.
#[cfg(test)]
mod b847_first_run_tests {
    use super::{first_run_refusal, first_run_screen_is_current};
    use crate::pty::cc_prompt_drawn;
    use crate::pty_transcript::screen_text;

    const THEME: &[u8] = include_bytes!("../../src/lib/tui-fixtures/first-run-theme-2.1.332.bytes");
    const LOGIN: &[u8] = include_bytes!("../../src/lib/tui-fixtures/first-run-login-2.1.332.bytes");

    #[test]
    fn the_theme_picker_and_the_login_method_are_first_run_screens() {
        for raw in [THEME, LOGIN] {
            let s = screen_text(raw, usize::MAX);
            assert!(first_run_screen_is_current(&s), "{s}");
            assert!(!cc_prompt_drawn(&s));
            let r = first_run_refusal(&s).expect("refused");
            assert!(r.starts_with(
                "session not started: Claude Code is waiting for an answer to its own start-up"
            ));
        }
    }

    #[test]
    fn the_prompt_drawn_after_it_ends_it_and_a_prompt_alone_is_none() {
        let s = screen_text(THEME, usize::MAX);
        let after = format!("{s}\n\u{276f} \n  ? for shortcuts\n");
        assert!(!first_run_screen_is_current(&after));
        assert!(first_run_refusal(&after).is_none());
        assert!(!first_run_screen_is_current(
            "\u{276f} Try \"fix lint errors\"\n  ? for shortcuts\n"
        ));
    }
}
