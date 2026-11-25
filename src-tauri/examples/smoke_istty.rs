//! T618 — isTTY smoke test: empirically verify that the launcher's portable-pty spawn path
//! produces a REAL TTY surface (not a fake pipe) for the spawned process.
//!
//!   cargo run --example smoke_istty -- [<node_path>]
//!
//! Why this matters (T610 R2, the PTY-hybrid transport feasibility study):
//! the PTY-hybrid transport lands in the Max subscription pool (NOT the metered Agent-SDK pool)
//! BECAUSE Anthropic's classifier inspects `process.stdin.isTTY` on the spawned `claude` (a Node
//! process). If a given OS / portable-pty version produced a fake pipe instead of a real TTY, the
//! spawn would be classified like `-p` → metered pool → cost-prohibitive. The launcher uses
//! `portable-pty` (`lib.rs::spawn_session_pty`) but this was never empirically verified.
//!
//! This smoke replicates spawn_session_pty's pty setup EXACTLY (same `native_pty_system()` +
//! `openpty(PtySize { rows: 50, cols: 200, .. })` + env-passthrough + `CLAUDE_LAUNCHER_SESSION=1`)
//! and spawns a Node probe — `process.stdin.isTTY` is the SAME load-bearing signal the classifier
//! reads — through that pipeline, then asserts it is `true`. Pattern verification (proxy probe),
//! NOT a `claude` invocation: per T618 acceptance #3 skip-path, the probe proves the PTY *surface*
//! is a real TTY, which is what the classifier keys on.
//!
//! Exit codes (consumed by `scripts/smoke-isTTY-check.sh` + CI): 0 = PASS, 1 = FAIL (real pipe,
//! billing-viability at risk), 2 = SKIP (probe runtime unavailable — node missing).

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Node probe: read every std stream's TTY-ness and write the result JSON to the file named by
/// `SMOKE_ISTTY_OUT`. The verdict is delivered OUT-OF-BAND (a file), NOT via stdout, on purpose:
/// Windows ConPTY exposes a rendered SCREEN BUFFER, and a process that writes-then-exits instantly
/// can have its tiny stdout lost before the ConPTY render thread flushes it to the reader (a
/// long-lived process like `claude` doesn't hit this). The probe's fd 0/1/2 are still the PTY
/// slave, so `process.stdin.isTTY` reflects the exact surface we are verifying — reading the
/// result from a file changes none of that. `process.exit(0)` is required because a real-TTY stdin
/// keeps Node's event loop ref'd → it would otherwise never exit.
const PROBE: &str = "const fs=require('fs'),tty=require('tty');\n\
const out={\
isTTY: process.stdin.isTTY === true, \
stdoutTTY: process.stdout.isTTY === true, \
stderrTTY: process.stderr.isTTY === true, \
isatty0: tty.isatty(0), \
isatty1: tty.isatty(1), \
isatty2: tty.isatty(2)\
};\n\
fs.writeFileSync(process.env.SMOKE_ISTTY_OUT, JSON.stringify(out));\n\
process.exit(0);\n";

/// Tiny tolerant bool lookup: find `"key":true` / `"key": true` / `"key":false` in the JSON line.
/// (Avoids pulling a JSON dep into the smoke; the probe output shape is fixed and trivial.)
fn json_bool(json: &str, key: &str) -> Option<bool> {
    let needle = format!("\"{key}\":");
    let pos = json.find(&needle)? + needle.len();
    let rest = json[pos..].trim_start();
    if rest.starts_with("true") {
        Some(true)
    } else if rest.starts_with("false") {
        Some(false)
    } else {
        None
    }
}

fn main() {
    let node = std::env::args().nth(1).unwrap_or_else(|| "node".to_string());
    eprintln!("[smoke-isTTY] probe runtime: {node}");

    // Fail-soft if node is unavailable — the smoke SKIPs (exit 2) rather than reporting a false
    // FAIL. (`scripts/smoke-isTTY-check.sh` interprets exit 2 as SKIP, not a regression.)
    if std::process::Command::new(&node)
        .arg("--version")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| !s.success())
        .unwrap_or(true)
    {
        eprintln!("[smoke-isTTY] SKIP — probe runtime '{node}' not runnable (node absent?)");
        std::process::exit(2);
    }

    // ---- Replicate spawn_session_pty's PTY setup EXACTLY ----
    let pair = match native_pty_system().openpty(PtySize {
        rows: 50,
        cols: 200,
        pixel_width: 0,
        pixel_height: 0,
    }) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[smoke-isTTY] FAIL — openpty error: {e}");
            std::process::exit(1);
        }
    };

    // Write the probe to a temp .js file and run `node <file>` rather than `node -e <script>`:
    // the script contains quotes/parens/spaces, and Windows arg-quoting through CommandBuilder
    // mangles such a `-e` payload. A file path argument has no quoting hazard. The probe writes
    // its verdict to a second temp file (`SMOKE_ISTTY_OUT`).
    let tag = uuid::Uuid::new_v4();
    let probe_path = std::env::temp_dir().join(format!("smoke-istty-probe-{tag}.js"));
    let out_path = std::env::temp_dir().join(format!("smoke-istty-out-{tag}.json"));
    if let Err(e) = std::fs::write(&probe_path, PROBE) {
        eprintln!("[smoke-isTTY] FAIL — could not write probe file: {e}");
        std::process::exit(1);
    }

    // Use forward slashes for the script path: Node accepts them on Windows, and they avoid any
    // backslash-mangling in CommandBuilder's Windows command-line construction.
    let probe_arg = probe_path.to_string_lossy().replace('\\', "/");
    eprintln!("[smoke-isTTY] spawn: {node} {probe_arg}");
    let mut cmd = CommandBuilder::new(&node);
    cmd.arg(&probe_arg);
    // Same env-passthrough + marker the app sets, so the probe sees the identical environment a
    // real `claude` spawn would (rules out env-driven TTY differences).
    for (key, value) in std::env::vars() {
        cmd.env(key, value);
    }
    cmd.env("CLAUDE_LAUNCHER_SESSION", "1");
    cmd.env("SMOKE_ISTTY_OUT", out_path.to_string_lossy().to_string());

    let mut child = match pair.slave.spawn_command(cmd) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[smoke-isTTY] FAIL — pty spawn error: {e}");
            std::process::exit(1);
        }
    };
    drop(pair.slave);

    // The responder is LOAD-BEARING, not cosmetic. When a Node process initializes its TTY stdout
    // under ConPTY it emits a DSR cursor-position query (`ESC[6n`) and BLOCKS until the terminal
    // replies — with no reply it hangs forever (emitting only `ESC[6n`, never running the script).
    // The real app's `spawn_session_pty` answers these; the smoke must too, or it cannot observe a
    // working TTY. We answer DSR (`ESC[6n` → `ESC[1;1R`) and Primary DA (`ESC[c`/`ESC[0c` →
    // `ESC[?1;2c`), mirroring `examples/pty_multiturn_repro.rs`.
    let writer: Arc<Mutex<Box<dyn Write + Send>>> = match pair.master.take_writer() {
        Ok(w) => Arc::new(Mutex::new(w)),
        Err(e) => {
            eprintln!("[smoke-isTTY] FAIL — take_writer error: {e}");
            std::process::exit(1);
        }
    };
    let mut reader = match pair.master.try_clone_reader() {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[smoke-isTTY] FAIL — try_clone_reader error: {e}");
            std::process::exit(1);
        }
    };

    // Drain + RESPOND in a DETACHED thread. The verdict comes from the out-file, not this stream.
    // We deliberately do NOT join: on Windows ConPTY the master read() can stay blocked after the
    // child exits, and `std::process::exit` tears the detached thread down regardless. (The raw
    // bytes are surfaced on FAIL for diagnosis.)
    let acc = Arc::new(Mutex::new(String::new()));
    let acc_w = Arc::clone(&acc);
    let writer_r = Arc::clone(&writer);
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let chunk = String::from_utf8_lossy(&buf[..n]).into_owned();
                    if let Ok(mut w) = writer_r.lock() {
                        if chunk.contains("\x1b[6n") {
                            let _ = w.write_all(b"\x1b[1;1R");
                            let _ = w.flush();
                        }
                        if chunk.contains("\x1b[c") || chunk.contains("\x1b[0c") {
                            let _ = w.write_all(b"\x1b[?1;2c");
                            let _ = w.flush();
                        }
                    }
                    acc_w.lock().unwrap().push_str(&chunk);
                }
            }
        }
    });

    // Wait (bounded) for the probe to write its verdict file (or the child to exit), then reap.
    let wait_start = Instant::now();
    let mut exit_code: Option<u32> = None;
    loop {
        let landed = std::fs::metadata(&out_path).map(|m| m.len() > 0).unwrap_or(false);
        if let Ok(Some(status)) = child.try_wait() {
            exit_code = Some(status.exit_code());
        }
        if landed || (exit_code.is_some() && wait_start.elapsed() > Duration::from_millis(200)) {
            break;
        }
        if wait_start.elapsed() > Duration::from_secs(12) {
            let _ = child.kill();
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.wait();
    eprintln!("[smoke-isTTY] probe exit_code={exit_code:?}");
    let _ = std::fs::remove_file(&probe_path);

    let json = match std::fs::read_to_string(&out_path) {
        Ok(s) if !s.trim().is_empty() => {
            let _ = std::fs::remove_file(&out_path);
            s
        }
        _ => {
            let _ = std::fs::remove_file(&out_path);
            eprintln!(
                "[smoke-isTTY] FAIL — probe wrote no verdict file (PTY raw bytes seen: {:?})",
                acc.lock().unwrap().chars().take(120).collect::<String>()
            );
            std::process::exit(1);
        }
    };
    let json = json.trim();
    eprintln!("[smoke-isTTY] probe JSON: {json}");

    // The load-bearing assertion: the classifier reads `process.stdin.isTTY`.
    let stdin_tty = json_bool(json, "isTTY");
    let isatty0 = json_bool(json, "isatty0");

    match (stdin_tty, isatty0) {
        (Some(true), _) => {
            eprintln!(
                "[smoke-isTTY] PASS — process.stdin.isTTY === true (real TTY surface; stays in \
                 subscription pool, not metered -p pool)"
            );
            std::process::exit(0);
        }
        (Some(false), Some(true)) => {
            // stdin.isTTY false but tty.isatty(0) true is a known Node quirk when fd0 is a TTY but
            // Node hasn't wired the Socket — treat as FAIL for billing fidelity (classifier reads
            // isTTY), but the diagnostic distinguishes it from a genuine pipe.
            eprintln!(
                "[smoke-isTTY] FAIL — process.stdin.isTTY === false although tty.isatty(0)===true \
                 (Node did not expose stdin as a TTY Socket — classifier would see a pipe)"
            );
            std::process::exit(1);
        }
        _ => {
            eprintln!(
                "[smoke-isTTY] FAIL — process.stdin.isTTY is not true (got isTTY={stdin_tty:?}, \
                 isatty0={isatty0:?}); spawn produced a pipe, NOT a real TTY → would be classified \
                 like -p (metered pool)"
            );
            std::process::exit(1);
        }
    }
}
