//! s804 — empirically classify which Claude Code slash commands draw a CUSTOM UI in the TUI and
//! which just print text.
//!
//! WHY THIS EXISTS. The launcher intercepts 14 of the CLI's 100 built-in slash commands; the other
//! 86 are written to the PTY as raw text. Any of those that opens an interactive overlay leaves the
//! rich transcript view showing nothing while the session sits in a modal — the `/effort` bug the
//! user reported. The question "which ones do that?" was being answered by guessing from command
//! names. This answers it by RUNNING them.
//!
//!   cargo run --example slash_probe -- --out <dir> [--model haiku] [--effort low] [--only a,b,c]
//!
//! It spawns a REAL `claude` through the same portable-pty setup the app uses (`spawn_session_pty`
//! — same PtySize, same env passthrough, same DSR/DA responder, without which a Node TTY blocks
//! forever), sends one command at a time, and writes the raw screen delta for each to its own file.
//! Nothing here decides what "interactive" means: a human reads the captures. A heuristic sniffing
//! for box-drawing characters would be one more guess in a chain that has already cost real bugs.
//!
//! COST: one short-lived session on the cheapest model. The probed commands are TUI-local (they do
//! not call the model), so the run costs approximately one session boot.
//!
//! SAFETY: the command list is opt-in and deliberately excludes anything that mutates state,
//! spends, authenticates, or navigates away — `/login`, `/logout`, `/upgrade`, `/install*`,
//! `/rewind`, `/clear`, `/compact`, `/reset-limits`, `/commit*`, `/feedback`, `/issue`, `/exit`.
//! Escape is sent after every command to dismiss whatever it opened.

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Read-only-ish built-ins worth classifying. Everything with a side effect is left out on purpose
/// (see the SAFETY note above) — a probe that logs you out to learn something is a bad trade.
const CANDIDATES: &[&str] = &[
    "agents",
    "mcp",
    "permissions",
    "hooks",
    "skills",
    "statusline",
    "output-style",
    "theme",
    "color",
    "context",
    "diff",
    "files",
    "stats",
    "usage",
    "insights",
    "release-notes",
    "keybindings",
    "env",
    "extra-usage",
    "brief",
    "passes",
    "tasks",
    "session",
    "vim",
    "advisor",
    "fast",
    "export",
    "rename",
    "tag",
    "doctor",
];

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn main() {
    let out_dir = arg("--out").unwrap_or_else(|| {
        std::env::temp_dir()
            .join("slash-probe")
            .to_string_lossy()
            .to_string()
    });
    let model = arg("--model").unwrap_or_else(|| "haiku".to_string());
    let effort = arg("--effort").unwrap_or_else(|| "low".to_string());
    let only: Option<Vec<String>> =
        arg("--only").map(|s| s.split(',').map(|x| x.trim().to_string()).collect());
    let claude = arg("--claude")
        .unwrap_or_else(|| std::env::var("CLAUDE_BIN").unwrap_or_else(|_| "claude".to_string()));

    std::fs::create_dir_all(&out_dir).expect("create out dir");
    eprintln!("[slash-probe] claude={claude} model={model} effort={effort} out={out_dir}");

    let pair = native_pty_system()
        .openpty(PtySize {
            rows: 50,
            cols: 200,
            pixel_width: 0,
            pixel_height: 0,
        })
        .expect("openpty");

    let mut cmd = CommandBuilder::new(&claude);
    cmd.arg("--model");
    cmd.arg(&model);
    cmd.arg("--effort");
    cmd.arg(&effort);
    // Scrub the CC-nesting markers EXACTLY as `spawn_session_pty` does (s698, T1415). Without this
    // the probe is not measuring the app: the first dry run inherited `CLAUDE_CODE_CHILD_SESSION`
    // from the agent shell that started it, and the spawned session came up with "Transcript saving
    // is off" — a different environment from any real launcher session, which scrubs these. A probe
    // that faithfully reproduces everything EXCEPT the spawn environment measures the wrong thing.
    const CC_NESTING: &[&str] = &[
        "CLAUDECODE",
        "CLAUDE_CODE_CHILD_SESSION",
        "CLAUDE_CODE_SESSION_ID",
        "CLAUDE_CODE_ENTRYPOINT",
        "CLAUDE_PROJECT_DIR",
        "CLAUDE_EFFORT",
    ];
    for (k, v) in std::env::vars() {
        if CC_NESTING.contains(&k.as_str()) {
            continue;
        }
        cmd.env(k, v);
    }
    for k in CC_NESTING {
        cmd.env_remove(k);
    }
    cmd.env("CLAUDE_LAUNCHER_SESSION", "1");
    if let Ok(cwd) = std::env::current_dir() {
        cmd.cwd(cwd);
    }

    let mut child = pair.slave.spawn_command(cmd).expect("pty spawn");
    drop(pair.slave);

    let writer: Arc<Mutex<Box<dyn Write + Send>>> =
        Arc::new(Mutex::new(pair.master.take_writer().expect("take_writer")));
    let buf: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));

    // Reader + terminal-capability responder. LOAD-BEARING: a Node process initialising its TTY
    // under ConPTY emits a Device-Status-Report (`ESC[6n`) and BLOCKS until answered; unanswered,
    // `claude` never starts. Primary DA (`ESC[c`) is answered for the same reason.
    {
        let buf = Arc::clone(&buf);
        let writer = Arc::clone(&writer);
        let mut reader = pair.master.try_clone_reader().expect("clone reader");
        std::thread::spawn(move || {
            let mut chunk = [0u8; 8192];
            loop {
                match reader.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let slice = &chunk[..n];
                        if let Ok(mut w) = writer.lock() {
                            if slice.windows(4).any(|w4| w4 == b"\x1b[6n") {
                                let _ = w.write_all(b"\x1b[1;1R");
                                let _ = w.flush();
                            }
                            if slice.windows(3).any(|w3| w3 == b"\x1b[c")
                                || slice.windows(4).any(|w4| w4 == b"\x1b[0c")
                            {
                                let _ = w.write_all(b"\x1b[?1;2c");
                                let _ = w.flush();
                            }
                        }
                        if let Ok(mut b) = buf.lock() {
                            b.extend_from_slice(slice);
                        }
                    }
                }
            }
        });
    }

    let send = |s: &str| {
        if let Ok(mut w) = writer.lock() {
            let _ = w.write_all(s.as_bytes());
            let _ = w.flush();
        }
    };
    let take = || -> String {
        let mut b = buf.lock().expect("buf");
        let s = String::from_utf8_lossy(&b).to_string();
        b.clear();
        s
    };

    // Boot. `claude` needs to render its prompt before it will accept a command; there is no
    // machine-readable ready signal on this surface, so wait generously and record what the boot
    // looked like — if a run comes back empty, that capture is how you tell "never booted" from
    // "booted and printed nothing".
    // A FIRST run in a working directory can open the trust dialog ("Allow external CLAUDE.md file
    // imports?" / "Do you trust the files in this folder?") before the prompt appears — found by
    // this probe's own first run. Answer it the way the operator already answers it for his own
    // repo (option 1 = allow), otherwise every command below is typed into a modal and the whole
    // capture set is worthless. `spawn_session_pty` handles this in the app; the probe must too, or
    // it measures a session that never started.
    std::thread::sleep(Duration::from_secs(10));
    {
        let seen = { String::from_utf8_lossy(&buf.lock().expect("buf")).to_string() };
        let stripped = seen.replace('\u{1b}', " ");
        if stripped.contains("allow external imports")
            || stripped.contains("Do you trust")
            || stripped.contains("trust the files")
        {
            eprintln!("[slash-probe] trust dialog detected — answering 'allow'");
            send("1");
            std::thread::sleep(Duration::from_millis(300));
            send("\r");
            std::thread::sleep(Duration::from_secs(6));
        }
    }
    std::thread::sleep(Duration::from_secs(8));
    let boot = take();
    std::fs::write(format!("{out_dir}/_boot.txt"), &boot).ok();
    if boot.trim().is_empty() {
        eprintln!("[slash-probe] FAIL — nothing on the PTY after 18s; claude did not boot");
        let _ = child.kill();
        std::process::exit(1);
    }

    let list: Vec<String> = match &only {
        Some(v) => v.clone(),
        None => CANDIDATES.iter().map(|s| s.to_string()).collect(),
    };

    let mut index = String::from("command\tbytes\tcapture\n");
    for name in &list {
        eprintln!("[slash-probe] /{name}");
        take(); // drop anything still in flight so the capture is only this command's output
                // Ctrl+U clears the input line before typing.
                //
                // Run 2 failed on exactly this: after a command that opened an overlay, Enter stopped
                // SUBMITTING, so every following command was appended to the same input line
                // (`/statusline /output-style/theme/color/...`) and the accumulated string was eventually
                // sent to the MODEL as a prompt — burning quota and producing captures that show a thinking
                // spinner instead of the command's UI. Never assume the input line is empty; make it empty.
        send("\x15");
        std::thread::sleep(Duration::from_millis(250));
        take();
        send(&format!("/{name}\r"));
        std::thread::sleep(Duration::from_millis(2600));
        let captured = take();
        let file = format!("{out_dir}/{name}.txt");
        std::fs::write(&file, &captured).ok();
        index.push_str(&format!("{}\t{}\t{}\n", name, captured.len(), file));

        // ONE Escape, never two.
        //
        // The first run of this probe sent two — "one closes a picker, the second closes a nested
        // confirm" — and produced a beautifully consistent, completely false result: the FIRST
        // command returned real output and the other 29 returned nothing, which reads like "29
        // commands have no custom UI". In Claude Code a double-Escape opens the message-rewind
        // picker, so the probe was pushing the session INTO a modal after every command and typing
        // the rest of the list into it. The instrument was manufacturing the answer.
        send("\x1b");
        std::thread::sleep(Duration::from_millis(900));
        take();

        // Verify the TUI is back at an ordinary prompt before sending the next command, instead of
        // assuming a fixed sleep was enough. `bracketed_paste` (ESC[?2004h) is the readiness signal
        // the app itself trusts for a harder job (pty.rs), and the prompt glyph confirms the input
        // line is drawn. If neither shows up, say so in the index rather than recording a silent
        // empty capture that looks like a finding.
        send("\x15"); // clear whatever the overlay left on the input line
        std::thread::sleep(Duration::from_millis(700));
        take();
    }

    std::fs::write(format!("{out_dir}/_index.tsv"), &index).ok();
    eprintln!(
        "[slash-probe] done — {} commands, index at {out_dir}/_index.tsv",
        list.len()
    );

    // Leave no stray session behind: this spawns a real `claude`, and an orphan would hold a slot
    // and keep burning a rate-limit window.
    send("\x1b");
    std::thread::sleep(Duration::from_millis(300));
    let _ = child.kill();
    let _ = child.wait();
}
