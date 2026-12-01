// Test names carry emphasis caps on purpose (house style, cf. `occupancy.rs`): the name IS the
// finding, and "needs a MOVE before the CR or it answers EXIT" is the whole point of the file.
#![allow(non_snake_case)]
//! s829: the dialog as CC 2.1.269 draws it (a LIVE capture: `claude --model haiku` under a
//! 200x50 PTY in a directory unknown to `~/.claude.json`, resolved to screen lines like the
//! hidden xterm.js does). MEASURED: a bare `\r` ENDS the child (EIO on the next write);
//! `ESC[B` then `\r` continues to the prompt.
use super::{looks_like_trust_prompt, trust_prompt_drive, TrustDrive};

const CC_2_1_269: &str = "\
────────────────────────────────────────────────────────────
 Accessing workspace:

 /private/tmp/trustdir3

 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this
 folder first.

 Claude Code'll be able to read, edit, and execute files here.

 Security guide

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
";

/// The older dialog, whose caret sat on the AFFIRMATIVE row — which is why a blind CR was
/// once correct, and why nothing noticed when the order flipped.
const CC_OLD: &str = "\
Do you trust the files in this folder?

C:\\Repo\\projects\\alpha

Claude Code may read files in this folder.

❯ 1. Yes, proceed
  2. No, exit
";

#[test]
fn the_2_1_269_dialog_is_recognised_at_all() {
    // Before s829 this was FALSE: the spawn hung on the dialog (s703).
    assert!(looks_like_trust_prompt(CC_2_1_269));
}

/// Why it was not recognised before s829: every menu row needed a selector or an `N.` index;
/// 2.1.269's affirmative row has neither, and the caret is on the negative one.
#[test]
fn the_pre_s829_shape_gate_could_not_see_the_2_1_269_affirmative_row() {
    let old_gate = |line: &str| -> bool {
        let t = line.trim();
        let stripped = t
            .trim_start_matches(['❯', '>', '▶', '●', '◉', '○', '◯', '*', '-', ' '])
            .trim_start();
        let mut c = stripped.chars();
        let indexed =
            matches!(c.next(), Some(d) if d.is_ascii_digit()) && matches!(c.next(), Some('.') | Some(')'));
        let has_selector = stripped.len() < t.len();
        (has_selector || indexed) && stripped.to_lowercase().starts_with("yes, i trust")
    };
    assert!(
        !CC_2_1_269.lines().any(old_gate),
        "if this ever passes, the dialog shape changed again — re-measure before trusting it"
    );
    // The new gate sees it.
    assert!(looks_like_trust_prompt(CC_2_1_269));
}

#[test]
fn the_2_1_269_dialog_needs_a_MOVE_before_the_CR_or_it_answers_EXIT() {
    // THE BUG: the caret starts on "No, exit". A bare `\r` here kills the session.
    assert_eq!(
        trust_prompt_drive(CC_2_1_269),
        Some(TrustDrive::MoveDownThenConfirm(1))
    );
    assert_eq!(
        trust_prompt_drive(CC_2_1_269).unwrap().keys(),
        "\x1b[B\r",
        "the exact bytes verified live against claude 2.1.269"
    );
}

#[test]
fn the_older_dialog_still_confirms_with_a_plain_CR() {
    assert_eq!(trust_prompt_drive(CC_OLD), Some(TrustDrive::Confirm));
    assert_eq!(trust_prompt_drive(CC_OLD).unwrap().keys(), "\r");
}

#[test]
fn a_dialog_with_no_readable_caret_is_NOT_driven() {
    // Selection state unknown → write nothing. A visible hang beats a keystroke that might
    // answer "exit" (or whatever else is focused).
    let no_caret = "Do you trust the files in this folder?\n1. Yes, proceed\n2. No, exit\n";
    assert!(looks_like_trust_prompt(no_caret), "still a trust dialog");
    assert_eq!(trust_prompt_drive(no_caret), None, "but not drivable");
}

#[test]
fn two_carets_are_not_driven_either() {
    let ambiguous = "Accessing workspace:\n❯ No, exit\n❯ Yes, I trust this folder\n";
    assert_eq!(trust_prompt_drive(ambiguous), None);
}

/// s842, MEASURED on the tmux host: the 2048-char tail held TWO repaints of the dialog.
#[test]
fn two_repaints_of_the_same_dialog_are_driven_from_the_last_one() {
    let two_frames = "\
Accessing workspace:
 Do you trust the files in this folder?
 ❯ No, exit
   Yes, I trust this folder
Accessing workspace:
 Do you trust the files in this folder?
 ❯ No, exit
   Yes, I trust this folder
";
    assert_eq!(
        trust_prompt_drive(two_frames),
        Some(TrustDrive::MoveDownThenConfirm(1))
    );
}

/// The other half of the same change: a repaint caught MID-MOVE (the caret drawn on both rows
/// of the last block) is still ambiguous, and still answered with nothing.
#[test]
fn a_half_painted_frame_is_still_refused() {
    let torn = "\
Accessing workspace:
 Do you trust the files in this folder?
 ❯ No, exit
   Yes, I trust this folder
 ❯ No, exit
 ❯ Yes, I trust this folder
";
    assert_eq!(trust_prompt_drive(torn), None);
}

#[test]
fn prose_about_the_dialog_yields_no_drive() {
    let replayed = "\
> The responder answers the \"do you trust the files in this folder\" prompt with a bare CR —
  yes, it is convenient, but on 2.1.269 the caret starts on No, exit.
";
    assert!(!looks_like_trust_prompt(replayed));
    assert_eq!(trust_prompt_drive(replayed), None);
}

#[test]
fn a_question_without_both_choices_yields_no_drive() {
    let half = "Accessing workspace:\n\n ❯ No, exit\n\n Enter to confirm · Esc to cancel\n";
    assert_eq!(trust_prompt_drive(half), None, "no affirmative row to move to");
}
