//! B378 (owner's pick 2026-10-26): look before typing `/exit` into an idle background session.
//!
//! A session idle for a day is exactly the one parked on a permission prompt ("Do you want to
//! proceed? ❯ 1. Yes"), a question menu, or a half-typed draft. An Enter there would run the tool
//! call, pick an answer, or send "draft/exit" as a turn. So the screen is read first and `/exit`
//! is typed only onto Claude Code's idle composer with an EMPTY input row and nothing above it
//! that waits for an answer or still works.
//!
//! Two parts, both pure:
//!   · [`VtScreen`] - a minimal terminal grid fed the bytes a host replays (the Windows session
//!     host's ring is raw ConPTY output: cursor moves, erases, alternate screen), so the rule reads
//!     the screen as drawn, not an append-only byte tail. It keeps one attribute, DIM, because
//!     Claude Code draws its composer placeholder and prompt suggestions dim; dim text in the input
//!     row is not a draft.
//!   · [`exit_screen_refusal`] - the rule over the rendered rows.
//!
//! Every doubt refuses: a screen the grid cannot make sense of has no framed empty composer, so
//! the session stays alive (the feature only ever errs toward keeping a session).

/// The largest grid a screen is drawn on, whatever size the wire claims.
const MAX_COLS: usize = 1000;
const MAX_ROWS: usize = 500;

/// The composer's caret (`❯`).
const CARET: char = '\u{276f}';

/// The glyphs Claude Code's spinner cycles through. A running turn's row is one of them, a verb
/// and an ellipsis (`✻ Pondering… (12s · ↓ 1.2k tokens)`); a finished one has no ellipsis
/// (`✻ Worked for 3m 2s`).
const SPINNER_GLYPHS: [char; 7] = [
    '\u{00b7}', '\u{2722}', '\u{2733}', '\u{2736}', '\u{273b}', '\u{273d}', '*',
];

/// Whitespace-squashed, lower-cased text that only a screen waiting for an answer shows: the
/// permission prompt, question and confirm menus, the boot dialogs, the usage-limit keypress. Some
/// can also appear in a reply above the composer; refusing then is the safe side.
const WAITING_MARKERS: [&str; 10] = [
    "doyouwantto",
    "esctocancel",
    "entertoconfirm",
    "entertoselect",
    "entertocontinue",
    "tabtoamend",
    "doyoutrust",
    "esctogoback",
    "tonavigate",
    "pressenter",
];

/// The screen as rows: `rows` as drawn, `typed` the same rows with DIM cells blanked (equal to
/// `rows` when the attribute is unknown, as for a text fixture).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Screen {
    pub rows: Vec<String>,
    pub typed: Vec<String>,
}

impl Screen {
    /// A screen from plain text with no attributes (fixtures): nothing counts as dim.
    #[cfg(test)]
    pub(crate) fn from_text(text: &str) -> Self {
        let rows: Vec<String> = text.lines().map(|l| l.trim_end().to_string()).collect();
        Self {
            typed: rows.clone(),
            rows,
        }
    }

    /// The Windows session host's replay: raw terminal output at the host's own size (capped: the
    /// size comes off the wire, and a wrong one only garbles the grid into a refusal).
    pub(crate) fn from_vt_bytes(bytes: &[u8], cols: u16, rows: u16) -> Self {
        let mut vt = VtScreen::new(
            usize::from(cols).clamp(1, MAX_COLS),
            usize::from(rows).clamp(1, MAX_ROWS),
        );
        vt.feed(&String::from_utf8_lossy(bytes));
        vt.screen()
    }

    /// `tmux capture-pane -p -e`: one row per line, SGR attributes inline, no cursor moves. The
    /// last `MAX_ROWS` lines (the composer is at the bottom).
    pub(crate) fn from_tmux_capture(text: &str) -> Self {
        let all: Vec<&str> = text.lines().collect();
        let lines = &all[all.len().saturating_sub(MAX_ROWS)..];
        let mut vt = VtScreen::new(MAX_COLS, lines.len().max(1));
        for (i, line) in lines.iter().enumerate() {
            vt.feed(&format!("\x1b[{};1H\x1b[0m{line}", i + 1));
        }
        vt.screen()
    }
}

fn squash_lower(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| !c.is_whitespace()).collect()
}

/// B530: a prompt box rule - `─` edge to edge, or with one short label (a named session's name,
/// `──── greeting bash session ─`, drawn by Claude Code 2.1.327 for a session started with --name).
fn is_rule(row: &str) -> bool {
    let t = row.trim();
    if !t.starts_with('\u{2500}') || !t.ends_with('\u{2500}') {
        return false;
    }
    if t.chars().filter(|&c| c == '\u{2500}').count() < 10 {
        return false;
    }
    let labels: Vec<&str> = t.split('\u{2500}').filter(|s| !s.trim().is_empty()).collect();
    match labels.as_slice() {
        [] => true,
        [one] => one.starts_with(' ') && one.ends_with(' ') && one.trim().chars().count() <= 80,
        _ => false,
    }
}

fn is_running_spinner(row: &str) -> bool {
    let t = row.trim_start();
    let mut chars = t.chars();
    matches!(chars.next(), Some(c) if SPINNER_GLYPHS.contains(&c))
        && chars.next() == Some(' ')
        && t.contains('\u{2026}')
}

/// B378: why `/exit` must NOT be typed onto this screen, or `None` when the screen is Claude
/// Code's idle composer: an input row (`❯`) framed by its two rules, empty (dim placeholder text
/// aside) down to the lower rule, no running spinner or "esc to interrupt", and nothing on screen
/// that waits for an answer (`WAITING_MARKERS`, a menu caret).
pub(crate) fn exit_screen_refusal(screen: &Screen) -> Option<&'static str> {
    let rows = &screen.rows;
    if rows.iter().all(|r| r.trim().is_empty()) {
        return Some("nothing readable on the screen");
    }
    let all = squash_lower(&rows.join("\n"));
    if WAITING_MARKERS.iter().any(|m| all.contains(m)) {
        return Some("a prompt, menu or dialog waits for an answer");
    }
    if all.contains("esctointerrupt") || rows.iter().any(|r| is_running_spinner(r)) {
        return Some("Claude Code is still working");
    }
    let Some(at) = rows.iter().rposition(|r| r.trim_start().starts_with(CARET)) else {
        return Some("no composer on the screen");
    };
    // The frame: the nearest drawn row above the input row is a rule, and so is a row below it.
    let above = rows[..at].iter().rev().find(|r| !r.trim().is_empty());
    if !above.is_some_and(|r| is_rule(r)) {
        return Some("the caret row is not Claude Code's framed composer");
    }
    let Some(below) = rows[at + 1..].iter().position(|r| is_rule(r)).map(|i| at + 1 + i) else {
        return Some("the caret row is not Claude Code's framed composer");
    };
    let caret_col = rows[at].chars().position(|c| c == CARET).unwrap_or(0);
    let typed_row = screen.typed.get(at).map(String::as_str).unwrap_or("");
    let after: String = typed_row.chars().skip(caret_col + 1).collect();
    if !after.trim().is_empty() {
        return Some("the composer holds text");
    }
    let draft_below = (at + 1..below).any(|i| screen.typed.get(i).is_some_and(|r| !r.trim().is_empty()));
    if draft_below {
        return Some("the composer holds text");
    }
    None
}

// ---------------------------------------------------------------- the grid

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Cell {
    ch: char,
    dim: bool,
    /// The right half of a wide glyph: drawn by the cell before it.
    tail: bool,
}

const BLANK: Cell = Cell {
    ch: ' ',
    dim: false,
    tail: false,
};

enum State {
    Ground,
    Esc,
    Csi(String),
    Osc,
    OscEsc,
    /// DCS / SOS / PM / APC: skipped to ST.
    Str,
    StrEsc,
    /// `ESC (` and friends: one designator character follows.
    Charset,
}

/// A minimal VT grid: enough of ECMA-48 / xterm for what Claude Code and ConPTY draw (cursor
/// moves, erases, insert / delete, scroll region, alternate screen, autowrap, wide glyphs), and
/// SGR only for DIM. Unknown sequences are consumed and ignored.
pub(crate) struct VtScreen {
    cols: usize,
    rows: usize,
    grid: Vec<Vec<Cell>>,
    saved_main: Option<Vec<Vec<Cell>>>,
    x: usize,
    y: usize,
    saved_cursor: (usize, usize),
    top: usize,
    bottom: usize,
    dim: bool,
    pending_wrap: bool,
    state: State,
}

/// Terminal cell width: 0 for combining marks and joiners, 2 for East Asian wide and emoji, else 1.
fn char_width(c: char) -> usize {
    let u = c as u32;
    match u {
        0x0300..=0x036f | 0x200b..=0x200f | 0x20d0..=0x20ff | 0xfe00..=0xfe0f => 0,
        0x1100..=0x115f
        | 0x2e80..=0x303e
        | 0x3041..=0xa4cf
        | 0xac00..=0xd7a3
        | 0xf900..=0xfaff
        | 0xfe30..=0xfe4f
        | 0xff00..=0xff60
        | 0xffe0..=0xffe6
        | 0x1f300..=0x1f64f
        | 0x1f900..=0x1f9ff
        | 0x20000..=0x3fffd => 2,
        _ => 1,
    }
}

impl VtScreen {
    pub(crate) fn new(cols: usize, rows: usize) -> Self {
        Self {
            cols,
            rows,
            grid: vec![vec![BLANK; cols]; rows],
            saved_main: None,
            x: 0,
            y: 0,
            saved_cursor: (0, 0),
            top: 0,
            bottom: rows - 1,
            dim: false,
            pending_wrap: false,
            state: State::Ground,
        }
    }

    pub(crate) fn screen(&self) -> Screen {
        let render = |keep_dim: bool| -> Vec<String> {
            self.grid
                .iter()
                .map(|row| {
                    row.iter()
                        .filter(|c| !c.tail)
                        .map(|c| if c.dim && !keep_dim { ' ' } else { c.ch })
                        .collect::<String>()
                        .trim_end()
                        .to_string()
                })
                .collect()
        };
        Screen {
            rows: render(true),
            typed: render(false),
        }
    }

    pub(crate) fn feed(&mut self, text: &str) {
        for c in text.chars() {
            self.step(c);
        }
    }

    fn step(&mut self, c: char) {
        match std::mem::replace(&mut self.state, State::Ground) {
            State::Ground => self.ground(c),
            State::Esc => self.escape(c),
            State::Csi(mut params) => {
                if ('\x40'..='\x7e').contains(&c) {
                    self.csi(&params, c);
                } else if params.len() < 64 {
                    params.push(c);
                    self.state = State::Csi(params);
                } else {
                    self.state = State::Csi(params);
                }
            }
            State::Osc => {
                self.state = match c {
                    '\x07' => State::Ground,
                    '\x1b' => State::OscEsc,
                    _ => State::Osc,
                }
            }
            State::OscEsc => {
                self.state = if c == '\\' { State::Ground } else { State::Osc };
            }
            State::Str => {
                self.state = match c {
                    '\x07' => State::Ground,
                    '\x1b' => State::StrEsc,
                    _ => State::Str,
                }
            }
            State::StrEsc => {
                self.state = if c == '\\' { State::Ground } else { State::Str };
            }
            State::Charset => {}
        }
    }

    fn ground(&mut self, c: char) {
        match c {
            '\x1b' => self.state = State::Esc,
            '\r' => {
                self.x = 0;
                self.pending_wrap = false;
            }
            '\n' | '\x0b' | '\x0c' => {
                self.pending_wrap = false;
                self.linefeed();
            }
            '\x08' => {
                self.pending_wrap = false;
                self.x = self.x.saturating_sub(1);
            }
            '\t' => {
                self.pending_wrap = false;
                self.x = ((self.x / 8 + 1) * 8).min(self.cols - 1);
            }
            c if (c as u32) < 0x20 || c == '\x7f' => {}
            c => self.print(c),
        }
    }

    fn print(&mut self, c: char) {
        let w = char_width(c);
        if w == 0 {
            return;
        }
        if self.pending_wrap {
            self.pending_wrap = false;
            self.x = 0;
            self.linefeed();
        }
        if self.x + w > self.cols {
            self.x = 0;
            self.linefeed();
        }
        let cell = Cell {
            ch: c,
            dim: self.dim,
            tail: false,
        };
        self.grid[self.y][self.x] = cell;
        if w == 2 && self.x + 1 < self.cols {
            self.grid[self.y][self.x + 1] = Cell {
                ch: ' ',
                dim: self.dim,
                tail: true,
            };
        }
        self.x += w;
        if self.x >= self.cols {
            self.x = self.cols - 1;
            self.pending_wrap = true;
        }
    }

    fn linefeed(&mut self) {
        if self.y == self.bottom {
            self.scroll_up(1);
        } else if self.y + 1 < self.rows {
            self.y += 1;
        }
    }

    fn scroll_up(&mut self, n: usize) {
        for _ in 0..n.min(self.bottom + 1 - self.top) {
            self.grid.remove(self.top);
            self.grid.insert(self.bottom, vec![BLANK; self.cols]);
        }
    }

    fn scroll_down(&mut self, n: usize) {
        for _ in 0..n.min(self.bottom + 1 - self.top) {
            self.grid.remove(self.bottom);
            self.grid.insert(self.top, vec![BLANK; self.cols]);
        }
    }

    fn escape(&mut self, c: char) {
        match c {
            '[' => self.state = State::Csi(String::new()),
            ']' => self.state = State::Osc,
            'P' | 'X' | '^' | '_' => self.state = State::Str,
            '(' | ')' | '*' | '+' | '-' | '.' | '/' => self.state = State::Charset,
            '7' => self.saved_cursor = (self.x, self.y),
            '8' => {
                (self.x, self.y) = self.saved_cursor;
                self.pending_wrap = false;
            }
            'D' => self.linefeed(),
            'E' => {
                self.x = 0;
                self.linefeed();
            }
            'M' => {
                if self.y == self.top {
                    self.scroll_down(1);
                } else {
                    self.y = self.y.saturating_sub(1);
                }
            }
            'c' => *self = Self::new(self.cols, self.rows),
            _ => {}
        }
    }

    fn erase(&mut self, y: usize, from: usize, to: usize) {
        for x in from..to.min(self.cols) {
            self.grid[y][x] = BLANK;
        }
    }

    fn csi(&mut self, params: &str, fin: char) {
        let private = params.starts_with(['?', '>', '<', '=']);
        let nums: Vec<usize> = params
            .trim_start_matches(['?', '>', '<', '='])
            .split([';', ':'])
            // A parameter past u16 means nothing to a terminal (modes like 1049 stay intact).
            .map(|p| p.parse::<usize>().unwrap_or(0).min(usize::from(u16::MAX)))
            .collect();
        let arg = |i: usize| nums.get(i).copied().unwrap_or(0);
        let n = arg(0).max(1);
        if fin != 'm' {
            self.pending_wrap = false;
        }
        if private {
            if matches!(fin, 'h' | 'l') {
                for &mode in &nums {
                    if matches!(mode, 47 | 1047 | 1049) {
                        self.alternate(fin == 'h', mode == 1049);
                    }
                }
            }
            return;
        }
        let last_row = self.rows - 1;
        let last_col = self.cols - 1;
        match fin {
            'A' => self.y = self.y.saturating_sub(n),
            'B' | 'e' => self.y = self.y.saturating_add(n).min(last_row),
            'C' | 'a' => self.x = self.x.saturating_add(n).min(last_col),
            'D' => self.x = self.x.saturating_sub(n),
            'E' => {
                self.y = self.y.saturating_add(n).min(last_row);
                self.x = 0;
            }
            'F' => {
                self.y = self.y.saturating_sub(n);
                self.x = 0;
            }
            'G' | '`' => self.x = (n - 1).min(last_col),
            'd' => self.y = (n - 1).min(last_row),
            'H' | 'f' => {
                self.y = (arg(0).max(1) - 1).min(last_row);
                self.x = (arg(1).max(1) - 1).min(last_col);
            }
            'J' => match arg(0) {
                0 => {
                    let y = self.y;
                    self.erase(y, self.x, self.cols);
                    for r in y + 1..self.rows {
                        self.erase(r, 0, self.cols);
                    }
                }
                1 => {
                    for r in 0..self.y {
                        self.erase(r, 0, self.cols);
                    }
                    let y = self.y;
                    self.erase(y, 0, self.x + 1);
                }
                _ => {
                    for r in 0..self.rows {
                        self.erase(r, 0, self.cols);
                    }
                }
            },
            'K' => {
                let y = self.y;
                match arg(0) {
                    0 => self.erase(y, self.x, self.cols),
                    1 => self.erase(y, 0, self.x + 1),
                    _ => self.erase(y, 0, self.cols),
                }
            }
            'X' => {
                let y = self.y;
                self.erase(y, self.x, self.x.saturating_add(n));
            }
            'P' => {
                let row = &mut self.grid[self.y];
                for _ in 0..n.min(self.cols - self.x) {
                    row.remove(self.x);
                    row.push(BLANK);
                }
            }
            '@' => {
                let row = &mut self.grid[self.y];
                for _ in 0..n.min(self.cols - self.x) {
                    row.pop();
                    row.insert(self.x, BLANK);
                }
            }
            'L' | 'M' if (self.top..=self.bottom).contains(&self.y) => {
                // Insert / delete lines = scroll the region from the cursor row down.
                let top = self.top;
                self.top = self.y;
                if fin == 'L' {
                    self.scroll_down(n);
                } else {
                    self.scroll_up(n);
                }
                self.top = top;
                self.x = 0;
            }
            'S' => self.scroll_up(n),
            'T' => self.scroll_down(n),
            'r' => {
                let top = arg(0).max(1) - 1;
                let bottom = if arg(1) == 0 {
                    last_row
                } else {
                    (arg(1) - 1).min(last_row)
                };
                if top < bottom {
                    self.top = top;
                    self.bottom = bottom;
                    self.x = 0;
                    self.y = 0;
                }
            }
            's' => self.saved_cursor = (self.x, self.y),
            'u' => (self.x, self.y) = self.saved_cursor,
            'm' => self.sgr(&nums),
            _ => {}
        }
    }

    /// Only DIM is kept; colour arguments (`38;2;r;g;b`, `38;5;n`) are skipped so a `2` inside a
    /// colour is never read as DIM.
    fn sgr(&mut self, nums: &[usize]) {
        if nums.is_empty() {
            self.dim = false;
            return;
        }
        let mut i = 0;
        while i < nums.len() {
            match nums[i] {
                0 | 22 => self.dim = false,
                2 => self.dim = true,
                38 | 48 | 58 => {
                    i += match nums.get(i + 1) {
                        Some(5) => 2,
                        Some(2) => 4,
                        _ => 0,
                    };
                }
                _ => {}
            }
            i += 1;
        }
    }

    fn alternate(&mut self, enter: bool, with_cursor: bool) {
        if enter && self.saved_main.is_none() {
            if with_cursor {
                self.saved_cursor = (self.x, self.y);
            }
            let blank = vec![vec![BLANK; self.cols]; self.rows];
            self.saved_main = Some(std::mem::replace(&mut self.grid, blank));
        } else if !enter {
            if let Some(main) = self.saved_main.take() {
                self.grid = main;
                if with_cursor {
                    (self.x, self.y) = self.saved_cursor;
                }
            }
        }
        self.top = 0;
        self.bottom = self.rows - 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The verbatim lines of a `src/lib/tui-fixtures` capture (below its `---` header).
    fn fixture(text: &str) -> Screen {
        let lines: Vec<&str> = text.lines().collect();
        let start = lines.iter().position(|l| l.trim() == "---").map_or(0, |i| i + 1);
        Screen::from_text(&lines[start..].join("\n"))
    }

    const RULE: &str = "────────────────────────────────────────────────────────────";

    fn idle(extra_above: &str, input: &str) -> String {
        format!(
            "● Done. The file is updated.\n{extra_above}\n\n{RULE}\n❯ {input}\n{RULE}\n  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents\n"
        )
    }

    #[test]
    fn an_idle_empty_composer_may_take_the_exit() {
        assert_eq!(exit_screen_refusal(&Screen::from_text(&idle("", ""))), None);
        // A finished turn's spinner row has no ellipsis.
        assert_eq!(
            exit_screen_refusal(&Screen::from_text(&idle("✻ Worked for 3m 2s", ""))),
            None
        );
    }

    // B530: Claude Code 2.1.327 writes a named session's name into the box's top rule.
    #[test]
    fn b530_a_named_sessions_rule_still_frames_the_composer() {
        let named = format!("{RULE} greeting bash session ─");
        let text =
            format!("● Done.\n\n{named}\n❯ \n{RULE}\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\n");
        assert_eq!(exit_screen_refusal(&Screen::from_text(&text)), None);
        assert!(is_rule(&named));
        assert!(!is_rule("── 1. Yes ── 2. No ──────────"));
    }

    #[test]
    fn a_draft_in_the_composer_is_never_submitted() {
        assert_eq!(
            exit_screen_refusal(&Screen::from_text(&idle("", "half a thought"))),
            Some("the composer holds text")
        );
        // A second draft line under an empty first one.
        let two_lines = format!("{RULE}\n❯ \n  and a second line\n{RULE}\n");
        assert_eq!(
            exit_screen_refusal(&Screen::from_text(&two_lines)),
            Some("the composer holds text")
        );
    }

    #[test]
    fn a_running_turn_is_left_alone() {
        let spinner = idle("✻ Pondering… (12s · ↓ 1.2k tokens · esc to interrupt)", "");
        assert_eq!(
            exit_screen_refusal(&Screen::from_text(&spinner)),
            Some("Claude Code is still working")
        );
        let no_hint = idle("✢ Hullaballooing… (18s · ↓ 388 tokens)", "");
        assert_eq!(
            exit_screen_refusal(&Screen::from_text(&no_hint)),
            Some("Claude Code is still working")
        );
        // The real capture: a spinner above an empty, framed composer.
        assert_eq!(
            exit_screen_refusal(&fixture(include_str!(
                "../../src/lib/tui-fixtures/stream-reply-notice-2.1.296.txt"
            ))),
            Some("Claude Code is still working")
        );
    }

    #[test]
    fn a_permission_prompt_or_a_menu_is_never_answered() {
        for (name, text) in [
            (
                "permission",
                include_str!("../../src/lib/tui-fixtures/permission-bash-2.1.303.txt"),
            ),
            (
                "permission-edit",
                include_str!("../../src/lib/tui-fixtures/permission-edit-2.1.303.txt"),
            ),
            (
                "question menu",
                include_str!("../../src/lib/tui-fixtures/auq-menu.txt"),
            ),
            (
                "confirm dialog",
                include_str!("../../src/lib/tui-fixtures/background-dialog.txt"),
            ),
            (
                "trust dialog",
                include_str!("../../src/lib/tui-fixtures/trust-dialog.txt"),
            ),
            (
                "usage limit",
                include_str!("../../src/lib/tui-fixtures/usage-limit-reset.txt"),
            ),
        ] {
            assert!(
                exit_screen_refusal(&fixture(text)).is_some(),
                "{name} must refuse"
            );
        }
        assert_eq!(
            exit_screen_refusal(&fixture(include_str!(
                "../../src/lib/tui-fixtures/permission-bash-2.1.303.txt"
            ))),
            Some("a prompt, menu or dialog waits for an answer")
        );
        // A menu caret with no footer text still holds the caret row's text.
        let menu = format!("{RULE}\n ❯ 1. Yes\n   2. No\n{RULE}\n");
        assert!(exit_screen_refusal(&Screen::from_text(&menu)).is_some());
    }

    #[test]
    fn a_caret_outside_the_framed_composer_or_no_screen_refuses() {
        assert!(exit_screen_refusal(&Screen::from_text("")).is_some());
        assert_eq!(
            exit_screen_refusal(&Screen::from_text("some output\n❯ \nmore\n")),
            Some("the caret row is not Claude Code's framed composer")
        );
        assert_eq!(
            exit_screen_refusal(&Screen::from_text("only output, no prompt\n")),
            Some("no composer on the screen")
        );
    }

    /// The placeholder / prompt suggestion Claude Code draws dim in the input row is not a draft;
    /// the same text drawn plain is.
    #[test]
    fn dim_text_in_the_input_row_is_a_placeholder_not_a_draft() {
        let frame = |input: &str| {
            format!(
                "\x1b[2J\x1b[H● Done.\r\n\r\n{RULE}\r\n\x1b[38;2;153;153;153m❯\x1b[39m {input}\r\n{RULE}\r\n  ? for shortcuts"
            )
        };
        let dim = Screen::from_vt_bytes(frame("\x1b[2mTry \"fix lint errors\"\x1b[22m").as_bytes(), 80, 12);
        assert_eq!(dim.rows[3], "❯ Try \"fix lint errors\"");
        assert_eq!(exit_screen_refusal(&dim), None);
        let plain = Screen::from_vt_bytes(frame("Try \"fix lint errors\"").as_bytes(), 80, 12);
        assert_eq!(exit_screen_refusal(&plain), Some("the composer holds text"));
    }

    #[test]
    fn the_grid_follows_cursor_moves_erases_and_the_alternate_screen() {
        let mut vt = VtScreen::new(20, 5);
        // A colour whose arguments contain a 2 is not DIM.
        vt.feed("\x1b[38;2;215;2;87mabc\x1b[39m\r\n");
        vt.feed("\x1b[3;5Hxyz\x1b[2D!\x1b[1;2H\x1b[K");
        let s = vt.screen();
        assert_eq!(s.rows[0], "a");
        assert_eq!(s.typed[0], "a");
        assert_eq!(s.rows[2], "    x!z");
        // Alternate screen: drawn over a blank grid, the main grid comes back on leave.
        vt.feed("\x1b[?1049h\x1b[Hfull");
        assert_eq!(vt.screen().rows[0], "full");
        vt.feed("\x1b[?1049l");
        assert_eq!(vt.screen().rows[2], "    x!z");
        // Autowrap and scrolling at the bottom.
        let mut vt = VtScreen::new(4, 2);
        vt.feed("abcdefgh");
        assert_eq!(vt.screen().rows, ["abcd", "efgh"]);
        vt.feed("\r\nij");
        assert_eq!(vt.screen().rows, ["efgh", "ij"]);
        // A wide glyph takes two cells.
        let mut vt = VtScreen::new(6, 1);
        vt.feed("a\u{4e2d}b");
        assert_eq!(vt.screen().rows[0], "a\u{4e2d}b");
    }

    /// A real start-up byte stream (both renderers, 2.1.281) renders to Claude Code's banner.
    #[test]
    fn real_start_up_bytes_render_to_the_banner() {
        for bytes in [
            &include_bytes!("../tests/fixtures/pty-raw/cc-boot-fullscreen-2.1.281.bin")[..],
            &include_bytes!("../tests/fixtures/pty-raw/cc-boot-classic-2.1.281.bin")[..],
        ] {
            let s = Screen::from_vt_bytes(bytes, 120, 50);
            assert!(
                s.rows
                    .iter()
                    .any(|r| r.contains("Claude Code") && r.contains("v2.1.281")),
                "{:?}",
                s.rows
            );
        }
    }

    /// The allow path on REAL bytes. The Windows boot capture (ConPTY, the classic renderer,
    /// 2.1.281) ends on the idle composer with Claude Code's dim placeholder `Try "fix lint
    /// errors"`, and the s841 captures (2.1.272, 61x17, direct and through tmux) end on it with
    /// the dim prompt suggestion "yes": all may take the exit. The same screen with text typed into
    /// the composer from outside (not dim) may not.
    #[test]
    fn real_idle_composer_bytes_allow_the_exit_and_a_real_typed_draft_refuses() {
        let boot = Screen::from_vt_bytes(
            include_bytes!("../tests/fixtures/pty-raw/cc-boot-classic-2.1.281.bin"),
            120,
            50,
        );
        assert!(
            // Claude Code puts a no-break space after the caret.
            boot.rows.iter().any(|r| r == "❯\u{a0}Try \"fix lint errors\""),
            "{:?}",
            boot.rows
        );
        assert_eq!(exit_screen_refusal(&boot), None);
        for ghost in [
            &include_bytes!(
                "../../tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-direct.raw"
            )[..],
            &include_bytes!(
                "../../tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-tmux.raw"
            )[..],
        ] {
            let s = Screen::from_vt_bytes(ghost, 61, 17);
            assert_eq!(s.rows[12].replace('\u{a0}', " "), "❯ yes");
            assert_eq!(s.typed[12], "❯", "the suggestion is dim");
            assert_eq!(exit_screen_refusal(&s), None);
        }
        let typed = Screen::from_vt_bytes(
            include_bytes!(
                "../../tests/fixtures/pty-screens/composer-typed-outside-2.1.272-61x17-haiku-s841.raw"
            ),
            61,
            17,
        );
        assert_eq!(
            typed.rows[12].replace('\u{a0}', " "),
            "❯ text typed outside the launcher"
        );
        assert_eq!(exit_screen_refusal(&typed), Some("the composer holds text"));
    }

    /// Sizes and parameters come off the wire: huge ones never panic or allocate without bound.
    #[test]
    fn huge_parameters_and_sizes_are_bounded() {
        let mut vt = VtScreen::new(10, 3);
        vt.feed("\x1b[18446744073709551615B\x1b[18446744073709551615C\x1b[99999999999999999999Xx");
        vt.feed("\x1b[18446744073709551615;18446744073709551615H\x1b[18446744073709551615@y");
        assert_eq!(vt.screen().rows.len(), 3);
        let s = Screen::from_vt_bytes(b"\x1b[999999A\x1b[999999D", u16::MAX, u16::MAX);
        assert_eq!(s.rows.len(), MAX_ROWS);
        let many = "line\n".repeat(MAX_ROWS + 50);
        assert_eq!(Screen::from_tmux_capture(&many).rows.len(), MAX_ROWS);
    }

    #[test]
    fn a_tmux_capture_keeps_its_rows_and_dim_text() {
        let capture = format!("● Done.\n\n{RULE}\n❯ \x1b[2msuggestion\x1b[0m\n{RULE}\n");
        let s = Screen::from_tmux_capture(&capture);
        assert_eq!(s.rows[3], "❯ suggestion");
        assert_eq!(s.typed[3], "❯");
        assert_eq!(exit_screen_refusal(&s), None);
        let draft = Screen::from_tmux_capture(&idle("", "typed by hand"));
        assert_eq!(exit_screen_refusal(&draft), Some("the composer holds text"));
    }
}
