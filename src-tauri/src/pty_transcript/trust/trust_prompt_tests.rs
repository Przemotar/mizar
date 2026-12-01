//! B4: the guard on the single most dangerous byte the launcher writes.
use super::looks_like_trust_prompt;

/// The real dialog, current CC wording.
const REAL_DIALOG: &str = "\
Do you trust the files in this folder?

C:\\Repo\\projects\\alpha

Claude Code may read files in this folder. Reading untrusted files with
Claude Code may lead to prompt injection.

❯ 1. Yes, proceed
  2. No, exit
";

#[test]
fn the_real_dialog_is_recognised() {
    assert!(looks_like_trust_prompt(REAL_DIALOG));
}

#[test]
fn the_older_wording_is_still_recognised() {
    let older = "Do you trust this folder?\n\n❯ 1. Yes, I trust it\n  2. No\n";
    assert!(looks_like_trust_prompt(older));
}

#[test]
fn a_plain_index_menu_without_a_selector_glyph_counts() {
    let s = "Do you trust the files in this folder?\n1. Yes, proceed\n2. No, exit\n";
    assert!(looks_like_trust_prompt(s));
}

// --- the false positives that made this a blind-CR hazard ---

#[test]
fn replayed_prose_about_the_dialog_does_not_arm_it() {
    // The exact class: a resumed session repaints conversation text that DISCUSSES the dialog.
    let replayed = "\
> The spawn responder auto-answers the \"do you trust the files in this folder\" prompt by
  writing a bare CR. That is why I asked whether we should trust this folder automatically —
  yes, it is convenient, but it submits whatever is focused.
";
    assert!(!looks_like_trust_prompt(replayed), "prose must never arm the CR");
}

#[test]
fn the_question_alone_without_a_menu_row_is_not_enough() {
    assert!(!looks_like_trust_prompt(
        "Do you trust the files in this folder?\n"
    ));
}

#[test]
fn a_menu_row_alone_without_the_question_is_not_enough() {
    assert!(!looks_like_trust_prompt("❯ 1. Yes, proceed\n  2. No, exit\n"));
}

#[test]
fn a_sentence_containing_yes_is_not_a_menu_row() {
    let s = "Do you trust the files in this folder? yes, proceed carefully when you do.\n";
    assert!(!looks_like_trust_prompt(s), "a selector/index shape is required");
}

#[test]
fn a_dialog_scrolled_out_of_the_current_screen_no_longer_counts() {
    // The 8KB accumulator holds several screens on a resume; only the newest one is live.
    let stale = format!("{REAL_DIALOG}{}", "filler line that pushes it away\n".repeat(200));
    assert!(
        !looks_like_trust_prompt(&stale),
        "an answered/scrolled-away dialog must not re-arm the CR"
    );
}

#[test]
fn multibyte_output_does_not_panic_on_the_tail_slice() {
    let s = format!("{}{REAL_DIALOG}", "éèêë — ✻ ⧉ ❯ ".repeat(400));
    assert!(looks_like_trust_prompt(&s));
    assert!(!looks_like_trust_prompt(&"éèêë ✻ ".repeat(2000)));
}

#[test]
fn empty_and_tiny_input_is_safe() {
    assert!(!looks_like_trust_prompt(""));
    assert!(!looks_like_trust_prompt("\n\n"));
}
