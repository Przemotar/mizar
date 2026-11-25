//! B411 stage 2a: the frame builder - row strings, wide chars, combining marks, attributes, change
//! gating, the scrollback shift, resize following - and a consumer that applies the frames to the
//! raw captures of the parity corpus and must end on the model's own rows.

use super::*;

const E: &str = "\x1b[";

fn model(cols: u16, rows: u16, bytes: &[u8]) -> ScreenModel {
    let mut m = ScreenModel::new(cols, rows);
    m.feed(bytes);
    m
}

/// The screen rows (no scrollback).
fn screen(m: &ScreenModel) -> Vec<Row> {
    let all = m.rows_now();
    all[all.len() - m.rows as usize..].to_vec()
}

/// A consumer of the frames, as the module doc defines one.
#[derive(Default)]
struct Consumer {
    rows: Vec<Row>,
    cols: u16,
    history: u32,
}

impl Consumer {
    fn apply(&mut self, f: &Frame) {
        if f.full {
            self.rows.clear();
        }
        let shift = (f.shift as usize).min(self.rows.len());
        self.rows.drain(..shift);
        self.rows
            .resize((f.history + f.rows as u32) as usize, Row::default());
        for l in &f.lines {
            self.rows[l.i as usize] = l.row.clone();
        }
        self.cols = f.cols;
        self.history = f.history;
    }
}

#[test]
fn the_mode_is_off_unless_the_env_names_one() {
    assert_eq!(parse_mode(None), Mode::Off);
    assert_eq!(parse_mode(Some("")), Mode::Off);
    assert_eq!(parse_mode(Some("0")), Mode::Off);
    assert_eq!(parse_mode(Some("1")), Mode::Frames);
    assert_eq!(parse_mode(Some("frames")), Mode::Frames);
    assert_eq!(parse_mode(Some("shadow")), Mode::Shadow);
    assert_eq!(parse_mode(Some("read")), Mode::Read);
}

/// B411 stage 2b: a pane's channel gets its session's frames; an unsubscribed or dead one does not.
#[test]
fn frames_go_to_the_sessions_channels_and_a_dead_channel_is_dropped() {
    use std::sync::atomic::AtomicUsize;
    let got = Arc::new(AtomicUsize::new(0));
    let g = Arc::clone(&got);
    let live = Channel::<Frame>::new(move |_| {
        g.fetch_add(1, Ordering::SeqCst);
        Ok(())
    });
    let dead = Channel::<Frame>::new(|_| Err(tauri::Error::FailedToReceiveMessage));
    let gone = Channel::<Frame>::new(|_| panic!("an unsubscribed channel got a frame"));
    let s = "sub-test-alpha";
    let a = subscribe(s, live);
    let _b = subscribe(s, dead);
    let c = subscribe(s, gone);
    unsubscribe(s, c);
    let mut m = model(20, 4, b"hi");
    let f = m.frame().expect("a first frame");
    send_to_subscribers(s, &f);
    assert_eq!(got.load(Ordering::SeqCst), 1);
    assert_eq!(
        subscribers().lock().get(s).map(Vec::len),
        Some(1),
        "the dead channel is dropped"
    );
    send_to_subscribers("sub-test-beta", &f);
    assert_eq!(
        got.load(Ordering::SeqCst),
        1,
        "another session's frame is not this pane's"
    );
    unsubscribe(s, a);
    assert!(subscribers().lock().get(s).is_none());
}

#[test]
fn a_row_is_its_text_with_trailing_blanks_trimmed() {
    let m = model(20, 4, b"hello   \r\n  indented\r\n");
    let s = screen(&m);
    assert_eq!(s[0].text, "hello");
    assert_eq!(s[1].text, "  indented");
    assert_eq!(s[2].text, "");
    assert!(s[0].runs.is_empty() && s[0].cells.is_empty());
}

#[test]
fn a_gap_inside_a_row_reads_as_spaces() {
    let m = model(20, 3, format!("a{E}5Cb").as_bytes());
    assert_eq!(screen(&m)[0].text, "a     b");
}

#[test]
fn a_wide_char_skips_its_right_half_and_is_listed_with_width_two() {
    let m = model(20, 3, "a中bあc".as_bytes());
    let r = &screen(&m)[0];
    assert_eq!(r.text, "a中bあc");
    assert_eq!(
        r.cells,
        vec![
            (1, 2, "中".to_string()),
            (2, 0, String::new()),
            (4, 2, "あ".to_string()),
            (5, 0, String::new()),
        ]
    );
}

#[test]
fn a_wide_char_that_does_not_fit_leaves_a_plain_blank_and_wraps() {
    // 9 narrow chars + a wide one on a 10-column grid: the wide char goes to the next row.
    let m = model(10, 3, "wwwwwwwww中".as_bytes());
    let s = screen(&m);
    assert_eq!(s[0].text, "wwwwwwwww");
    assert_eq!(s[1].text, "中");
}

#[test]
fn combining_marks_stay_on_their_base_char() {
    let m = model(20, 3, "e\u{301}x".as_bytes());
    let r = &screen(&m)[0];
    assert_eq!(r.text, "e\u{301}x");
    assert_eq!(r.cells, vec![(0, 1, "e\u{301}".to_string())]);
}

#[test]
fn attributes_become_runs_over_the_styled_cells() {
    let bytes =
        format!("{E}2mdim{E}22m {E}1mbold{E}22m {E}3mit{E}23m {E}7minv{E}27m {E}1;2mdb{E}0m plain\r\n");
    let r = &screen(&model(40, 3, bytes.as_bytes()))[0];
    assert_eq!(r.text, "dim bold it inv db plain");
    assert_eq!(
        r.runs,
        vec![
            (0, 3, DIM, FG_DEFAULT),
            (4, 4, BOLD, FG_DEFAULT),
            (9, 2, ITALIC, FG_DEFAULT),
            (12, 3, INVERSE, FG_DEFAULT),
            (16, 2, DIM | BOLD, FG_DEFAULT),
        ]
    );
}

#[test]
fn bold_after_dim_keeps_the_dim() {
    // vt100 lost this (one intensity); the parsers' dim checks need it.
    let r = &screen(&model(20, 3, format!("{E}2m{E}1mx{E}0m").as_bytes()))[0];
    assert_eq!(r.runs, vec![(0, 1, DIM | BOLD, FG_DEFAULT)]);
}

#[test]
fn colours_are_palette_indexes_or_rgb() {
    let bytes = format!("{E}31mr{E}91mb{E}38;5;245mg{E}38;2;153;153;153mx{E}38:2::10:20:30my{E}39mz");
    let r = &screen(&model(20, 3, bytes.as_bytes()))[0];
    assert_eq!(r.text, "rbgxyz");
    assert_eq!(
        r.runs,
        vec![
            (0, 1, 0, 1),
            (1, 1, 0, 9),
            (2, 1, 0, 245),
            (3, 1, 0, FG_RGB | 0x99_99_99),
            (4, 1, 0, FG_RGB | 0x0a_14_1e),
        ]
    );
}

#[test]
fn a_style_on_a_blank_cell_is_kept() {
    // styledRowText reads blank cells' bold / italic inside the text.
    let r = &screen(&model(20, 3, format!("a{E}1m {E}0mb").as_bytes()))[0];
    assert_eq!(r.text, "a b");
    assert_eq!(r.runs, vec![(1, 1, BOLD, FG_DEFAULT)]);
}

#[test]
fn the_first_frame_is_full_and_lists_only_non_empty_rows() {
    let mut m = model(20, 5, b"one\r\n\r\nthree");
    let f = m.frame().expect("first frame");
    assert!(f.full);
    assert_eq!((f.cols, f.rows, f.history, f.alt), (20, 5, 0, false));
    assert_eq!(f.cursor, (5, 2));
    let idx: Vec<u32> = f.lines.iter().map(|l| l.i).collect();
    assert_eq!(idx, vec![0, 2]);
}

#[test]
fn no_frame_without_new_bytes_and_none_for_bytes_that_change_nothing() {
    let mut m = model(20, 5, b"one");
    assert!(m.frame().is_some());
    assert!(m.frame().is_none(), "nothing fed");
    // A title and a mode switch: nothing a consumer reads changes.
    m.feed(b"\x1b]0;title\x07\x1b[?2004h");
    assert!(m.frame().is_none(), "no row, cursor or buffer changed");
}

#[test]
fn a_cursor_that_only_moved_sends_a_frame_without_rows() {
    let mut m = model(20, 5, b"one");
    m.frame();
    m.feed(b"\x1b[3;3H");
    let f = m.frame().expect("the cursor is change-gated");
    assert_eq!(f.cursor, (2, 2));
    assert!(f.lines.is_empty() && !f.full);
}

#[test]
fn a_synchronized_update_without_its_end_marker_lands_after_the_timeout() {
    let mut m = model(20, 3, b"a");
    m.frame();
    // ESC[?2026h opens a synchronized update; the end marker (ESC[?2026l) never comes.
    m.feed(b"\x1b[?2026hb");
    assert!(m.frame().is_none(), "held while the update is open");
    std::thread::sleep(Duration::from_millis(200));
    // The pump's next look ends it (vte's 150 ms timeout), with no new bytes.
    let f = m.frame().expect("the held bytes land");
    assert_eq!(f.lines[0].row.text, "ab");
}

#[test]
fn a_synchronized_update_with_its_end_marker_lands_at_once() {
    let mut m = model(20, 3, b"a");
    m.frame();
    m.feed(b"\x1b[?2026hb\x1b[?2026l");
    assert_eq!(m.frame().expect("ended").lines[0].row.text, "ab");
}

#[test]
fn a_panic_in_the_emulator_drops_the_model_and_nothing_else() {
    let session = "test-panic-session";
    let model: Shared = Arc::new(parking_lot::Mutex::new(ScreenModel::new(20, 3)));
    registry().lock().insert(session.to_string(), Arc::clone(&model));
    assert!(guarded(session, &model, |m| m.feed(b"ok")));
    assert!(!guarded(session, &model, |_| panic!("emulator bug")));
    assert!(!registry().lock().contains_key(session), "out of the registry");
    assert!(model.lock().broken);
    // Later bytes are refused without running the emulator.
    let mut ran = false;
    assert!(!guarded(session, &model, |_| ran = true));
    assert!(!ran);
}

#[test]
fn a_frame_carries_only_the_rows_that_changed() {
    let mut m = model(20, 5, b"one\r\ntwo\r\nthree");
    m.frame();
    m.feed(format!("{E}2;1H{E}2KTWO").as_bytes());
    let f = m.frame().expect("changed");
    assert!(!f.full);
    assert_eq!(f.shift, 0);
    assert_eq!(f.lines.len(), 1);
    assert_eq!((f.lines[0].i, f.lines[0].row.text.as_str()), (1, "TWO"));
}

#[test]
fn a_full_scrollback_shifts_instead_of_resending_every_row() {
    let mut m = ScreenModel::new(20, 5);
    let mut c = Consumer::default();
    let mut n = 0;
    let mut prev_history = 0;
    let mut shifted = 0;
    // Far past the 200-row cap, one line per frame.
    for _ in 0..(SCROLLBACK_ROWS + 50) {
        m.feed(format!("line {n}\r\n").as_bytes());
        n += 1;
        let f = m.frame().expect("a line was printed");
        c.apply(&f);
        assert_eq!(c.rows, m.rows_now(), "after line {}", n - 1);
        // Once the scrollback was full before this line too, its oldest row drops.
        if prev_history as usize == SCROLLBACK_ROWS {
            assert_eq!(f.shift, 1, "the oldest row dropped after line {}", n - 1);
            assert!(f.lines.len() <= 2, "{} rows sent for one new line", f.lines.len());
            shifted += 1;
        }
        prev_history = f.history;
    }
    assert_eq!(c.history as usize, SCROLLBACK_ROWS);
    assert!(shifted >= 40, "only {shifted} shifted frames");
}

#[test]
fn a_resize_is_followed_and_sends_a_full_frame() {
    let mut m = model(30, 6, b"some text that is long enough\r\nnext");
    m.frame();
    m.resize(30, 6);
    assert!(m.frame().is_none(), "the same size changes nothing");
    m.resize(12, 4);
    let f = m.frame().expect("resized");
    assert!(f.full);
    assert_eq!((f.cols, f.rows), (12, 4));
    assert_eq!(m.term.grid().columns(), 12);
    assert_eq!(m.term.grid().screen_lines(), 4);
    // Every row fits the new width.
    assert!(m.rows_now().iter().all(|r| r.text.chars().count() <= 12));
}

#[test]
fn the_alt_screen_has_no_scrollback() {
    let mut m = model(20, 4, b"a\r\nb\r\nc\r\nd\r\ne\r\nf");
    assert!(m.frame().unwrap().history > 0);
    m.feed(format!("{E}?1049hALT").as_bytes());
    let f = m.frame().unwrap();
    assert!(f.alt);
    assert_eq!(f.history, 0);
}

/// Every raw capture of the parity corpus (`scripts/vt-parity.mjs`), at its recorded grid.
const CORPUS: &[(&str, u16, u16)] = &[
    ("../src/lib/tui-fixtures/auq-back-to-back.bytes", 200, 50),
    ("../src/lib/tui-fixtures/auq-review-screen.bytes", 200, 50),
    ("../tests/fixtures/composer-ghost-text-2.1.270.raw", 100, 24),
    ("../tests/fixtures/composer-ghost-2.1.272-61x17.raw", 61, 17),
    (
        "../tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-direct.raw",
        61,
        17,
    ),
    (
        "../tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-tmux.raw",
        61,
        17,
    ),
    (
        "../tests/fixtures/pty-screens/composer-typed-outside-2.1.272-61x17-haiku-s841.raw",
        61,
        17,
    ),
    ("tests/fixtures/pty-raw/cc-boot-classic-2.1.281.bin", 120, 50),
    ("tests/fixtures/pty-raw/cc-boot-fullscreen-2.1.281.bin", 120, 50),
];

fn read_capture(rel: &str) -> Vec<u8> {
    let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(rel);
    std::fs::read(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

#[test]
fn frames_applied_in_order_rebuild_every_capture() {
    for &(rel, cols, rows) in CORPUS {
        let bytes = read_capture(rel);
        let mut m = ScreenModel::new(cols, rows);
        let mut c = Consumer::default();
        // Odd chunk sizes split escape sequences and glyphs, as the 8 KB reads do.
        for (k, chunk) in bytes.chunks(997).enumerate() {
            m.feed(chunk);
            if let Some(f) = m.frame() {
                c.apply(&f);
            }
            assert_eq!(c.rows, m.rows_now(), "{rel} after chunk {k}");
            // A resize half-way (the pane narrowed) and back.
            if k == 3 {
                m.resize(cols - 7, rows - 3);
            }
            if k == 6 {
                m.resize(cols, rows);
            }
        }
        assert!(c.rows.iter().any(|r| !r.text.is_empty()), "{rel} drew nothing");
    }
}

#[test]
fn the_composer_capture_reads_the_prompt_row_the_parsers_look_for() {
    // The boot screen of Claude Code draws its prompt glyph; the text is what translateToString
    // gives (the parsers find the prompt by it).
    let bytes = read_capture("tests/fixtures/pty-raw/cc-boot-classic-2.1.281.bin");
    let m = model(120, 50, &bytes);
    let rows = m.rows_now();
    assert!(
        rows.iter()
            .any(|r| r.text.starts_with('>') || r.text.starts_with('\u{276F}')),
        "no prompt row in {:#?}",
        rows.iter()
            .map(|r| &r.text)
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
    );
}

/// The cost of the model on the corpus (debug build: an upper bound). `cargo test --lib
/// screen_model -- --ignored --nocapture`.
#[test]
#[ignore]
fn cost_on_the_corpus() {
    for &(rel, cols, rows) in CORPUS {
        let bytes = read_capture(rel);
        let mut m = ScreenModel::new(cols, rows);
        let reps = 20;
        for _ in 0..reps {
            for chunk in bytes.chunks(4096) {
                m.feed(chunk);
                m.frame();
            }
        }
        let s = m.stats;
        println!(
            "{rel}: {} KB fed, feed {:.1} MB/s, {} builds, {} frames, build avg {} us max {} us, {} rows sent",
            s.bytes / 1024,
            s.bytes as f64 / (s.feed_ns as f64 / 1e9) / 1e6,
            s.builds,
            s.frames,
            s.build_ns / s.builds.max(1) / 1000,
            s.build_ns_max / 1000,
            s.rows_sent
        );
    }
}

#[test]
fn a_styled_wide_char_has_its_run_on_the_left_half_only() {
    let r = &screen(&model(20, 3, format!("{E}1m中x{E}0m").as_bytes()))[0];
    assert_eq!(r.text, "中x");
    assert_eq!(r.runs, vec![(0, 1, BOLD, FG_DEFAULT), (2, 1, BOLD, FG_DEFAULT)]);
}

#[test]
fn a_late_consumer_gets_a_full_frame_on_request() {
    let mut m = model(20, 4, b"one\r\ntwo");
    m.frame();
    m.feed(b"\r\nthree");
    m.frame();
    m.request_full();
    let f = m.frame().expect("requested");
    assert!(f.full);
    let mut c = Consumer::default();
    c.apply(&f);
    assert_eq!(c.rows, m.rows_now());
}

/// B411 stage 2b (found by the differential test on the tmux capture, `· ← for agents` read as
/// `·← for agents`): a UTF-8 character split across two PTY reads must not eat what follows it.
/// vte 0.15.0 completes a split character from the next read's first bytes and, when those also
/// start another multi-byte character, counts the bytes between the two as consumed.
#[test]
fn a_utf8_char_split_across_two_reads_keeps_the_next_bytes() {
    let mut m = ScreenModel::new(20, 2);
    m.feed(b"a\xc2");
    m.feed(b"\xb7 b");
    assert_eq!(screen(&m)[0].text, "a\u{b7} b");
    let mut m = ScreenModel::new(20, 2);
    m.feed(b"a\xc2");
    m.feed(b"\xb7 \xe2\x86\x90 b");
    assert_eq!(screen(&m)[0].text, "a\u{b7} \u{2190} b");
    // Split inside a four-byte character, one byte per read.
    let mut m = ScreenModel::new(20, 2);
    for b in "x\u{1F600}y z".as_bytes() {
        m.feed(&[*b]);
    }
    assert_eq!(screen(&m)[0].text, "x\u{1F600}y z");
}

#[test]
fn an_incomplete_utf8_tail_is_measured() {
    assert_eq!(utf8_tail(b""), 0);
    assert_eq!(utf8_tail(b"abc"), 0);
    assert_eq!(utf8_tail(b"a\xc2"), 1);
    assert_eq!(utf8_tail(b"a\xc2\xb7"), 0);
    assert_eq!(utf8_tail(b"a\xe2\x86"), 2);
    assert_eq!(utf8_tail(b"a\xf0\x9f\x98"), 3);
    assert_eq!(utf8_tail(b"a\xf0\x9f\x98\x80"), 0);
    // A stray continuation byte is not held (vte replaces it).
    assert_eq!(utf8_tail(b"a\x80"), 0);
}

/// B411 part 2a: xterm's `translateToString(true)` keeps a written no-break space; only U+0020
/// is trimmed (Claude Code's prompt is `❯\u{a0}`).
#[test]
fn only_plain_spaces_are_trimmed_from_a_row() {
    let r = &screen(&model(20, 3, "\u{276F}\u{a0}  ".as_bytes()))[0];
    assert_eq!(r.text, "\u{276F}\u{a0}");
    let r = &screen(&model(20, 3, "a\u{2003}".as_bytes()))[0];
    assert_eq!(r.text, "a\u{2003}");
}

/// B411 part 2a: the model answers each query as the pane's hidden xterm.js 5.5 does.
#[test]
fn queries_are_answered_in_xterm_js_words() {
    let answers = |bytes: &str| model(40, 5, bytes.as_bytes()).take_answers();
    assert_eq!(answers("ab\x1b[6n"), vec!["\x1b[1;3R"]);
    assert_eq!(answers("\x1b[3;7H\x1b[6n"), vec!["\x1b[3;7R"]);
    assert_eq!(answers("\x1b[c\x1b[0c"), vec!["\x1b[?1;2c", "\x1b[?1;2c"]);
    assert_eq!(
        answers("\x1b[>c\x1b[>0c"),
        vec!["\x1b[>0;276;0c", "\x1b[>0;276;0c"]
    );
    assert_eq!(answers("\x1b[5n"), vec!["\x1b[0n"]);
    // Claude Code asks whether synchronized output is supported: xterm.js 5.5 does not know it.
    assert_eq!(answers("\x1b[?2026$p"), vec!["\x1b[?2026;0$y"]);
    assert_eq!(answers("\x1b[?2004h\x1b[?2004$p"), vec!["\x1b[?2004;1$y"]);
    assert_eq!(answers("\x1b[?1049$p"), vec!["\x1b[?1049;2$y"]);
    assert_eq!(answers("\x1b[?8$p\x1b[4$p"), vec!["\x1b[?8;3$y", "\x1b[4;2$y"]);
    // tmux asks for the colours: xterm.js' default theme, ST-terminated.
    assert_eq!(
        answers("\x1b]10;?\x1b\\\x1b]11;?\x07\x1b]4;1;?\x07"),
        vec![
            "\x1b]10;rgb:ffff/ffff/ffff\x1b\\",
            "\x1b]11;rgb:0000/0000/0000\x1b\\",
            "\x1b]4;1;rgb:cccc/0000/0000\x1b\\",
        ]
    );
    // What xterm.js 5.5 leaves unanswered: XTVERSION, the kitty keyboard, the window size.
    assert!(answers("\x1b[>0q\x1b[?u\x1b[18t\x1b[14t").is_empty());
}

#[test]
fn the_default_palette_is_the_xterm_js_one() {
    assert_eq!(xterm_default_colour(16), Some((0, 0, 0)));
    assert_eq!(xterm_default_colour(21), Some((0, 0, 0xff)));
    assert_eq!(xterm_default_colour(196), Some((0xff, 0, 0)));
    assert_eq!(xterm_default_colour(232), Some((8, 8, 8)));
    assert_eq!(xterm_default_colour(255), Some((238, 238, 238)));
    assert_eq!(xterm_default_colour(259), None);
}

/// B411 part 2a: the answers go to the sink after the model's lock is released - from a feed, and
/// from the pump's frame when a synchronized update holding a query timed out.
#[test]
fn answers_reach_the_sink_from_a_feed_and_from_a_timed_out_update() {
    let got = Arc::new(parking_lot::Mutex::new(Vec::<String>::new()));
    let g = Arc::clone(&got);
    let mut m = ScreenModel::new(20, 3);
    m.sink = Some(Arc::new(move |a: Vec<String>| g.lock().extend(a)));
    let model: Shared = Arc::new(parking_lot::Mutex::new(m));
    let s = "sink-test-alpha";
    assert!(guarded(s, &model, |m| m.feed(b"x\x1b[6n")));
    assert_eq!(*got.lock(), vec!["\x1b[1;2R"]);
    // Inside an update the query waits with the bytes (vte holds them) ...
    assert!(guarded(s, &model, |m| m.feed(b"\x1b[?2026hy\x1b[6n")));
    assert_eq!(got.lock().len(), 1);
    std::thread::sleep(Duration::from_millis(200));
    // ... and the pump's next look answers it, with the cursor after `y`.
    assert!(guarded(s, &model, |m| {
        m.frame();
    }));
    assert_eq!(*got.lock(), vec!["\x1b[1;2R", "\x1b[1;3R"]);
    // Without a sink the answers are drained and dropped, not kept.
    let shared: Shared = Arc::new(parking_lot::Mutex::new(ScreenModel::new(20, 3)));
    assert!(guarded(s, &shared, |m| m.feed(b"\x1b[c")));
    assert!(shared.lock().take_answers().is_empty());
}

/// B411 part 2a: Claude Code's queries with the model answering (`read`): the model's answers
/// through the ledger, the hidden xterm's dropped by `write_session`, the start-up responder off -
/// one answer per query reaches Claude Code, for every kind the captures ask (CPR, DA1, DA2,
/// DECRQM 2026, OSC 10 / 11; the tmux capture is tmux's own queries). Without the model (any other
/// mode, or after a panic) the start-up responder and the hidden xterm answer, still one each.
#[test]
fn each_query_gets_exactly_one_answer_from_one_side() {
    use crate::pty::{admitted_answers, webview_answer_dropped, QueryLedger};
    let count = |wire: &[u8], what: &[u8]| wire.windows(what.len()).filter(|w| *w == what).count();
    let captures = [
        "tests/fixtures/pty-raw/cc-boot-classic-2.1.281.bin",
        "../tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-direct.raw",
        "../tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-tmux.raw",
    ];
    for rel in captures {
        let bytes = read_capture(rel);
        // The question -> the answer xterm.js gives, and how often it was asked.
        let kinds: [(&[u8], &[u8], usize); 5] = [
            (b"\x1b[c", b"\x1b[?1;2c", count(&bytes, b"\x1b[c")),
            (b"\x1b[>c", b"\x1b[>0;276;0c", count(&bytes, b"\x1b[>c")),
            (b"\x1b[?2026$p", b"\x1b[?2026;0$y", count(&bytes, b"\x1b[?2026$p")),
            (
                b"\x1b]10;?",
                b"\x1b]10;rgb:ffff/ffff/ffff\x1b\\",
                count(&bytes, b"\x1b]10;?"),
            ),
            (
                b"\x1b]11;?",
                b"\x1b]11;rgb:0000/0000/0000\x1b\\",
                count(&bytes, b"\x1b]11;?"),
            ),
        ];
        let asked_cpr = count(&bytes, b"\x1b[6n");
        // What the hidden xterm.js answers: a CPR per `ESC[6n`, every other kind per question.
        let mut webview: Vec<Vec<u8>> = vec![b"\x1b[1;1R".to_vec(); asked_cpr];
        for (_, a, n) in &kinds {
            webview.extend(std::iter::repeat(a.to_vec()).take(*n));
        }
        for model_answers in [true, false] {
            let mut ledger = QueryLedger::default();
            ledger.observe_output(&bytes);
            let mut wire: Vec<u8> = Vec::new();
            if model_answers {
                let mut m = ScreenModel::new(61, 17);
                for chunk in bytes.chunks(997) {
                    m.feed(chunk);
                }
                std::thread::sleep(Duration::from_millis(160));
                m.frame(); // an update still open at the end lands (the pump's look)
                let answers = m.take_answers();
                for a in admitted_answers(&answers, Some(&mut ledger)) {
                    wire.extend_from_slice(a.as_bytes());
                }
            } else {
                // The start-up responder (`reader_replies`): one CPR and one DA for the stream.
                for r in crate::program_status::reader_replies(&bytes, 0, true, |r| ledger.admit_reply(r)) {
                    wire.extend_from_slice(r);
                }
            }
            for w in &webview {
                if !webview_answer_dropped(model_answers, w) && ledger.admit_reply(w) {
                    wire.extend_from_slice(w);
                }
            }
            let shown = String::from_utf8_lossy(&wire).to_string();
            let cprs = wire.iter().filter(|b| **b == b'R').count();
            assert_eq!(cprs, asked_cpr, "{rel} model={model_answers}: {shown:?}");
            for (q, a, n) in &kinds {
                assert_eq!(
                    count(&wire, a),
                    *n,
                    "{rel} model={model_answers} {:?}: {shown:?}",
                    String::from_utf8_lossy(q)
                );
            }
        }
    }
}

/// B411 part 2a review: xterm.js reports the column past the last one while a wrap is pending
/// (`;41R` at 40 columns), and the alt screen under DECRQM 47 / 1047.
#[test]
fn a_pending_wrap_and_the_alt_screen_are_answered_as_xterm_js_does() {
    let answers = |bytes: &[u8]| model(40, 5, bytes).take_answers();
    let full = "x".repeat(40);
    assert_eq!(answers(format!("{full}\x1b[6n").as_bytes()), vec!["\x1b[1;41R"]);
    assert_eq!(answers(format!("{full}y\x1b[6n").as_bytes()), vec!["\x1b[2;2R"]);
    assert_eq!(answers(format!("{full}\r\x1b[6n").as_bytes()), vec!["\x1b[1;1R"]);
    // The query split across two reads is still answered at its own place.
    let mut m = model(40, 5, format!("{full}\x1b[6").as_bytes());
    m.feed(b"nz\x1b[6n");
    assert_eq!(m.take_answers(), vec!["\x1b[1;41R", "\x1b[2;2R"]);
    assert_eq!(
        answers(b"\x1b[?47$p\x1b[?1047$p\x1b[?1049h\x1b[?47$p\x1b[?1047$p\x1b[?1049$p"),
        vec![
            "\x1b[?47;2$y",
            "\x1b[?1047;2$y",
            "\x1b[?47;1$y",
            "\x1b[?1047;1$y",
            "\x1b[?1049;1$y"
        ]
    );
}

#[test]
fn the_webview_answers_dropped_are_query_answers_only() {
    use crate::pty::{is_query_answer, webview_answer_dropped};
    for a in [
        &b"\x1b[12;80R"[..],
        b"\x1b[?1;2c",
        b"\x1b[>0;276;0c",
        b"\x1b[0n",
        b"\x1b[?2026;0$y",
        b"\x1b[4;2$y",
        b"\x1b]11;rgb:0000/0000/0000\x1b\\",
        b"\x1b]4;1;rgb:cccc/0000/0000\x1b\\",
    ] {
        assert!(is_query_answer(a), "{a:?}");
        assert!(webview_answer_dropped(true, a));
        assert!(!webview_answer_dropped(false, a));
    }
    // B411 review: DECXCPR and DECRPSS - the model has no handler for either, so the hidden
    // xterm's answer is the only one and passes. Mouse and focus reports always pass.
    for a in [
        &b"\x1b[?12;80R"[..],
        b"\x1bP1$r0m\x1b\\",
        b"\x1bP0$r\x1b\\",
        b"\x1b[<0;10;5M",
        b"\x1b[<0;10;5m",
        b"\x1b[I",
        b"\x1b[O",
        b"\x1b[M #!",
        b"x",
    ] {
        assert!(!is_query_answer(a), "{a:?}");
        assert!(!webview_answer_dropped(true, a), "{a:?}");
    }
    // ... and the model indeed stays silent on their questions.
    assert!(model(20, 3, b"\x1b[?6n\x1bP$qm\x1b\\").take_answers().is_empty());
}

/// B411 part 2a: the pane's status poll - a dropped channel, a panicked model, a reader that ended.
#[test]
fn the_status_tells_a_pane_when_to_fall_back() {
    let s = "status-test-gamma";
    let id = subscribe(s, Channel::<Frame>::new(|_| Ok(())));
    assert_eq!(status(s, id), "idle", "subscribed, no reader yet");
    assert_eq!(status(s, id + 1000), "dropped", "an unknown subscription");
    let model: Shared = Arc::new(parking_lot::Mutex::new(ScreenModel::new(20, 3)));
    registry().lock().insert(s.to_string(), Arc::clone(&model));
    assert_eq!(status(s, id), "live");
    assert!(!guarded(s, &model, |_| panic!("emulator bug")));
    assert_eq!(status(s, id), "broken");
    // A failed send drops the channel: that pane reads `dropped`.
    let dead_id = subscribe(
        s,
        Channel::<Frame>::new(|_| Err(tauri::Error::FailedToReceiveMessage)),
    );
    let f = ScreenModel::new(20, 3).frame().expect("a first frame");
    send_to_subscribers(s, &f);
    assert_eq!(status(s, dead_id), "dropped");
    unsubscribe(s, id);
    assert_eq!(status(s, id), "dropped");
    broken_sessions().lock().remove(s);
}

/// B411 part 2a: every committed frame fixture (`tests/fixtures/screen-frames/`) is what the model
/// builds today from its raw capture. A change to the model that moves a frame fails here until
/// the fixtures are rebuilt (`node scripts/screen-frame-fixtures.mjs`) and the differential test
/// (`src/lib/__tests__/screen-read.b411.test.ts`) passes on them again.
#[test]
fn committed_frame_fixtures_still_match_the_model() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/screen-frames");
    let mut checked = 0;
    for entry in std::fs::read_dir(&dir).expect("the frame fixtures") {
        let path = entry.expect("entry").path();
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        if !name.ends_with(".frames.json") {
            continue;
        }
        let fx: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).expect("read")).expect("json");
        let bytes = read_capture(&format!("../{}", fx["source"].as_str().expect("source")));
        let n = |k: &str| fx[k].as_u64().unwrap_or_else(|| panic!("{name}: {k}"));
        let resizes: Vec<(usize, u16, u16)> = fx["resizes"]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|r| {
                        let v = |k: &str| r[k].as_u64().expect("resize field");
                        (v("at") as usize, v("cols") as u16, v("rows") as u16)
                    })
                    .collect()
            })
            .unwrap_or_default();
        let now = replay(
            &bytes,
            n("cols") as u16,
            n("rows") as u16,
            n("chunk") as usize,
            &resizes,
        );
        let now = serde_json::to_value(&now).expect("serialise");
        let (now, committed) = (now.as_array().unwrap(), fx["frames"].as_array().expect("frames"));
        assert_eq!(now.len(), committed.len(), "{name}: frame count");
        for (k, (a, b)) in now.iter().zip(committed).enumerate() {
            assert_eq!(
                a, b,
                "{name}: frame {k} is not the model's (rebuild the fixtures)"
            );
        }
        checked += 1;
    }
    assert!(checked >= 9, "only {checked} fixtures");
}
