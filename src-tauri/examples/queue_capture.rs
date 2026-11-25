//! T1875 (s851) - capture Claude Code's own mid-turn queue on a real PTY, and what its
//! "ctrl+x ctrl+s to send now" does.
//!   cargo run --example queue_capture -- <out_dir> [<claude_path>] [sendnow|edit]
//!
//! One live `claude --model haiku` in an empty temp dir on a 200x50 PTY (the launcher's grid):
//!   1. a turn that runs a slow Bash command (`sleep 20`), so there is a turn to queue behind;
//!   2. a second message typed + Enter while that command runs -> Claude Code queues it;
//!   3. a few seconds later ctrl+x ctrl+s (0x18 0x13), Claude Code's "send now";
//!   4. wait for the turn to end.
//!
//! Writes `<out_dir>/raw.bin` (every byte the PTY produced), `<out_dir>/index.tsv` (ms offset of
//! each read -> byte offset, plus MARK rows for each step) and copies the session transcript to
//! `<out_dir>/transcript.jsonl`, whose `queue-operation` rows say what send-now did. Spends two
//! short Haiku turns.

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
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
    let out_dir = std::path::PathBuf::from(std::env::args().nth(1).expect("out_dir"));
    let claude = std::env::args().nth(2).unwrap_or_else(|| "claude".to_string());
    // `sendnow` (default): ctrl+x ctrl+s on the queued message. `edit`: Up, then Ctrl+U.
    let mode = std::env::args().nth(3).unwrap_or_else(|| "sendnow".to_string());
    std::fs::create_dir_all(&out_dir).unwrap();
    let cwd_dir = std::env::temp_dir().join(format!("t1875-queue-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&cwd_dir).unwrap();
    let cwd = cwd_dir.to_string_lossy().to_string();
    let uuid = uuid::Uuid::new_v4().to_string();
    let start = Instant::now();

    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 50,
            cols: 200,
            pixel_width: 0,
            pixel_height: 0,
        })
        .expect("openpty");
    let mut cmd = CommandBuilder::new(&claude);
    for a in [
        "--session-id",
        &uuid,
        "--model",
        "haiku",
        "--dangerously-skip-permissions",
    ] {
        cmd.arg(a);
    }
    cmd.cwd(&cwd);
    // The launcher's own scrub: a child that inherits CC's nesting markers writes no transcript.
    for (k, v) in std::env::vars() {
        if k != "CLAUDECODE" && !k.starts_with("CLAUDE_CODE_") {
            cmd.env(k, v);
        }
    }
    for k in [
        "CLAUDECODE",
        "CLAUDE_CODE_CHILD_SESSION",
        "CLAUDE_CODE_SESSION_ID",
        "CLAUDE_CODE_ENTRYPOINT",
    ] {
        cmd.env_remove(k);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    let mut child = pair.slave.spawn_command(cmd).expect("spawn claude");
    drop(pair.slave);
    let writer: Arc<Mutex<Box<dyn Write + Send>>> =
        Arc::new(Mutex::new(pair.master.take_writer().expect("writer")));
    let mut reader = pair.master.try_clone_reader().expect("reader");

    let raw = Arc::new(Mutex::new(
        std::fs::File::create(out_dir.join("raw.bin")).unwrap(),
    ));
    let index = Arc::new(Mutex::new(
        std::fs::File::create(out_dir.join("index.tsv")).unwrap(),
    ));
    let offset = Arc::new(AtomicUsize::new(0));
    let screen = Arc::new(Mutex::new(String::new()));
    let ready = Arc::new(AtomicBool::new(false));
    {
        let (writer, raw, index, offset, screen, ready) = (
            Arc::clone(&writer),
            Arc::clone(&raw),
            Arc::clone(&index),
            Arc::clone(&offset),
            Arc::clone(&screen),
            Arc::clone(&ready),
        );
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            let mut trusted = false;
            loop {
                let n = match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                raw.lock().unwrap().write_all(&buf[..n]).unwrap();
                let at = offset.fetch_add(n, Ordering::SeqCst) + n;
                writeln!(index.lock().unwrap(), "{}\t{}", start.elapsed().as_millis(), at).unwrap();
                let text = String::from_utf8_lossy(&buf[..n]).to_string();
                {
                    let mut w = writer.lock().unwrap();
                    if text.contains("\x1b[6n") {
                        let _ = w.write_all(b"\x1b[1;1R");
                    }
                    if text.contains("\x1b[c") || text.contains("\x1b[0c") {
                        let _ = w.write_all(b"\x1b[?1;2c");
                    }
                    let _ = w.flush();
                }
                let stripped = claude_launcher_lib::pty_transcript::strip_ansi(&text);
                let mut s = screen.lock().unwrap();
                s.push_str(&stripped);
                if s.len() > 16384 {
                    let mut i = s.len() - 16384;
                    while !s.is_char_boundary(i) {
                        i += 1;
                    }
                    s.drain(..i);
                }
                if !trusted && s.contains("trust this folder") {
                    trusted = true;
                    std::thread::sleep(Duration::from_millis(300));
                    let _ = writer.lock().unwrap().write_all(b"\r");
                }
                if s.contains("for shortcuts") || s.contains("bypass permissions") {
                    ready.store(true, Ordering::Relaxed);
                }
            }
        });
    }
    let mark = |what: &str| {
        let line = format!(
            "MARK\t{}\t{}\t{}",
            start.elapsed().as_millis(),
            offset.load(Ordering::SeqCst),
            what
        );
        eprintln!("{line}");
        writeln!(index.lock().unwrap(), "{line}").unwrap();
    };
    let type_and_enter = |text: &str| {
        {
            let mut w = writer.lock().unwrap();
            w.write_all(text.as_bytes()).unwrap();
            w.flush().unwrap();
        }
        std::thread::sleep(Duration::from_millis(400));
        let mut w = writer.lock().unwrap();
        w.write_all(b"\r").unwrap();
        w.flush().unwrap();
    };
    let wait_for = |needle: &str, secs: u64| -> bool {
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(secs) {
            if screen.lock().unwrap().contains(needle) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        false
    };

    let t = Instant::now();
    while !ready.load(Ordering::Relaxed) && t.elapsed() < Duration::from_secs(40) {
        std::thread::sleep(Duration::from_millis(200));
    }
    std::thread::sleep(Duration::from_secs(2));
    mark("ready");
    type_and_enter("Use the Bash tool to run exactly this command: sleep 20 && echo slept. Then reply with the single word done.");
    mark("turn-1 sent");
    let running = wait_for("sleep 20", 30);
    mark(&format!("bash visible={running}"));
    std::thread::sleep(Duration::from_secs(3));
    type_and_enter("Also tell me what 2+2 is.");
    mark("mid-turn message sent");
    let queued = wait_for("queued", 8) || wait_for("to send now", 2);
    mark(&format!("queued hint visible={queued}"));
    std::thread::sleep(Duration::from_secs(2));
    mark("queued frame");
    let key = |bytes: &[u8]| {
        let mut w = writer.lock().unwrap();
        w.write_all(bytes).unwrap();
        w.flush().unwrap();
    };
    if mode == "edit" {
        // "Press up to edit queued messages": Up pulls the queue back into the input line; then
        // Ctrl+U (line kill) - does it empty the input without interrupting the turn?
        key(b"\x1b[A");
        mark("up sent");
        std::thread::sleep(Duration::from_secs(2));
        mark("2 s after up");
        key(b"\x15");
        mark("ctrl+u sent");
        std::thread::sleep(Duration::from_secs(2));
        mark("2 s after ctrl+u");
    } else {
        key(b"\x18");
        std::thread::sleep(Duration::from_millis(120));
        key(b"\x13");
        mark("ctrl+x ctrl+s sent");
        std::thread::sleep(Duration::from_secs(4));
        mark("4 s after send-now");
    }
    std::thread::sleep(Duration::from_secs(30));
    mark("end");

    let jsonl = dirs::home_dir()
        .expect("home")
        .join(".claude")
        .join("projects")
        .join(sanitize(&cwd))
        .join(format!("{uuid}.jsonl"));
    let _ = std::fs::copy(&jsonl, out_dir.join("transcript.jsonl"));
    let _ = child.kill();
    let _ = std::fs::remove_dir_all(&cwd_dir);
    eprintln!("transcript: {jsonl:?}");
}
