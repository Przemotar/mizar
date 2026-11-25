//! T611 make-or-break spike — run:
//!   cargo run --example pty_claude_spike -- <abs_cwd> [<claude_path>]
//!
//! Spawns interactive `claude` (NO -p) under a portable-pty PTY, types ONE
//! trivial prompt + Enter, then watches whether the transcript JSONL gets
//! written. Prints a verdict. Validates the core off-`-p` mechanism BEFORE any
//! Tauri integration. Costs ~1 tiny model call (empty cwd = minimal context).
//!
//! Lifetime lesson (auth.rs:107): the PTY `master` MUST stay alive for the
//! session — dropping it closes the PTY (STATUS_DLL_INIT_FAILED on Windows).

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::io::{Read, Write};
use std::path::PathBuf;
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

fn main() {
    let cwd = std::env::args()
        .nth(1)
        .expect("usage: -- <abs_cwd> [<claude_path>]");
    let claude = std::env::args().nth(2).unwrap_or_else(|| "claude".to_string());
    let uuid = uuid::Uuid::new_v4().to_string();
    eprintln!("[spike] claude={claude} cwd={cwd} uuid={uuid}");

    let pty = native_pty_system();
    let pair = pty
        .openpty(PtySize {
            rows: 50,
            cols: 160,
            pixel_width: 0,
            pixel_height: 0,
        })
        .expect("openpty");

    let mut cmd = CommandBuilder::new(&claude);
    cmd.arg("--session-id");
    cmd.arg(&uuid);
    cmd.arg("--dangerously-skip-permissions"); // spike: skip TUI trust dialog
    cmd.cwd(&cwd);
    for (k, v) in std::env::vars() {
        cmd.env(k, v);
    }
    cmd.env("CLAUDE_LAUNCHER_SESSION", "1");

    let mut child = pair.slave.spawn_command(cmd).expect("spawn claude under pty");
    drop(pair.slave);

    // Keep master alive for the whole run (lifetime lesson).
    let master = pair.master;
    let writer = Arc::new(Mutex::new(master.take_writer().expect("take_writer")));
    let mut reader = master.try_clone_reader().expect("try_clone_reader");

    // Event-driven reader: stream PTY output to our stdout, act as a minimal
    // terminal (answer ANSI init queries), and drive the TUI:
    //   ESC[6n (DSR cursor)        -> ESC[1;1R
    //   ESC[c / ESC[0c (Primary DA)-> ESC[?1;2c
    //   "trust this folder" prompt -> Enter (confirm "Yes, I trust")
    //   main input ready (footer)  -> type prompt + Enter (once)
    let writer_reader = Arc::clone(&writer);
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let s = String::from_utf8_lossy(&buf[..n]);
                    print!("{s}");
                    let _ = std::io::stdout().flush();
                    // Minimal-terminal: answer ANSI init queries (matched on raw bytes —
                    // ESC sequences are reliably contiguous, unlike rendered TUI text).
                    if let Ok(mut w) = writer_reader.lock() {
                        if s.contains("\x1b[6n") {
                            let _ = w.write_all(b"\x1b[1;1R");
                            let _ = w.flush();
                        }
                        if s.contains("\x1b[c") || s.contains("\x1b[0c") {
                            let _ = w.write_all(b"\x1b[?1;2c");
                            let _ = w.flush();
                        }
                    }
                }
            }
        }
    });

    // Time-based drive: early Enter clears a trust dialog if present (harmless at an
    // empty input). NOTE: sending "<n>\r" here instead selects menu option n — that's
    // how the AskUserQuestion keystroke-nav was validated (number-key menu selection).
    std::thread::sleep(Duration::from_secs(3));
    {
        let mut w = writer.lock().unwrap();
        let _ = w.write_all(b"\r");
        let _ = w.flush();
    }
    std::thread::sleep(Duration::from_secs(4));
    eprintln!("\n[spike] >>> typing prompt + Enter");
    {
        let mut w = writer.lock().unwrap();
        w.write_all("Hello".as_bytes()).expect("write prompt");
        w.flush().expect("flush prompt");
    }
    std::thread::sleep(Duration::from_millis(500));
    {
        let mut w = writer.lock().unwrap();
        w.write_all(b"\r").expect("write enter");
        w.flush().expect("flush enter");
    }

    // Watch the transcript JSONL appear + grow.
    let home = dirs::home_dir().expect("home");
    let jsonl = home
        .join(".claude")
        .join("projects")
        .join(sanitize(&cwd))
        .join(format!("{uuid}.jsonl"));
    eprintln!("[spike] watching {jsonl:?}");

    let start = Instant::now();
    let mut last_len = 0u64;
    while start.elapsed() < Duration::from_secs(60) {
        if let Ok(meta) = std::fs::metadata(&jsonl) {
            let len = meta.len();
            if len != last_len {
                eprintln!(
                    "[spike] JSONL grew: {len} bytes @ +{:.1}s",
                    start.elapsed().as_secs_f32()
                );
                last_len = len;
            }
        }
        std::thread::sleep(Duration::from_millis(300));
    }

    eprintln!(
        "\n[spike] VERDICT: jsonl_exists={} final_bytes={}",
        jsonl.exists(),
        last_len
    );
    // Dump last lines of the transcript so we can see if the prompt + reply landed.
    if let Ok(content) = std::fs::read_to_string(&jsonl) {
        eprintln!("[spike] --- transcript tail (last 8 lines) ---");
        let lines: Vec<&str> = content.lines().collect();
        for l in lines.iter().rev().take(8).rev() {
            let short: String = l.chars().take(220).collect();
            eprintln!("  {short}");
        }
    }
    let _ = child.kill();
    let _ = PathBuf::from(&cwd); // silence unused on some platforms
}
