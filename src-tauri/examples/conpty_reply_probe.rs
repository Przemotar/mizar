//! Stray-`C` probe (s849): what does the child behind the ConPTY actually READ when the terminal
//! replies to the ConPTY's start-up queries (`ESC[6n` cursor position, `ESC[c` device attributes)
//! in a given order and with a given gap between the replies?
//!
//!   cargo run --release --example conpty_reply_probe -- <out-prefix>
//!
//! Spawns a raw-mode Node reader through `portable-pty` (the launcher's path), answers the
//! start-up queries the way the launcher's hidden xterm.js does, and records the bytes the child
//! received. Put `conpty.dll` + `x64/OpenConsole.exe` next to the example binary for the sidecar
//! ConPTY; without them it is the system ConPTY.

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::io::{Read, Write};
use std::time::Duration;

const READER: &str = "process.stdin.setRawMode(true);process.stdin.resume();\
const fs=require('fs');const out=process.env.PROBE_OUT;fs.writeFileSync(out,'');\
process.stdin.on('data',d=>fs.appendFileSync(out,JSON.stringify(d.toString('latin1'))+'\\n'));\
setInterval(()=>{},1000);";

const CPR: &[u8] = b"\x1b[1;1R";
const DA1: &[u8] = b"\x1b[?1;2c";
const FOCUS_OUT: &[u8] = b"\x1b[O";

fn main() {
    let out = std::env::args()
        .nth(1)
        .expect("usage: conpty_reply_probe <out-prefix>");
    let only = std::env::args().nth(2);
    // (name, replies in order, gap between replies ms, delay before the first reply ms)
    let cases: Vec<(&str, Vec<&[u8]>, u64, u64)> = vec![
        // One answer per question, in the order asked: clean (measured s849, both ConPTYs).
        ("cpr_da1", vec![CPR, DA1], 0, 0),
        ("cpr_da1_focus_gap30", vec![CPR, DA1, FOCUS_OUT], 30, 0),
        ("late1000_cpr_da1", vec![CPR, DA1], 0, 1000),
        // Out of order: the child reads `ESC[[C` (sidecar ConPTY).
        ("da1_cpr", vec![DA1, CPR], 0, 0),
        // Both of the launcher's responders answering (the start-up responder, then xterm.js):
        // the second cursor-position answer reaches the child as F3 = `ESC[[C` on both ConPTYs.
        ("twice_cpr_da1_cpr_da1", vec![CPR, DA1, CPR, DA1], 0, 0),
        ("twice_cpr_da1_cpr_da1_gap30", vec![CPR, DA1, CPR, DA1], 30, 0),
    ];
    let mut summary = Vec::new();
    for (name, writes, gap, late) in cases {
        if only.as_deref().is_some_and(|o| !name.contains(o)) {
            continue;
        }
        let file = format!("{out}-{name}.txt");
        let pty = native_pty_system()
            .openpty(PtySize {
                rows: 50,
                cols: 200,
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
        let mut child = pty.slave.spawn_command(cmd).expect("spawn node");
        // Answer once the ConPTY has asked both questions, like the launcher's xterm.js does.
        let mut asked = Vec::new();
        while !asked.windows(3).any(|w| w == b"\x1b[c") {
            match rx.recv_timeout(Duration::from_secs(5)) {
                Ok(chunk) => asked.extend_from_slice(&chunk),
                Err(_) => break,
            }
        }
        std::thread::sleep(Duration::from_millis(late));
        for w in &writes {
            writer.write_all(w).unwrap();
            writer.flush().unwrap();
            std::thread::sleep(Duration::from_millis(gap));
        }
        // A control keystroke once the child is surely reading: proves the file is live.
        std::thread::sleep(Duration::from_millis(2000));
        writer.write_all(b"x").unwrap();
        writer.flush().unwrap();
        std::thread::sleep(Duration::from_millis(800));
        let got = std::fs::read_to_string(&file).unwrap_or_default();
        let _ = child.kill();
        drop(writer);
        std::thread::sleep(Duration::from_millis(300));
        let line = format!(
            "{name}: conpty asked {:?} -> child read [{}]",
            String::from_utf8_lossy(&asked[..asked.len().min(24)]),
            got.trim().replace('\n', " | ")
        );
        println!("{line}");
        summary.push(line);
    }
    std::fs::write(format!("{out}-summary.txt"), summary.join("\n")).unwrap();
}
