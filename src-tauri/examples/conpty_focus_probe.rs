//! B537 probe: do the terminal's focus reports (`ESC[I` focus in, `ESC[O` focus out) reach a child
//! behind the ConPTY that asked for them (`ESC[?1004h`, as Claude Code does at start, together with
//! `ESC[?9001h`)? Claude Code schedules its recap only while its terminal reads "blurred" and learns
//! that from these two sequences (2.1.327: handleTerminalFocus).
//!
//!   cargo run --example conpty_focus_probe -- <out-prefix>
//!
//! Spawns a raw-mode Node reader through `portable-pty` (the launcher's path), lets it switch the
//! modes on, writes the focus reports and a plain key, and records the bytes the child received.
//! Put `conpty.dll` + `x64/OpenConsole.exe` next to the example binary for the sidecar ConPTY;
//! without them it is the system ConPTY.

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::io::{Read, Write};
use std::time::Duration;

const READER: &str = "process.stdin.setRawMode(true);process.stdin.resume();\
const fs=require('fs');const out=process.env.PROBE_OUT;fs.writeFileSync(out,'');\
process.stdout.write(process.env.PROBE_MODES);\
process.stdin.on('data',d=>fs.appendFileSync(out,JSON.stringify(d.toString('latin1'))+'\\n'));\
setInterval(()=>{},1000);";

fn main() {
    let out = std::env::args()
        .nth(1)
        .expect("usage: conpty_focus_probe <out-prefix>");
    let cases: Vec<(&str, &str)> = vec![
        ("modes_1004", "\x1b[?1004h"),
        ("modes_1004_9001", "\x1b[?1004h\x1b[?9001h"),
    ];
    for (name, modes) in cases {
        let file = format!("{out}-{name}.txt");
        let pty = native_pty_system()
            .openpty(PtySize {
                rows: 30,
                cols: 120,
                pixel_width: 0,
                pixel_height: 0,
            })
            .expect("openpty");
        let mut reader = pty.master.try_clone_reader().expect("reader");
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        let mut writer = pty.master.take_writer().expect("writer");
        let mut cmd = CommandBuilder::new("node");
        cmd.args(["-e", READER]);
        cmd.env("PROBE_OUT", &file);
        cmd.env("PROBE_MODES", modes);
        let mut child = pty.slave.spawn_command(cmd).expect("spawn node");
        // answer the ConPTY's start-up questions once, as the launcher does
        let mut seen = Vec::new();
        while !seen.windows(3).any(|w| w == b"\x1b[c") {
            match rx.recv_timeout(Duration::from_secs(5)) {
                Ok(c) => seen.extend_from_slice(&c),
                Err(_) => break,
            }
        }
        writer.write_all(b"\x1b[1;1R\x1b[?1;2c").unwrap();
        writer.flush().unwrap();
        // let the child switch its modes on (they pass through the ConPTY to us)
        std::thread::sleep(Duration::from_millis(1500));
        while let Ok(c) = rx.try_recv() {
            seen.extend_from_slice(&c);
        }
        for w in [&b"\x1b[I"[..], b"\x1b[O", b"\x1b[I", b"x"] {
            writer.write_all(w).unwrap();
            writer.flush().unwrap();
            std::thread::sleep(Duration::from_millis(400));
        }
        std::thread::sleep(Duration::from_millis(800));
        let got = std::fs::read_to_string(&file).unwrap_or_default();
        let _ = child.kill();
        drop(writer);
        let modes_seen = String::from_utf8_lossy(&seen);
        println!(
            "{name}: modes echoed to the terminal: 1004h={} 9001h={} -> child read [{}]",
            modes_seen.contains("\x1b[?1004h"),
            modes_seen.contains("\x1b[?9001h"),
            got.trim().replace('\n', " | ")
        );
    }
}
