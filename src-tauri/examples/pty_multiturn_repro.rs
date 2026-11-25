//! T616 repro/validation harness — multi-turn PTY + send-during-thinking + live-activity.
//!   cargo run --example pty_multiturn_repro -- [<claude_path>]
//!
//! Faithful to the app: writes `prompt + \r` back-to-back (write_session), mirrors
//! spawn_session_pty's responder (DSR/DA + trust auto-confirm), and — crucially — maintains
//! the SAME 8KB ANSI-stripped accumulator and runs the SAME `claude_launcher_lib::pty_transcript
//! ::extract_activity` every 250ms, logging `[ACTIVITY]` exactly as the app would emit it. So
//! this validates the BUG#2 fix on REAL spinner frames (clean single-frame, not a multiplied
//! blob). Empty temp cwd = minimal context + NO project BOOT side-effects. Sends prompt #1
//! (induces a thinking phase) then prompt #2 DURING thinking to exercise send-while-busy.

use claude_launcher_lib::pty_transcript::{extract_activity, strip_ansi};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn sanitize(abs: &str) -> String {
    abs.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect()
}

fn jsonl_len(p: &std::path::Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

/// Readable-escape an ESC control sequence for logging.
fn esc_readable(s: &str) -> String {
    let mut o = String::new();
    for c in s.chars() {
        if c == '\x1b' {
            o.push_str("\\e");
        } else if (c as u32) < 0x20 || c == '\x7f' {
            o.push_str(&format!("\\x{:02x}", c as u32));
        } else {
            o.push(c);
        }
    }
    o
}

/// Extract ESC-initiated control sequences (CSI / OSC / DCS / 2-char) from raw PTY bytes.
fn esc_sequences(s: &str) -> Vec<String> {
    let ch: Vec<char> = s.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < ch.len() {
        if ch[i] == '\x1b' {
            let start = i;
            i += 1;
            match ch.get(i) {
                Some('[') => {
                    i += 1;
                    while i < ch.len() && !('\x40'..='\x7e').contains(&ch[i]) {
                        i += 1;
                    }
                    if i < ch.len() {
                        i += 1;
                    }
                }
                Some(']') | Some('P') => {
                    i += 1;
                    while i < ch.len() && ch[i] != '\x07' && ch[i] != '\x1b' {
                        i += 1;
                    }
                    if i < ch.len() && ch[i] == '\x07' {
                        i += 1;
                    }
                }
                Some(_) => i += 1,
                None => {}
            }
            out.push(ch[start..i].iter().collect());
        } else {
            i += 1;
        }
    }
    out
}

fn send_prompt(writer: &Arc<Mutex<Box<dyn Write + Send>>>, text: &str) {
    {
        let mut w = writer.lock().unwrap();
        w.write_all(text.as_bytes()).unwrap();
        w.flush().unwrap();
    }
    // Let the TUI ingest the (possibly long) prompt before Enter — a fast text+\r burst can
    // make the TUI treat \r as a newline instead of submit (observed: long AUQ prompt didn't submit).
    std::thread::sleep(Duration::from_millis(400));
    {
        let mut w = writer.lock().unwrap();
        w.write_all(b"\r").unwrap();
        w.flush().unwrap();
    }
}

fn main() {
    let claude = std::env::args().nth(1).unwrap_or_else(|| "claude".to_string());
    let cwd_dir = std::env::temp_dir().join(format!("t616-repro-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&cwd_dir).unwrap();
    let cwd = cwd_dir.to_string_lossy().to_string();
    let uuid = uuid::Uuid::new_v4().to_string();
    let start = Instant::now();
    eprintln!("[repro] claude={claude}");
    eprintln!("[repro] cwd={cwd} (empty temp = minimal context, no BOOT)");
    eprintln!("[repro] uuid={uuid}");

    let pty = native_pty_system();
    let pair = pty
        .openpty(PtySize {
            rows: 50,
            cols: 200,
            pixel_width: 0,
            pixel_height: 0,
        })
        .expect("openpty");

    let mut cmd = CommandBuilder::new(&claude);
    cmd.arg("--session-id");
    cmd.arg(&uuid);
    cmd.arg("--dangerously-skip-permissions");
    cmd.cwd(&cwd);
    for (k, v) in std::env::vars() {
        cmd.env(k, v);
    }
    cmd.env("CLAUDE_LAUNCHER_SESSION", "1");
    // T616 BUG#3 experiment: advertise a capable terminal — hypothesis is claude throttles
    // its spinner animation when TERM is unset/"dumb", so live frames arrive chunkily.
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");

    let mut child = pair.slave.spawn_command(cmd).expect("spawn claude under pty");
    drop(pair.slave);
    let master = pair.master;
    let writer: Arc<Mutex<Box<dyn Write + Send>>> =
        Arc::new(Mutex::new(master.take_writer().expect("take_writer")));
    let mut reader = master.try_clone_reader().expect("try_clone_reader");

    let ready = Arc::new(AtomicBool::new(false));
    let writer_r = Arc::clone(&writer);
    let ready_r = Arc::clone(&ready);
    // Reader mirrors the app's responder AND its activity pipeline (8KB acc + 250ms
    // extract_activity), logging `[ACTIVITY]` = exactly what the UI would receive.
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut acc = String::new();
        let mut seen_esc: HashSet<String> = HashSet::new();
        let mut trusted = false;
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut last_activity = String::new();
        let mut last_screen = Instant::now();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let raw = String::from_utf8_lossy(&buf[..n]);
                    // T616 deep-dive: log distinct query-relevant ESC sequences claude sends
                    // (skip SGR + cursor/erase/scroll noise) — to see which the minimal
                    // responder leaves unanswered (→ claude falls back to low-FPS render).
                    for seq in esc_sequences(&raw) {
                        let last = seq.chars().last().unwrap_or(' ');
                        let is_csi = seq.starts_with('\u{1b}') && seq.chars().nth(1) == Some('[');
                        if is_csi
                            && matches!(
                                last,
                                'm' | 'H'
                                    | 'f'
                                    | 'A'
                                    | 'B'
                                    | 'C'
                                    | 'D'
                                    | 'E'
                                    | 'F'
                                    | 'G'
                                    | 'J'
                                    | 'K'
                                    | 'S'
                                    | 'T'
                                    | 'd'
                                    | '`'
                            )
                        {
                            continue;
                        }
                        if seen_esc.insert(seq.clone()) && seen_esc.len() <= 60 {
                            eprintln!(
                                "[+{:5.1}s ESC] {}",
                                start.elapsed().as_secs_f32(),
                                esc_readable(&seq)
                            );
                        }
                    }
                    if let Ok(mut w) = writer_r.lock() {
                        if raw.contains("\x1b[6n") {
                            let _ = w.write_all(b"\x1b[1;1R");
                            let _ = w.flush();
                        }
                        if raw.contains("\x1b[c") || raw.contains("\x1b[0c") {
                            let _ = w.write_all(b"\x1b[?1;2c");
                            let _ = w.flush();
                        }
                        // T616 experiment: answer XTVERSION (`\e[>q`/`\e[>0q`) as a capable
                        // terminal (DCS > | name ST) — hypothesis: unanswered → claude
                        // throttles on-screen redraw.
                        if raw.contains("\x1b[>q") || raw.contains("\x1b[>0q") {
                            let _ = w.write_all(b"\x1bP>|xterm(256)\x1b\\");
                            let _ = w.flush();
                        }
                        // Secondary DA (DA2) `\e[>c` → respond as VT220-class (62;..;0c).
                        if raw.contains("\x1b[>c") || raw.contains("\x1b[>0c") {
                            let _ = w.write_all(b"\x1b[>0;276;0c");
                            let _ = w.flush();
                        }
                    }
                    // Same bounded ANSI-stripped accumulator as spawn_session_pty.
                    acc.push_str(&strip_ansi(&raw));
                    if acc.len() > 8192 {
                        let mut i = acc.len() - 8192;
                        while i < acc.len() && !acc.is_char_boundary(i) {
                            i += 1;
                        }
                        acc.drain(..i);
                    }
                    if !trusted && start.elapsed().as_secs_f32() < 10.0 && acc.contains("trust this folder") {
                        trusted = true;
                        std::thread::sleep(Duration::from_millis(300));
                        if let Ok(mut w) = writer_r.lock() {
                            let _ = w.write_all(b"\r");
                            let _ = w.flush();
                        }
                        eprintln!(
                            "[+{:5.1}s] (responder auto-confirmed trust)",
                            start.elapsed().as_secs_f32()
                        );
                    }
                    if !ready_r.load(Ordering::Relaxed)
                        && (acc.contains("bypass permissions")
                            || acc.contains("for agents")
                            || acc.contains("for shortcuts"))
                    {
                        ready_r.store(true, Ordering::Relaxed);
                        eprintln!("[+{:5.1}s] (input box READY)", start.elapsed().as_secs_f32());
                    }
                    // Measure fast (50ms) to see claude's TRUE live-update cadence over PTY.
                    if last_emit.elapsed() >= Duration::from_millis(50) {
                        if let Some(act) = extract_activity(&acc) {
                            if act != last_activity {
                                last_activity = act.clone();
                                eprintln!(
                                    "[+{:5.1}s ACTIVITY] len={} :: {}",
                                    start.elapsed().as_secs_f32(),
                                    act.chars().count(),
                                    act
                                );
                                last_emit = Instant::now();
                            }
                        }
                    }
                    // T616 BUG#4 capture: dump the rendered screen tail (the AUQ menu) every 3s.
                    if last_screen.elapsed() >= Duration::from_secs(3) {
                        last_screen = Instant::now();
                        let collapsed: String = acc.split_whitespace().collect::<Vec<_>>().join(" ");
                        let n = collapsed.chars().count();
                        let tail: String = collapsed.chars().skip(n.saturating_sub(420)).collect();
                        eprintln!("[+{:5.1}s SCREEN] …{}", start.elapsed().as_secs_f32(), tail);
                    }
                }
            }
        }
    });

    let home = dirs::home_dir().expect("home");
    let jsonl = home
        .join(".claude")
        .join("projects")
        .join(sanitize(&cwd))
        .join(format!("{uuid}.jsonl"));

    // Wait for the input box to be ready (not a fixed sleep).
    {
        let t = Instant::now();
        while !ready.load(Ordering::Relaxed) && t.elapsed().as_secs_f32() < 30.0 {
            std::thread::sleep(Duration::from_millis(200));
        }
        eprintln!(
            "[+{:5.1}s] input-ready={} — settling 2s",
            start.elapsed().as_secs_f32(),
            ready.load(Ordering::Relaxed)
        );
        std::thread::sleep(Duration::from_secs(2));
    }

    // T616 BUG#4 capture: force claude to use AskUserQuestion → does it write the tool_use to
    // the TRANSCRIPT (existing detector works) or only render a TUI menu (need a buffer parser)?
    eprintln!("\n[repro] ===== PROMPT (force AskUserQuestion) =====");
    send_prompt(&writer, "Use the AskUserQuestion tool to ask me ONE multiple-choice question: 'Pick a color' with options Red, Green, Blue. Use the tool — do NOT answer in plain text.");

    eprintln!("[repro] watching 65s (claude renders the AUQ menu + waits)...");
    let t2 = Instant::now();
    let mut last = jsonl_len(&jsonl);
    while t2.elapsed().as_secs_f32() < 65.0 {
        std::thread::sleep(Duration::from_millis(500));
        let now = jsonl_len(&jsonl);
        if now > last {
            eprintln!(
                "[+{:5.1}s JSONL] grew {} -> {} bytes",
                start.elapsed().as_secs_f32(),
                last,
                now
            );
            last = now;
        }
    }

    eprintln!("\n[repro] ============ AUQ CAPTURE VERDICT ============");
    if let Ok(content) = std::fs::read_to_string(&jsonl) {
        // Precise: a real AUQ tool_use block has `"name":"AskUserQuestion"` (NOT just the string
        // anywhere — my prompt text also contains "AskUserQuestion").
        let tooluse: Vec<&str> = content
            .lines()
            .filter(|l| {
                l.contains("\"name\":\"AskUserQuestion\"") || l.contains("\"name\": \"AskUserQuestion\"")
            })
            .collect();
        let assistant_tool = content
            .lines()
            .filter(|l| l.contains("\"type\":\"assistant\"") && l.contains("\"tool_use\""))
            .count();
        eprintln!("[repro] assistant tool_use lines: {assistant_tool}");
        eprintln!("[repro] AskUserQuestion TOOL_USE lines: {}", tooluse.len());
        for l in tooluse.iter().take(2) {
            eprintln!("  AUQ-TOOLUSE: {}", l.chars().take(600).collect::<String>());
        }
        eprintln!(
            "[repro] ⇒ {}",
            if tooluse.is_empty() {
                "AUQ tool_use NOT in transcript → interactive claude renders a TUI-menu only → BUFFER PARSER needed (M3)."
            } else {
                "AUQ tool_use IS in transcript → existing detect_and_emit_ask_user_question fires → machinery works for PTY (small fix)."
            }
        );
    }
    eprintln!("[repro] final jsonl: {} bytes", jsonl_len(&jsonl));
    eprintln!("[repro] transcript kept at: {jsonl:?}");
    let _ = child.kill();
    // NOTE: transcript intentionally NOT deleted — inspect it for the AUQ tool_use shape.
}
