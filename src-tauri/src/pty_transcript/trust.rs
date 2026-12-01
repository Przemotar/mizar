//! B654 (2): reading Claude Code's screen for the folder-trust prompt: ANSI stripped, the
//! prompt recognised in the screen's tail, and the keys that answer it.

use super::squash_ws;

/// Strip ANSI / VT escapes (CSI `ESC[...`, OSC `ESC]...BEL`/`ST`, 2-char `ESC<x>`) so rendered TUI
/// text can be substring-matched.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek() {
                Some('[') => {
                    chars.next(); // '['
                    while let Some(&pc) = chars.peek() {
                        chars.next();
                        if ('\x40'..='\x7e').contains(&pc) {
                            break; // CSI final byte
                        }
                    }
                }
                Some(']') => {
                    chars.next(); // ']'
                    while let Some(&pc) = chars.peek() {
                        if pc == '\x07' {
                            chars.next();
                            break; // BEL terminator
                        }
                        if pc == '\x1b' {
                            chars.next();
                            if chars.peek() == Some(&'\\') {
                                chars.next();
                            }
                            break; // ST terminator (ESC \)
                        }
                        chars.next();
                    }
                }
                // s842: charset designation (`ESC ( B`, `ESC ) 0`, …) is THREE bytes; as two it
                // left `B` / `0` in the rows the dialog parsers read (MEASURED on a tmux client).
                Some(&('(' | ')' | '*' | '+' | '-' | '.' | '/')) => {
                    chars.next(); // the intermediate byte
                    chars.next(); // the charset id
                }
                Some(_) => {
                    chars.next(); // 2-char ESC sequence
                }
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// How much of the stripped 8 KB accumulator counts as the CURRENT screen for
/// [`looks_like_trust_prompt`]; a dialog not on screen is not what an Enter would answer.
const TRUST_SCREEN_TAIL: usize = 2048;

/// B4: is claude's workspace-trust dialog on screen RIGHT NOW? The responder answers it with a bare
/// `\r`, the most dangerous byte this program writes. A substring test on 8 KB of output fired on
/// replayed conversation text (s813: a blind CR ran `/compact` on the resume dialog). So:
///  * **recency**: only the last [`TRUST_SCREEN_TAIL`] chars;
///  * **structure**: the question AND a menu-shaped affirmative option, on different lines;
///  * **shape**: the option is a TUI menu row (selector glyph or `N.`/`N)` index).
///
/// The question matches CC's current wording too ("Do you trust the files in this folder?").
pub fn looks_like_trust_prompt(acc: &str) -> bool {
    let screen = tail_chars(acc, TRUST_SCREEN_TAIL).to_lowercase();
    // s836 point A (MEASURED): claude places words with `ESC[<col>G`, not spaces, so the stripped
    // screen reads `accessingworkspace:`; every literal is matched whitespace-free.
    let squashed = squash_ws(&screen);
    let has_question = squashed.contains("trustthefilesinthisfolder")
        || squashed.contains("trustthisfolder")
        || squashed.contains("doyoutrustthefiles")
        // s829: CC 2.1.269's wording, captured live.
        || squashed.contains("accessingworkspace")
        || squashed.contains("isthisaprojectyoucreatedoroneyoutrust");
    if !has_question {
        return false;
    }
    let has_affirmative_row = screen_rows(&screen).any(is_trust_affirmative_menu_row);
    has_affirmative_row
}

/// s836 point A: the rows of a painted TUI screen. Claude separates them with CR + cursor moves,
/// not LF (`pty::screen_rows`), so `lines()` alone sees ONE row.
pub(crate) fn screen_rows(screen: &str) -> impl Iterator<Item = &str> {
    screen.split(['\n', '\r'])
}

/// What to WRITE to answer the trust dialog (s829).
#[derive(Debug, PartialEq, Eq)]
pub enum TrustDrive {
    /// The caret is already on the affirmative row: a single CR confirms it.
    Confirm,
    /// The caret is `n` rows ABOVE the affirmative row: arrow down `n` times, then CR.
    MoveDownThenConfirm(usize),
}

impl TrustDrive {
    /// The exact bytes for this drive.
    pub fn keys(&self) -> String {
        match self {
            TrustDrive::Confirm => "\r".to_string(),
            TrustDrive::MoveDownThenConfirm(n) => format!("{}\r", "\x1b[B".repeat(*n)),
        }
    }
}

/// s829: HOW to answer the workspace-trust dialog, or `None` when it cannot be told. MEASURED live
/// on CC 2.1.269 (macOS, PTY), the dialog is:
///
/// ```text
///  Accessing workspace:
///  /path/to/dir
///  Quick safety check: Is this a project you created or one you trust? …
///  Claude Code'll be able to read, edit, and execute files here.
///  Security guide
///  ❯ No, exit
///    Yes, I trust this folder
///  Enter to confirm · Esc to cancel
/// ```
///
/// Unnumbered rows, reversed order, caret on **No, exit**: a bare CR ended the child (the next
/// write got EIO); `ESC[B` + CR continued. So the move is computed from the SCREEN (caret row to
/// affirmative row). `None` = a trust dialog whose selection is unreadable: the caller writes
/// NOTHING and says so (a visible hang, not a silent exit).
pub fn trust_prompt_drive(acc: &str) -> Option<TrustDrive> {
    if !looks_like_trust_prompt(acc) {
        return None;
    }
    let screen = tail_chars(acc, TRUST_SCREEN_TAIL);
    // The option block: every row that reads as a menu choice, in screen order. A trust dialog
    // always offers both an affirmative and a negative — requiring both keeps prose out.
    let rows: Vec<(bool, bool)> = screen_rows(screen)
        .filter_map(|line| {
            let lower = line.to_lowercase();
            let affirmative = is_trust_affirmative_menu_row(&lower);
            let negative = is_trust_negative_menu_row(&lower);
            if affirmative || negative {
                Some((affirmative, has_caret(line)))
            } else {
                None
            }
        })
        .collect();
    // s842: score the LAST repaint. A dialog on screen is repainted: MEASURED on the tmux host the
    // tail held two frames, and "exactly one caret in the tail" refused a readable dialog. The
    // frame is scored from its bottom: the last affirmative row and the nearest caret at or above
    // it; a trust dialog has two options, so a caret further up is not this frame's.
    let affirmative_at = rows.iter().rposition(|(aff, _)| *aff)?;
    // Both choices must exist somewhere on the screen, or this is not a two-option dialog.
    rows.iter().position(|(aff, _)| !*aff)?;
    // The frame = the two-option block ending at that row. Exactly one caret in it, else nothing is
    // written (two carets = a repaint caught mid-move).
    let frame_start = affirmative_at.saturating_sub(1);
    let frame = &rows[frame_start..=affirmative_at];
    if frame.iter().filter(|(_, caret)| *caret).count() != 1 {
        return None;
    }
    let caret_at = frame_start + frame.iter().position(|(_, caret)| *caret)?;
    match affirmative_at - caret_at {
        0 => Some(TrustDrive::Confirm),
        1 => Some(TrustDrive::MoveDownThenConfirm(1)),
        // Unreachable for a two-row frame, and kept explicit rather than as a fallthrough: a wider
        // dialog must be measured before it is driven.
        _ => None,
    }
}

/// s842 point 1: why `trust_prompt_drive` returned `None`, in one line for the log. Counts only,
/// never the screen text (a session's content).
pub fn trust_prompt_diagnosis(acc: &str) -> String {
    let screen = tail_chars(acc, TRUST_SCREEN_TAIL);
    let mut affirmative = 0;
    let mut negative = 0;
    let mut carets = 0;
    let mut menu_rows = 0;
    for line in screen_rows(screen) {
        let lower = line.to_lowercase();
        let aff = is_trust_affirmative_menu_row(&lower);
        let neg = is_trust_negative_menu_row(&lower);
        if aff || neg {
            menu_rows += 1;
            if aff {
                affirmative += 1;
            }
            if neg {
                negative += 1;
            }
            if has_caret(line) {
                carets += 1;
            }
        }
    }
    format!(
        "menu_rows={menu_rows} affirmative={affirmative} negative={negative} carets={carets} \
         screen_chars={}",
        screen.chars().count()
    )
}

/// A selector glyph at the start of a row — the caret. `❯` is what CC 2.1.269 draws.
fn has_caret(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with('❯') || t.starts_with('>') || t.starts_with('▶') || t.starts_with('◉')
}

/// The "don't" choice. Needed because the drive has to know where the caret is RELATIVE to the
/// affirmative row, which means both rows must be identifiable.
fn is_trust_negative_menu_row(line: &str) -> bool {
    let Some(body) = trust_menu_row_body(line) else {
        return false;
    };
    let body = squash_ws(&body);
    body.starts_with("no,exit") || body.starts_with("no,thanks") || body == "no"
}

/// A menu row the trust dialog offers as its "go ahead" choice. Requires BOTH the affirmative text
/// and a menu shape, so a line of prose can never qualify.
fn is_trust_affirmative_menu_row(line: &str) -> bool {
    let Some(body) = trust_menu_row_body(line) else {
        return false;
    };
    let body = squash_ws(&body);
    body.starts_with("yes,proceed") || body.starts_with("yes,itrust") || body == "yes"
}

/// The choice text of a menu row, or `None` when the line is not menu-shaped. Three shapes, all
/// seen on a real binary: a selector glyph (`❯ No, exit`, CC 2.1.269); an index (`❯ 1. Yes,
/// proceed`); s829: no prefix (`  Yes, I trust this folder`), accepted only when the row is
/// EXACTLY a known choice, and `trust_prompt_drive` also requires the question, both choices and
/// one caret.
fn trust_menu_row_body(line: &str) -> Option<String> {
    let t = line.trim();
    let stripped = t
        .trim_start_matches(['❯', '>', '▶', '●', '◉', '○', '◯', '*', '-', ' '])
        .trim_start();
    let indexed = {
        let mut c = stripped.chars();
        matches!(c.next(), Some(d) if d.is_ascii_digit()) && matches!(c.next(), Some('.') | Some(')'))
    };
    let has_selector = stripped.len() < t.len();
    let body = stripped
        .trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == ')')
        .trim()
        .to_string();
    if has_selector || indexed {
        return Some(body);
    }
    // Bare row: only an EXACT choice, so a sentence containing "yes, …" can never qualify.
    const BARE_CHOICES: &[&str] = &["yes,itrustthisfolder", "yes,proceed", "no,exit", "yes", "no"];
    if BARE_CHOICES.contains(&squash_ws(&body).as_str()) {
        return Some(body);
    }
    None
}

/// Last `n` chars of `s`, sliced on a char boundary (never mid-codepoint).
fn tail_chars(s: &str, n: usize) -> &str {
    if s.len() <= n {
        return s;
    }
    let mut idx = s.len() - n;
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    &s[idx..]
}

#[cfg(test)]
mod trust_prompt_tests;

#[cfg(test)]
mod trust_drive_tests;
