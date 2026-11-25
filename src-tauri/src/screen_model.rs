//! B411 stage 2a: the Rust screen model, in SHADOW mode.
//!
//! Every session's PTY bytes are fed (by `sessions::pty_io::spawn_pty_reader`) into an
//! `alacritty_terminal` grid sized exactly as the PTY (`pty::pty_resize` follows it), with the
//! 200 rows of scrollback the TS parsers read (`USAGE_SCROLLBACK_ROWS`). A pump thread turns every
//! changed model into a change-gated frame at most every [`FRAME_INTERVAL`] and emits it as
//! `screen-frame:<session>`. Stage 1 measured this emulator equal to @xterm/headless on every raw
//! capture (`examples/vt_parity_dump.rs`, `scripts/vt-parity.mjs`).
//!
//! OFF by default: nothing is created, fed or sent unless `LC_SCREEN_MODEL` is set (`frames`, or
//! `shadow` = frames plus the dev-only parity check on the TS side, `src/lib/screen-shadow.ts`, or
//! `read` = the pane's parsers read the frames instead of the hidden xterm, stage 2b part 1).
//! In `frames` / `shadow` the frames go out as the event `screen-frame:<session>`; in `read` only to
//! the per-pane channels subscribed with [`screen_model_subscribe`] (`src/lib/screen-frames.ts`).
//! Stage 2b part 2 makes `read` the default and deletes the hidden xterm, the backlog replay and the
//! webview query responder.
//!
//! Terminal queries (DA, DSR / CPR, DECRQM, OSC 10/11/12/4 colours): the emulator raises them as
//! `Event::PtyWrite` / `Event::ColorRequest`; [`Answers`] turns each into the bytes the pane's
//! hidden xterm.js 5.5 answers today ([`xterm_answer`]: the same DA strings, mode reports and
//! default colours, so Claude Code sees the same terminal). In `read` mode (B411 part 2a) the PTY
//! reader hands the model an [`AnswerSink`] that writes them to the PTY (through the
//! `pty::QueryLedger`), and `write_session` drops the webview's own answers while the model
//! answers ([`answers_queries`]): one answerer per query. In every other mode the answers are
//! dropped and the webview responder answers, as before. Not answered from here: DECRQSS
//! (`DCS $ q`) and DECXCPR `CSI ? 6 n` - vte has no handler, so the hidden xterm's answers to these
//! two pass `write_session` in every mode (`pty::is_query_answer`); Claude Code sends neither.
//! A query inside a synchronized update is answered when the update ends (vte holds its bytes),
//! at the latest after vte's 150 ms timeout, by the pump.
//!
//! ## The frame (wire format, JSON)
//! `{ seq, full, cols, rows, history, alt, cursor: [x, y], shift, lines: [{ i, text, runs, cells? }] }`
//! A consumer keeps the buffer's rows top to bottom (`history` scrollback rows, then `rows` screen
//! rows) and applies a frame in this order: `full` -> start from no rows; drop `shift` rows from the
//! top; pad with empty rows (or cut the end) to `history + rows`; replace each row in `lines` at its
//! index `i`. Rows not listed are unchanged (or empty after the pad).
//! A row: `text` = what xterm's `translateToString(true)` gives, trailing U+0020 trimmed (the
//! right half of a wide char skipped, combining marks kept); `runs` = `[x, len, flags, fg]` over
//! cells with a style (flags: 1 dim, 2 bold, 4 italic, 8 inverse; fg: -1 default, 0..=255 palette,
//! `0x1000000 | rgb` for RGB; a wide char's right half carries none); `cells` (only when the row has one) = `[x, width, chars]` for every
//! cell that is not one code point of width 1: a wide char (2), its right half (0, ""), a char with
//! combining marks.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use alacritty_terminal::event::{Event, EventListener};
use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::Line;
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::term::{Config, Term, TermMode};
use alacritty_terminal::vte::ansi::{Color, Processor};
use serde::Serialize;
use tauri::ipc::Channel;

/// The scrollback the parsers read (`USAGE_SCROLLBACK_ROWS` in `src/lib/pty-usage-tui.ts`).
pub(crate) const SCROLLBACK_ROWS: usize = 200;
/// At most 10 frames a second per session.
pub(crate) const FRAME_INTERVAL: Duration = Duration::from_millis(100);
/// The size every PTY is opened at (`pty_io::open_direct_pty`, the host plan) until the pane resizes it.
pub(crate) const INITIAL_SIZE: (u16, u16) = (200, 50);

pub(crate) const DIM: u8 = 1;
pub(crate) const BOLD: u8 = 2;
pub(crate) const ITALIC: u8 = 4;
pub(crate) const INVERSE: u8 = 8;
pub(crate) const FG_DEFAULT: i32 = -1;
pub(crate) const FG_RGB: i32 = 0x100_0000;

/// What `LC_SCREEN_MODEL` turns on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Off,
    Frames,
    Shadow,
    /// B411 stage 2b: PtyLiveStatus' parsers read the frames (the hidden xterm still runs).
    Read,
}

pub(crate) fn parse_mode(v: Option<&str>) -> Mode {
    match v.map(str::trim) {
        Some("1") | Some("frames") | Some("on") => Mode::Frames,
        Some("shadow") => Mode::Shadow,
        Some("read") => Mode::Read,
        _ => Mode::Off,
    }
}

pub(crate) fn mode() -> Mode {
    static MODE: OnceLock<Mode> = OnceLock::new();
    *MODE.get_or_init(|| parse_mode(std::env::var("LC_SCREEN_MODEL").ok().as_deref()))
}

/// The page asks once whether to run the shadow parity check (`src/lib/screen-shadow.ts`).
#[tauri::command]
pub async fn screen_model_mode() -> Mode {
    mode()
}

/// One cell style run: `[x, len, flags, fg]`.
pub type Run = (u16, u16, u8, i32);
/// One irregular cell: `[x, width, chars]`.
pub type Irregular = (u16, u8, String);

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Row {
    pub text: String,
    pub runs: Vec<Run>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cells: Vec<Irregular>,
}

impl Row {
    fn is_empty(&self) -> bool {
        self.text.is_empty() && self.runs.is_empty() && self.cells.is_empty()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FrameRow {
    pub i: u32,
    #[serde(flatten)]
    pub row: Row,
}

/// One change-gated frame. Every field is current when it is sent: rows, `cursor` (screen-relative
/// column and row) and `alt` all count as changes, so a cursor that only moved sends a frame with no
/// `lines`. Frames are built at most every `FRAME_INTERVAL`, so the cursor is as fresh as that.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Frame {
    pub seq: u64,
    pub full: bool,
    pub cols: u16,
    pub rows: u16,
    pub history: u32,
    pub alt: bool,
    pub cursor: (u16, u16),
    pub shift: u32,
    pub lines: Vec<FrameRow>,
}

/// The cost the model adds, logged when its session ends.
#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    pub bytes: u64,
    pub feed_ns: u64,
    /// Frames built (a build that found no row changed sends nothing).
    pub builds: u64,
    pub frames: u64,
    pub rows_sent: u64,
    pub build_ns: u64,
    pub build_ns_max: u64,
}

struct Size {
    cols: usize,
    rows: usize,
}

impl Dimensions for Size {
    fn total_lines(&self) -> usize {
        self.rows
    }
    fn screen_lines(&self) -> usize {
        self.rows
    }
    fn columns(&self) -> usize {
        self.cols
    }
}

/// The PTY writer for the model's query answers (B411 part 2a, `read` mode only).
pub(crate) type AnswerSink = Arc<dyn Fn(Vec<String>) + Send + Sync>;

/// The emulator's listener: collects the answers to terminal queries, in xterm.js' words.
#[derive(Clone, Default)]
pub struct Answers(Arc<parking_lot::Mutex<Vec<String>>>);

impl EventListener for Answers {
    fn send_event(&self, event: Event) {
        if let Some(a) = xterm_answer(event) {
            self.0.lock().push(a);
        }
    }
}

/// xterm.js 5.5's default theme (the hidden xterm sets none): its OSC 10/11/12 and OSC 4 reports.
/// 0..=255 the palette, 256 foreground, 257 background, 258 cursor (vte's indexes).
fn xterm_default_colour(index: usize) -> Option<(u8, u8, u8)> {
    const ANSI: [(u8, u8, u8); 16] = [
        (0x2e, 0x34, 0x36),
        (0xcc, 0x00, 0x00),
        (0x4e, 0x9a, 0x06),
        (0xc4, 0xa0, 0x00),
        (0x34, 0x65, 0xa4),
        (0x75, 0x50, 0x7b),
        (0x06, 0x98, 0x9a),
        (0xd3, 0xd7, 0xcf),
        (0x55, 0x57, 0x53),
        (0xef, 0x29, 0x29),
        (0x8a, 0xe2, 0x34),
        (0xfc, 0xe9, 0x4f),
        (0x72, 0x9f, 0xcf),
        (0xad, 0x7f, 0xa8),
        (0x34, 0xe2, 0xe2),
        (0xee, 0xee, 0xec),
    ];
    const CUBE: [u8; 6] = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];
    Some(match index {
        0..=15 => ANSI[index],
        16..=231 => {
            let i = index - 16;
            (CUBE[i / 36 % 6], CUBE[i / 6 % 6], CUBE[i % 6])
        }
        232..=255 => {
            let c = (8 + (index - 232) * 10) as u8;
            (c, c, c)
        }
        256 | 258 => (0xff, 0xff, 0xff),
        257 => (0, 0, 0),
        _ => return None,
    })
}

/// What xterm.js 5.5 (the pane's hidden terminal: `termName` xterm, no window options, the default
/// theme) answers to the query alacritty raised as `event`; None where it stays silent. Read off
/// `@xterm/xterm/src/common/InputHandler.ts` 5.5.0: DA1 `?1;2c`, DA2 `>0;276;0c`, DSR 5 and CPR
/// as alacritty words them, DECRQM from xterm's own table (2026 is "not recognised", so Claude
/// Code keeps drawing what it draws for xterm.js), no text-area size, no kitty keyboard report.
pub(crate) fn xterm_answer(event: Event) -> Option<String> {
    let s = match event {
        Event::PtyWrite(s) => s,
        Event::ColorRequest(index, _) => {
            let (r, g, b) = xterm_default_colour(index)?;
            let ident = match index {
                256..=258 => (index - 256 + 10).to_string(),
                _ => format!("4;{index}"),
            };
            return Some(format!(
                "\x1b]{ident};rgb:{r:02x}{r:02x}/{g:02x}{g:02x}/{b:02x}{b:02x}\x1b\\"
            ));
        }
        _ => return None,
    };
    let body = s.strip_prefix("\x1b[")?;
    if body.ends_with('c') {
        return match body.as_bytes().first() {
            Some(b'?') => Some("\x1b[?1;2c".into()),
            Some(b'>') => Some("\x1b[>0;276;0c".into()),
            _ => None,
        };
    }
    if body == "0n" {
        return Some(s);
    }
    if let Some(pos) = body.strip_suffix('R') {
        let ok = pos
            .split_once(';')
            .is_some_and(|(a, b)| a.parse::<u32>().is_ok() && b.parse::<u32>().is_ok());
        return ok.then_some(s);
    }
    if let Some(report) = body.strip_suffix("$y") {
        let (private, report) = match report.strip_prefix('?') {
            Some(r) => (true, r),
            None => (false, report),
        };
        let (mode, state) = report.split_once(';')?;
        let mode: u32 = mode.parse().ok()?;
        let state: u8 = state.parse().ok()?;
        // xterm.js' DECRPM values: 0 not recognised, 1 set, 2 reset, 3 / 4 permanently set / reset.
        let v = if private {
            match mode {
                // Modes both terminals track the same way: alacritty's own state.
                1 | 6 | 7 | 25 | 1000 | 1002 | 1003 | 1004 | 1006 | 1049 | 2004 => state,
                8 => 3,
                67 | 1005 | 1015 => 4,
                1048 => 1,
                // Never set by Claude Code: xterm.js' default (reset).
                9 | 12 | 45 | 66 | 1016 => 2,
                // xterm.js reports the alt buffer under these too; alacritty does not answer them
                // (0 here), so `ScreenModel::advance` sets them from its own alt-screen state.
                47 | 1047 => 2,
                _ => 0,
            }
        } else {
            match mode {
                2 => 4,
                4 => state,
                12 => 3,
                20 => 2,
                _ => 0,
            }
        };
        let q = if private { "?" } else { "" };
        return Some(format!("\x1b[{q}{mode};{v}$y"));
    }
    None
}

/// One session's emulator plus what it last sent.
pub struct ScreenModel {
    term: Term<Answers>,
    answers: Answers,
    /// Where the answers go (`read` mode): None = dropped (the webview responder answers).
    sink: Option<AnswerSink>,
    parser: Processor,
    cols: u16,
    rows: u16,
    dirty: bool,
    /// The next frame is `full`: the first one, after a resize, or a late consumer asked.
    full_next: bool,
    sent: Vec<Row>,
    /// The cursor and buffer the last frame carried (change-gated, like the rows).
    sent_cursor: (u16, u16),
    sent_alt: bool,
    seq: u64,
    /// An emulator panic was caught: the model is out of the registry and takes nothing more.
    broken: bool,
    /// The start of a UTF-8 character the last read ended inside, fed with the next read: vte
    /// 0.15.0's own carry of a split character can drop the bytes after it (`utf8_tail`).
    carry: Vec<u8>,
    /// The last byte parsed, so a query split across two reads is still cut at (`advance`).
    last_byte: u8,
    pub stats: Stats,
}

impl ScreenModel {
    pub fn new(cols: u16, rows: u16) -> Self {
        let config = Config {
            scrolling_history: SCROLLBACK_ROWS,
            ..Config::default()
        };
        let size = Size {
            cols: cols as usize,
            rows: rows as usize,
        };
        let answers = Answers::default();
        Self {
            term: Term::new(config, &size, answers.clone()),
            answers,
            sink: None,
            parser: Processor::new(),
            cols,
            rows,
            dirty: true,
            full_next: true,
            sent: Vec::new(),
            sent_cursor: (0, 0),
            sent_alt: false,
            seq: 0,
            broken: false,
            carry: Vec::new(),
            last_byte: 0,
            stats: Stats::default(),
        }
    }

    /// Raw PTY bytes, as read (the parser carries a sequence or glyph split across reads).
    pub fn feed(&mut self, bytes: &[u8]) {
        self.expire_sync();
        let t = Instant::now();
        if self.carry.is_empty() {
            let n = bytes.len() - utf8_tail(bytes);
            self.advance(&bytes[..n]);
            self.carry.extend_from_slice(&bytes[n..]);
        } else {
            let mut joined = std::mem::take(&mut self.carry);
            joined.extend_from_slice(bytes);
            let n = joined.len() - utf8_tail(&joined);
            self.advance(&joined[..n]);
            joined.drain(..n);
            self.carry = joined;
        }
        self.stats.bytes += bytes.len() as u64;
        self.stats.feed_ns += t.elapsed().as_nanos() as u64;
        self.dirty = true;
    }

    /// B411 part 2a review: the parser, cut right after every possible CPR (`6n`) and DECRQM
    /// (`$p`) query, so the terminal state the answer needs is the state at the query:
    /// alacritty's CPR names the last column while a wrap is pending, xterm.js the column past it
    /// (`;41R` at 40 columns); DECRQM 47 / 1047 report the alt screen in xterm.js, which alacritty
    /// leaves unknown. A cut that is no query costs one more `advance`. A query inside a
    /// synchronized update is answered when the update ends, with the state at its end.
    fn advance(&mut self, data: &[u8]) {
        let mut start = 0;
        let mut prev = self.last_byte;
        for (i, &b) in data.iter().enumerate() {
            let end = (b == b'n' && prev == b'6') || (b == b'p' && prev == b'$');
            prev = b;
            if end {
                self.advance_to_query(&data[start..=i]);
                start = i + 1;
            }
        }
        if start < data.len() {
            self.parser.advance(&mut self.term, &data[start..]);
        }
        if let Some(&b) = data.last() {
            self.last_byte = b;
        }
    }

    fn advance_to_query(&mut self, part: &[u8]) {
        let before = self.answers.0.lock().len();
        self.parser.advance(&mut self.term, part);
        let mut answers = self.answers.0.lock();
        if answers.len() == before {
            return;
        }
        let Some(last) = answers.last_mut() else {
            return;
        };
        let grid = self.term.grid();
        if grid.cursor.input_needs_wrap {
            if let Some((row, col)) = last
                .strip_prefix("\x1b[")
                .and_then(|b| b.strip_suffix('R'))
                .and_then(|b| b.split_once(';'))
            {
                if let (Ok(r), Ok(c)) = (row.parse::<u32>(), col.parse::<u32>()) {
                    *last = format!("\x1b[{r};{}R", c + 1);
                }
            }
        }
        let alt = self.term.mode().contains(TermMode::ALT_SCREEN);
        for m in ["47", "1047"] {
            if last.as_str() == format!("\x1b[?{m};2$y") {
                *last = format!("\x1b[?{m};{}$y", if alt { 1 } else { 2 });
            }
        }
    }

    /// The PTY's new size (the same clamped numbers `pty_resize` gives the PTY).
    pub fn resize(&mut self, cols: u16, rows: u16) {
        if (cols, rows) == (self.cols, self.rows) {
            return;
        }
        self.cols = cols;
        self.rows = rows;
        self.term.resize(Size {
            cols: cols as usize,
            rows: rows as usize,
        });
        self.dirty = true;
        self.full_next = true;
    }

    /// Synchronized output (`ESC[?2026h`): the parser holds the bytes until `ESC[?2026l`, or for
    /// 150 ms - but vte ends an update on time only when its caller looks. Without this a lost end
    /// marker would freeze the model. Looked at before every feed and every frame (the pump).
    fn expire_sync(&mut self) {
        let due = self.parser.sync_timeout().sync_timeout();
        if due.is_some_and(|t| Instant::now() >= t) {
            self.parser.stop_sync(&mut self.term);
            self.dirty = true;
        }
    }

    /// Inside a synchronized update (`ESC[?2026h` seen, its end not yet): the grid still shows
    /// the last complete screen and the held bytes wait (the parity dump marks such frames).
    pub fn in_sync(&self) -> bool {
        self.parser.sync_timeout().sync_timeout().is_some()
    }

    /// The answers to the terminal queries parsed since the last call, in order (xterm.js' words).
    pub fn take_answers(&mut self) -> Vec<String> {
        std::mem::take(&mut *self.answers.0.lock())
    }

    /// A consumer that joined late (a pane mounted on a running session) needs every row once.
    pub fn request_full(&mut self) {
        self.full_next = true;
        self.dirty = true;
    }

    /// Every row of the active buffer, top to bottom: scrollback, then the screen.
    pub fn rows_now(&self) -> Vec<Row> {
        let grid = self.term.grid();
        let screen = grid.screen_lines() as i32;
        let history = grid.history_size() as i32;
        (-history..screen).map(|y| row_of(&grid[Line(y)][..])).collect()
    }

    /// The next frame, or None when nothing changed since the last one.
    pub fn frame(&mut self) -> Option<Frame> {
        self.expire_sync();
        if !self.dirty {
            return None;
        }
        let t = Instant::now();
        let next = self.rows_now();
        let full = self.full_next;
        let shift = if full { 0 } else { best_shift(&self.sent, &next) };
        let base: &[Row] = if full { &[] } else { &self.sent[shift..] };
        let lines: Vec<FrameRow> = next
            .iter()
            .enumerate()
            .filter(|(i, row)| match base.get(*i) {
                Some(b) => b != *row,
                None => !row.is_empty(),
            })
            .map(|(i, row)| FrameRow {
                i: i as u32,
                row: row.clone(),
            })
            .collect();
        self.dirty = false;
        let grid = self.term.grid();
        let cursor = grid.cursor.point;
        let cursor = (cursor.column.0 as u16, cursor.line.0.max(0) as u16);
        let alt = self.term.mode().contains(TermMode::ALT_SCREEN);
        // B411 review: the cursor and the buffer are part of the change gate, so a frame's
        // `cursor` is live (a move alone sends a frame with no rows).
        let changed = full
            || shift > 0
            || !lines.is_empty()
            || next.len() != self.sent.len()
            || cursor != self.sent_cursor
            || alt != self.sent_alt;
        let frame = Frame {
            seq: self.seq + 1,
            full,
            cols: self.cols,
            rows: self.rows,
            history: grid.history_size() as u32,
            alt,
            cursor,
            shift: shift as u32,
            lines,
        };
        self.full_next = false;
        self.sent = next;
        self.sent_cursor = cursor;
        self.sent_alt = alt;
        let ns = t.elapsed().as_nanos() as u64;
        self.stats.builds += 1;
        self.stats.build_ns += ns;
        self.stats.build_ns_max = self.stats.build_ns_max.max(ns);
        if !changed {
            // Bytes that moved nothing a consumer reads (a title, a mode switch).
            return None;
        }
        self.seq = frame.seq;
        self.stats.frames += 1;
        self.stats.rows_sent += frame.lines.len() as u64;
        Some(frame)
    }
}

/// One frame of a [`replay`]: the bytes fed before it was built, and whether a synchronized
/// update was still open (the model then shows the last complete screen).
#[doc(hidden)]
#[derive(Serialize)]
pub struct Replayed {
    pub at: usize,
    pub sync: bool,
    pub frame: Frame,
}

/// The frames the model sends for a raw capture fed `chunk` bytes at a time, also cut right after
/// every synchronized update's end (so a consumer sees each complete screen) and at every resize
/// `(at, cols, rows)`, applied once the first `at` bytes are in. The frame fixtures are this
/// (`scripts/screen-frame-fixtures.mjs` through `examples/vt_parity_dump.rs --frames`), and a
/// unit test holds the committed ones to it.
#[doc(hidden)]
pub fn replay(
    bytes: &[u8],
    cols: u16,
    rows: u16,
    chunk: usize,
    resizes: &[(usize, u16, u16)],
) -> Vec<Replayed> {
    const END: &[u8] = b"[?2026l";
    let chunk = chunk.max(1);
    let mut m = ScreenModel::new(cols, rows);
    let mut cuts: Vec<usize> = (1..=bytes.len() / chunk).map(|k| k * chunk).collect();
    cuts.extend(
        bytes
            .windows(END.len())
            .enumerate()
            .filter(|(_, w)| *w == END)
            .map(|(i, _)| i + END.len()),
    );
    cuts.extend(resizes.iter().map(|r| r.0.min(bytes.len())));
    cuts.push(bytes.len());
    cuts.sort_unstable();
    cuts.dedup();
    let mut out = Vec::new();
    let mut at = 0usize;
    for cut in cuts {
        if cut > at {
            m.feed(&bytes[at..cut]);
            at = cut;
        }
        for &(_, c, r) in resizes.iter().filter(|r| r.0.min(bytes.len()) == cut) {
            m.resize(c, r);
        }
        if let Some(frame) = m.frame() {
            out.push(Replayed {
                at,
                sync: m.in_sync(),
                frame,
            });
        }
    }
    out
}

/// How many bytes at the end of `b` are the start of a UTF-8 character still missing its rest
/// (0..=3). B411 stage 2b: vte 0.15.0 completes a character split across two `advance` calls by
/// copying up to 3 bytes of the next call, and when those hold one more character's start it
/// counts every valid byte copied as consumed while printing only the first character (MEASURED
/// on the tmux capture: `· ← for agents` read as `·← for agents`). Holding the split start back
/// until the next read means vte never carries a character itself.
pub(crate) fn utf8_tail(b: &[u8]) -> usize {
    for back in 1..=b.len().min(3) {
        let byte = b[b.len() - back];
        if byte & 0xC0 == 0x80 {
            continue; // a continuation byte: look further back for the lead
        }
        let need = match byte {
            0x00..=0x7F => return 0,
            0xC0..=0xDF => 2,
            0xE0..=0xEF => 3,
            _ => 4,
        };
        return if back < need { back } else { 0 };
    }
    0
}

/// The rows to drop from the top of `prev` so it lines up best with `next`: a full scrollback
/// drops its oldest rows as new ones scroll in, and without this every row would read as changed.
/// Any answer is correct (the frame lists every row that differs from the shifted base); a good
/// one keeps the frame small. Tries the first few places `next[0]` appears in `prev`.
fn best_shift(prev: &[Row], next: &[Row]) -> usize {
    let Some(first) = next.first() else {
        return 0;
    };
    let cost = |k: usize| -> usize {
        let base = &prev[k..];
        let differing = next.iter().zip(base).filter(|(a, b)| a != b).count();
        let extra = next.len().saturating_sub(base.len());
        differing + extra
    };
    let mut best = (cost(0), 0);
    if best.0 == 0 {
        return 0;
    }
    let mut tried = 0;
    for k in 1..prev.len() {
        if &prev[k] != first {
            continue;
        }
        // A cheap check of the next rows before the full count.
        if !next.iter().zip(&prev[k..]).take(4).all(|(a, b)| a == b) {
            continue;
        }
        let c = cost(k);
        if c < best.0 {
            best = (c, k);
        }
        tried += 1;
        if tried >= 4 || best.0 == 0 {
            break;
        }
    }
    best.1
}

fn fg_code(c: Color) -> i32 {
    match c {
        Color::Named(n) => {
            let i = n as usize;
            if i < 16 {
                i as i32
            } else {
                // Foreground and the renderer's own named colours: the default.
                FG_DEFAULT
            }
        }
        Color::Indexed(i) => i as i32,
        Color::Spec(rgb) => FG_RGB | ((rgb.r as i32) << 16) | ((rgb.g as i32) << 8) | rgb.b as i32,
    }
}

fn style_of(c: &Cell) -> (u8, i32) {
    let f = c.flags;
    let mut flags = 0;
    if f.contains(Flags::DIM) {
        flags |= DIM;
    }
    if f.contains(Flags::BOLD) {
        flags |= BOLD;
    }
    if f.contains(Flags::ITALIC) {
        flags |= ITALIC;
    }
    if f.contains(Flags::INVERSE) {
        flags |= INVERSE;
    }
    (flags, fg_code(c.fg))
}

/// One grid row as the TS side reads it today (see the module doc).
pub(crate) fn row_of(cells: &[Cell]) -> Row {
    let mut text = String::new();
    let mut runs: Vec<Run> = Vec::new();
    let mut irregular: Vec<Irregular> = Vec::new();
    for (x, c) in cells.iter().enumerate() {
        let x16 = x as u16;
        if c.flags.contains(Flags::WIDE_CHAR_SPACER) {
            // The right half of a wide char: no text (xterm's width-0 cell) and no style of its
            // own (the parsers skip width-0 cells; the wide char's run covers its column).
            irregular.push((x16, 0, String::new()));
            continue;
        } else if c.flags.contains(Flags::LEADING_WIDE_CHAR_SPACER) {
            // The blank a wide char left at the end of a row it did not fit on: a plain blank.
            text.push(' ');
        } else {
            let start = text.len();
            text.push(c.c);
            if let Some(zw) = c.zerowidth() {
                text.extend(zw.iter());
            }
            let wide = c.flags.contains(Flags::WIDE_CHAR);
            if wide || c.zerowidth().is_some() {
                irregular.push((x16, if wide { 2 } else { 1 }, text[start..].to_string()));
            }
        }
        let (flags, fg) = style_of(c);
        if flags == 0 && fg == FG_DEFAULT {
            continue;
        }
        match runs.last_mut() {
            Some(r) if r.0 + r.1 == x16 && r.2 == flags && r.3 == fg => r.1 += 1,
            _ => runs.push((x16, 1, flags, fg)),
        }
    }
    // B411 part 2a: only U+0020, as xterm's `translateToString(true)` keeps every other written
    // char: Claude Code writes a no-break space after its prompt glyph (`❯\u{a0}`), which a
    // Unicode trim (`trim_end`) dropped.
    let trimmed = text.trim_end_matches(' ').len();
    text.truncate(trimmed);
    Row {
        text,
        runs,
        cells: irregular,
    }
}

// ---------------------------------------------------------------------------
// The live registry: one model per session, fed by the PTY reader, drained by one pump thread.
// ---------------------------------------------------------------------------

type Shared = Arc<parking_lot::Mutex<ScreenModel>>;

fn registry() -> &'static parking_lot::Mutex<HashMap<String, Shared>> {
    static REG: OnceLock<parking_lot::Mutex<HashMap<String, Shared>>> = OnceLock::new();
    REG.get_or_init(Default::default)
}

static PUMP_RUNNING: AtomicBool = AtomicBool::new(false);

/// The PTY reader's hold on its session's model: feeds it, and takes it out of the registry when
/// dropped (the reader's EOF, or its thread unwinding).
pub(crate) struct Attached {
    session: String,
    model: Shared,
}

impl Attached {
    /// Feeds raw PTY bytes. False once the model is gone (an emulator panic was caught): the
    /// reader drops it and carries on without it.
    pub(crate) fn feed(&self, bytes: &[u8]) -> bool {
        guarded(&self.session, &self.model, |m| m.feed(bytes))
    }
}

impl Drop for Attached {
    fn drop(&mut self) {
        detach(&self.session, &self.model);
    }
}

/// Runs `f` on the model with a caught panic: a bug in the emulator must not take down the PTY
/// reader (the session's output) or the pump (every session's frames). On a panic the model leaves
/// the registry, takes nothing more, and the log says so. False when the model is (now) broken.
/// B411 part 2a: the query answers the call raised go to the sink (`read` mode), under the model's
/// lock so two calls' answers keep their order (the sink only queues them for the session's
/// writer thread, `pty_io::model_answer_sink`); without a sink they are dropped.
fn guarded(session: &str, model: &Shared, f: impl FnOnce(&mut ScreenModel)) -> bool {
    let mut m = model.lock();
    if m.broken {
        return false;
    }
    let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(&mut m)));
    if caught.is_ok() {
        let answers = m.take_answers();
        if let Some(sink) = m.sink.as_ref().filter(|_| !answers.is_empty()) {
            sink(answers);
        }
        return true;
    }
    m.broken = true;
    drop(m);
    let mut reg = registry().lock();
    if reg.get(session).is_some_and(|x| Arc::ptr_eq(x, model)) {
        reg.remove(session);
        broken_sessions().lock().insert(session.to_string());
    }
    drop(reg);
    log::error!("screen model {session}: the emulator panicked; the model is dropped for this session");
    false
}

/// Sessions whose model panicked (until a new reader attaches one): the pane's status poll reads
/// it and falls back to the hidden xterm (`screen_model_status`).
fn broken_sessions() -> &'static parking_lot::Mutex<std::collections::HashSet<String>> {
    static BROKEN: OnceLock<parking_lot::Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    BROKEN.get_or_init(Default::default)
}

/// B411 part 2a: true while this session's model answers the terminal queries (`read` mode, the
/// model alive): `write_session` then drops the webview responder's answers, so each query gets
/// one. A model dropped after a panic hands the answering back to the webview at once.
pub(crate) fn answers_queries(session: &str) -> bool {
    mode() == Mode::Read && registry().lock().contains_key(session)
}

/// The PTY reader's model for `session`, or None while the mode is off (the default). `sink`
/// makes the writer of the model's query answers to the PTY; it is made in `read` mode only.
pub(crate) fn attach(
    app: &tauri::AppHandle,
    session: &str,
    sink: impl FnOnce() -> AnswerSink,
) -> Option<Attached> {
    if mode() == Mode::Off {
        return None;
    }
    let mut m = ScreenModel::new(INITIAL_SIZE.0, INITIAL_SIZE.1);
    if mode() == Mode::Read {
        m.sink = Some(sink());
    }
    let model = Arc::new(parking_lot::Mutex::new(m));
    let mut reg = registry().lock();
    reg.insert(session.to_string(), Arc::clone(&model));
    broken_sessions().lock().remove(session);
    // Started and stopped under the registry lock, so a pump is never missing while a model is in.
    if !PUMP_RUNNING.swap(true, Ordering::SeqCst) {
        let app = app.clone();
        std::thread::spawn(move || pump(app));
    }
    Some(Attached {
        session: session.to_string(),
        model,
    })
}

/// The reader's end: the model goes, its cost goes to the log.
fn detach(session: &str, model: &Shared) {
    let mut reg = registry().lock();
    if reg.get(session).is_some_and(|m| Arc::ptr_eq(m, model)) {
        reg.remove(session);
    }
    drop(reg);
    let s = model.lock().stats;
    log::info!(
        "screen model {session}: fed {} bytes in {} ms, {} builds, {} frames, {} rows sent, build {} ms total (max {} us)",
        s.bytes,
        s.feed_ns / 1_000_000,
        s.builds,
        s.frames,
        s.rows_sent,
        s.build_ns / 1_000_000,
        s.build_ns_max / 1_000
    );
}

/// `pty_resize`: the model takes the PTY's size.
pub(crate) fn resize(session: &str, cols: u16, rows: u16) {
    // Off (the default): no registry lock, no hashing on every resize.
    if mode() == Mode::Off {
        return;
    }
    let model = registry().lock().get(session).cloned();
    if let Some(m) = model {
        guarded(session, &m, |m| m.resize(cols, rows));
    }
}

/// A pane that starts reading a running session asks for one full frame (the frames after it are
/// changes against it). Unknown session or mode off: nothing.
#[tauri::command]
pub async fn screen_model_full_frame(session_id: String) {
    if mode() == Mode::Off {
        return;
    }
    let model = registry().lock().get(&session_id).cloned();
    if let Some(m) = model {
        m.lock().request_full();
    }
}

/// The per-pane frame channels, by session (B411 stage 2b): a pane gets its own session's frames,
/// not a broadcast event every webview filters.
type Subscribers = HashMap<String, Vec<(u32, Channel<Frame>)>>;

fn subscribers() -> &'static parking_lot::Mutex<Subscribers> {
    static SUBS: OnceLock<parking_lot::Mutex<Subscribers>> = OnceLock::new();
    SUBS.get_or_init(Default::default)
}

static NEXT_SUBSCRIBER: AtomicU32 = AtomicU32::new(1);

/// A pane subscribes a channel to its session's frames; the next frame is a full one. Returns the
/// subscription id for [`screen_model_unsubscribe`], or None while the mode is off. A subscription
/// outlives its session's reader (a re-attached session keeps the pane's channel): the pane ends it.
#[tauri::command]
pub async fn screen_model_subscribe(session_id: String, on_frame: Channel<Frame>) -> Option<u32> {
    if mode() == Mode::Off {
        return None;
    }
    Some(subscribe(&session_id, on_frame))
}

pub(crate) fn subscribe(session: &str, on_frame: Channel<Frame>) -> u32 {
    let id = NEXT_SUBSCRIBER.fetch_add(1, Ordering::Relaxed);
    subscribers()
        .lock()
        .entry(session.to_string())
        .or_default()
        .push((id, on_frame));
    let model = registry().lock().get(session).cloned();
    if let Some(m) = model {
        m.lock().request_full();
    }
    id
}

#[tauri::command]
pub async fn screen_model_unsubscribe(session_id: String, id: u32) {
    unsubscribe(&session_id, id);
}

pub(crate) fn unsubscribe(session: &str, id: u32) {
    let mut subs = subscribers().lock();
    if let Some(list) = subs.get_mut(session) {
        list.retain(|(i, _)| *i != id);
        if list.is_empty() {
            subs.remove(session);
        }
    }
}

/// B411 part 2a: what a pane reading the frames polls (`src/lib/screen-frames.ts`), so it falls
/// back to its hidden xterm when the frames stopped for good:
/// `dropped` = this subscription is gone (a send to its channel failed, or it never existed);
/// `broken` = the session's model panicked and was dropped; `idle` = subscribed, no model now
/// (the reader ended, or a re-attach is starting one); `live` = subscribed, the model runs.
#[tauri::command]
pub async fn screen_model_status(session_id: String, id: u32) -> &'static str {
    status(&session_id, id)
}

pub(crate) fn status(session: &str, id: u32) -> &'static str {
    let subscribed = subscribers()
        .lock()
        .get(session)
        .is_some_and(|l| l.iter().any(|(i, _)| *i == id));
    if !subscribed {
        "dropped"
    } else if broken_sessions().lock().contains(session) {
        "broken"
    } else if registry().lock().contains_key(session) {
        "live"
    } else {
        "idle"
    }
}

/// Sends a frame to the session's channels; a channel whose webview is gone is dropped.
fn send_to_subscribers(session: &str, frame: &Frame) {
    let mut subs = subscribers().lock();
    let Some(list) = subs.get_mut(session) else {
        return;
    };
    list.retain(|(id, ch)| {
        let ok = ch.send(frame.clone()).is_ok();
        if !ok {
            log::warn!("screen model {session}: frame channel {id} failed and is dropped");
        }
        ok
    });
    if list.is_empty() {
        subs.remove(session);
    }
}

fn pump(app: tauri::AppHandle) {
    use tauri::Emitter;
    loop {
        std::thread::sleep(FRAME_INTERVAL);
        let models: Vec<(String, Shared)> = {
            let reg = registry().lock();
            if reg.is_empty() {
                PUMP_RUNNING.store(false, Ordering::SeqCst);
                return;
            }
            reg.iter().map(|(k, v)| (k.clone(), Arc::clone(v))).collect()
        };
        for (session, model) in models {
            let mut frame = None;
            guarded(&session, &model, |m| frame = m.frame());
            if let Some(frame) = frame {
                send_to_subscribers(&session, &frame);
                // `read` has channels only; the broadcast event is for `frames` / `shadow`.
                if mode() != Mode::Read {
                    let _ = app.emit(&format!("screen-frame:{session}"), &frame);
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "screen_model_tests.rs"]
mod tests;
