//! B411 stage 1 (spike): replay raw PTY bytes through the Rust terminal emulator chosen for the
//! screen model (`alacritty_terminal`) and print the screen (scrollback + viewport) with per-cell
//! attributes as JSON, for the differential harness `scripts/vt-parity.mjs`, which feeds the same
//! bytes to @xterm/headless and compares.
//!
//! Dev-only: an example, built by `cargo test` / `cargo build --example`, never part of the
//! release binary. Stage 2a: also prints `modelRows`, the row strings of the app's own screen model.
//! (`vt100` 0.18 was measured too and dropped: it stores bold and dim as one intensity, so SGR 1
//! after SGR 2 loses the dim; it ignores colon-form RGB; it truncates instead of reflowing on a
//! width change.)
//!
//! Usage:
//!   vt_parity_dump --cols 200 --rows 50 [--scrollback 200] [--resize COLSxROWS] <raw-bytes-file>
//!   vt_parity_dump --cols 200 --rows 50 --frames CHUNK [--resize-at AT:COLSxROWS ...] <raw-bytes-file>
//! `--resize` is applied after every byte was fed (the emulator's own resize semantics).
//! `--frames` (B411 stage 2b): instead of the dump, the app's screen model is fed CHUNK bytes at a
//! time (and cut after every synchronized update's end) and every frame it builds after a cut is
//! printed with the byte offset it was built at and whether a synchronized update was still open:
//! `{ "cols", "rows", "frames": [{ "at", "sync", "frame" }] }` (`scripts/screen-frame-fixtures.mjs`).
//! `--resize-at` (B411 part 2a, repeatable): the grid takes COLSxROWS once AT bytes are fed (a
//! pane resized mid-stream). The frames are `screen_model::replay`, which the unit test
//! `committed_frame_fixtures_still_match_the_model` holds the committed fixtures to.
//!
//! Output (stdout, one JSON object):
//!   { "engine", "cols", "rows", "alt": bool, "scrollback": [Row], "viewport": [Row] }
//!   Row = [[x, chars, width, flags, fg], ...] for every cell whose chars are not blank, whose
//!   flags are set, or whose width is 0; flags = 1 dim | 2 bold | 4 italic; fg = "d" (default),
//!   "p<n>" (palette index), "#rrggbb" (RGB). Width 0 = the right half of a wide character.

use serde_json::{json, Value};

const DIM: u8 = 1;
const BOLD: u8 = 2;
const ITALIC: u8 = 4;

struct Args {
    cols: u16,
    rows: u16,
    scrollback: usize,
    resize: Option<(u16, u16)>,
    frames: Option<usize>,
    resize_at: Vec<(usize, u16, u16)>,
    file: String,
}

fn parse_args() -> Args {
    let mut a = Args {
        cols: 200,
        rows: 50,
        scrollback: 200,
        resize: None,
        frames: None,
        resize_at: Vec::new(),
        file: String::new(),
    };
    let mut it = std::env::args().skip(1);
    while let Some(arg) = it.next() {
        let mut val = || it.next().expect("missing value");
        match arg.as_str() {
            "--cols" => a.cols = val().parse().expect("cols"),
            "--rows" => a.rows = val().parse().expect("rows"),
            "--scrollback" => a.scrollback = val().parse().expect("scrollback"),
            "--frames" => a.frames = Some(val().parse().expect("frames chunk")),
            "--resize" => {
                let v = val();
                let (c, r) = v.split_once('x').expect("--resize COLSxROWS");
                a.resize = Some((c.parse().expect("cols"), r.parse().expect("rows")));
            }
            "--resize-at" => {
                let v = val();
                let (at, size) = v.split_once(':').expect("--resize-at AT:COLSxROWS");
                let (c, r) = size.split_once('x').expect("--resize-at AT:COLSxROWS");
                a.resize_at.push((
                    at.parse().expect("at"),
                    c.parse().expect("cols"),
                    r.parse().expect("rows"),
                ));
            }
            _ => a.file = arg,
        }
    }
    assert!(!a.file.is_empty(), "no input file");
    a
}

fn cell(x: usize, chars: &str, width: u8, flags: u8, fg: String) -> Option<Value> {
    let blank = chars.trim().is_empty();
    // A wide character's right half is always kept: the row text skips it, a blank does not.
    if blank && flags == 0 && width != 0 {
        return None;
    }
    Some(json!([x, chars, width, flags, fg]))
}

fn alacritty_fg(c: alacritty_terminal::vte::ansi::Color) -> String {
    use alacritty_terminal::vte::ansi::{Color, NamedColor};
    match c {
        Color::Named(n) => {
            let i = n as usize;
            if i < 16 {
                format!("p{i}")
            } else if n == NamedColor::Foreground {
                "d".into()
            } else {
                format!("named:{n:?}")
            }
        }
        Color::Indexed(i) => format!("p{i}"),
        Color::Spec(rgb) => format!("#{:02x}{:02x}{:02x}", rgb.r, rgb.g, rgb.b),
    }
}

fn dump_alacritty(a: &Args, bytes: &[u8]) -> Value {
    use alacritty_terminal::event::VoidListener;
    use alacritty_terminal::grid::Dimensions;
    use alacritty_terminal::index::{Column, Line};
    use alacritty_terminal::term::cell::Flags;
    use alacritty_terminal::term::test::TermSize;
    use alacritty_terminal::term::{Config, Term, TermMode};
    use alacritty_terminal::vte::ansi::Processor;

    let config = Config {
        scrolling_history: a.scrollback,
        ..Config::default()
    };
    let size = TermSize::new(a.cols as usize, a.rows as usize);
    let mut term = Term::new(config, &size, VoidListener);
    let mut proc: Processor = Processor::new();
    proc.advance(&mut term, bytes);
    if let Some((c, r)) = a.resize {
        term.resize(TermSize::new(c as usize, r as usize));
    }
    let grid = term.grid();
    let cols = grid.columns();
    let rows = grid.screen_lines();
    let history = grid.total_lines() - rows;
    let row_of = |line: i32| -> Value {
        let row = &grid[Line(line)];
        let mut out = Vec::new();
        for x in 0..cols {
            let c = &row[Column(x)];
            // The right half of a wide char has width 0 (xterm's `getWidth() === 0`). The blank a
            // wide char leaves at the end of a row it did not fit on is a plain blank in xterm.
            let (width, chars) = if c.flags.contains(Flags::WIDE_CHAR_SPACER) {
                (0u8, String::new())
            } else if c.flags.contains(Flags::LEADING_WIDE_CHAR_SPACER) {
                (1u8, String::new())
            } else {
                let mut s = String::new();
                s.push(c.c);
                if let Some(zw) = c.zerowidth() {
                    s.extend(zw.iter());
                }
                (if c.flags.contains(Flags::WIDE_CHAR) { 2 } else { 1 }, s)
            };
            let flags = (if c.flags.contains(Flags::DIM) { DIM } else { 0 })
                | (if c.flags.contains(Flags::BOLD) { BOLD } else { 0 })
                | (if c.flags.contains(Flags::ITALIC) {
                    ITALIC
                } else {
                    0
                });
            if let Some(v) = cell(x, &chars, width, flags, alacritty_fg(c.fg)) {
                out.push(v);
            }
        }
        Value::Array(out)
    };
    let scrollback: Vec<Value> = (1..=history as i32).rev().map(|k| row_of(-k)).collect();
    let viewport: Vec<Value> = (0..rows as i32).map(row_of).collect();
    let alt = term.mode().contains(TermMode::ALT_SCREEN);
    json!({ "engine": "alacritty", "cols": cols, "rows": rows, "alt": alt,
            "scrollback": scrollback, "viewport": viewport })
}

/// B411 stage 2a: the row strings the app's screen model (`screen_model::ScreenModel`) sends in
/// its frames, scrollback then screen, for the harness to hold against xterm's
/// `translateToString(true)`. Fed in 4 KB chunks, as the PTY reader does.
fn model_rows(a: &Args, bytes: &[u8]) -> Value {
    use claude_launcher_lib::screen_model::ScreenModel;
    let mut m = ScreenModel::new(a.cols, a.rows);
    for chunk in bytes.chunks(4096) {
        m.feed(chunk);
    }
    if let Some((c, r)) = a.resize {
        m.resize(c, r);
    }
    Value::Array(m.rows_now().into_iter().map(|r| Value::String(r.text)).collect())
}

/// B411 stage 2b: the frames the app's screen model sends, chunk by chunk, with their byte offsets.
fn frames(a: &Args, bytes: &[u8], chunk: usize) -> Value {
    let out = claude_launcher_lib::screen_model::replay(bytes, a.cols, a.rows, chunk, &a.resize_at);
    json!({ "cols": a.cols, "rows": a.rows, "frames": out })
}

fn main() {
    let a = parse_args();
    let bytes = std::fs::read(&a.file).expect("read input");
    if let Some(chunk) = a.frames {
        println!("{}", frames(&a, &bytes, chunk));
        return;
    }
    let mut out = dump_alacritty(&a, &bytes);
    out["modelRows"] = model_rows(&a, &bytes);
    println!("{out}");
}
