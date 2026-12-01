// Build with windows_subsystem = "windows" to match Launcher's PE flag.
// In this mode, the binary has NO console even at startup (Windows never
// allocates one). All output goes to debug_spawn.log only.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Standalone reproducer for T254 0xC0000142 — replicates spawn_session
// env+cwd+command config exactly, but runs OUTSIDE Tauri context.
//
// Build: cargo build --release --example debug_spawn
// Run:   target/release/examples/debug_spawn.exe
// Run (no console, simulates Launcher Win subsystem):
//        target/release/examples/debug_spawn.exe --no-console
//
// Output goes to BOTH stdout (if console) AND debug_spawn.log next to exe.

use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use claude_launcher_lib::sanitize_env_for_windows;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};

struct Logger {
    file: Mutex<std::fs::File>,
    no_console: bool,
}

impl Logger {
    fn log(&self, s: &str) {
        if let Ok(mut f) = self.file.lock() {
            let _ = writeln!(f, "{}", s);
            let _ = f.flush();
        }
        if !self.no_console {
            println!("{}", s);
        }
    }
}

fn main() {
    let no_console = std::env::args().any(|a| a == "--no-console");
    let worker_thread = std::env::args().any(|a| a == "--worker-thread");

    if worker_thread {
        // Run all the spawn logic on a std::thread (simulates Tauri's blocking
        // pool thread that hosts #[tauri::command] sync handlers).
        let h = std::thread::spawn(move || run_test(no_console));
        let _ = h.join();
        return;
    }

    run_test(no_console);
}

fn run_test(no_console: bool) {
    let log_path = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .join("debug_spawn.log");
    let file = std::fs::File::create(&log_path).expect("create log");

    if no_console {
        // Detach inherited console BEFORE first println — simulates Launcher's
        // windows_subsystem = "windows" build (no console at all).
        #[cfg(windows)]
        unsafe {
            extern "system" {
                fn FreeConsole() -> i32;
            }
            FreeConsole();
        }
    }

    let logger = Arc::new(Logger {
        file: Mutex::new(file),
        no_console,
    });

    logger.log("=== T254 standalone reproducer ===");
    logger.log(&format!("no_console mode: {}", no_console));
    logger.log(&format!("log path: {:?}", log_path));

    let cwd = "C:\\mock\\old-checkout\\projects\\alpha";
    logger.log(&format!("cwd: {}", cwd));

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: 40,
            cols: 120,
            pixel_width: 0,
            pixel_height: 0,
        })
        .expect("openpty");

    let mut cmd = {
        let mut c = CommandBuilder::new("cmd.exe");
        c.arg("/C");
        c.arg("claude");
        c
    };
    cmd.cwd(cwd);

    let mut env_count = 0;
    let mut path_value = String::new();
    let mut env_keys: Vec<String> = Vec::new();
    for (key, value) in std::env::vars() {
        let sanitized = sanitize_env_for_windows(&key, &value);
        if key.eq_ignore_ascii_case("PATH") {
            path_value = sanitized.clone();
        }
        env_keys.push(key.clone());
        cmd.env(key, sanitized);
        env_count += 1;
    }
    cmd.env("CLAUDE_LAUNCHER_SESSION", "1");
    env_count += 1;

    logger.log(&format!("env_count: {}", env_count));
    logger.log(&format!(
        "PATH (first 500 chars): {}",
        &path_value[..path_value.len().min(500)]
    ));
    env_keys.sort();
    logger.log(&format!("env_keys: {}", env_keys.join(",")));

    logger.log("\n=== spawn_command... ===");
    let mut child = match pair.slave.spawn_command(cmd) {
        Ok(c) => {
            logger.log("spawn_command: OK (child created)");
            c
        }
        Err(e) => {
            logger.log(&format!("spawn_command: FAILED — {}", e));
            std::process::exit(1);
        }
    };
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader().expect("try_clone_reader");

    let logger_for_reader = Arc::clone(&logger);
    let read_handle = std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut total = 0usize;
        loop {
            match reader.read(&mut buf) {
                Ok(0) => {
                    logger_for_reader.log(&format!("\n[reader] EOF, total bytes: {}", total));
                    return total;
                }
                Ok(n) => {
                    total += n;
                    let chunk = String::from_utf8_lossy(&buf[..n]).to_string();
                    logger_for_reader.log(&format!("[reader chunk +{}] {}", n, chunk));
                }
                Err(e) => {
                    logger_for_reader.log(&format!("\n[reader] err: {}, total: {}", e, total));
                    return total;
                }
            }
        }
    });

    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let dur = start.elapsed();
                logger.log(&format!(
                    "\n=== child exited after {:?} ===\n  status: {:?}",
                    dur, status
                ));
                let code = status.exit_code();
                logger.log(&format!("  exit_code: {} (0x{:x})", code, code));
                if code == 0xC0000142 {
                    logger.log("\n  >>> REPRODUCED: STATUS_DLL_INIT_FAILED <<<");
                }
                break;
            }
            Ok(None) => {
                if start.elapsed() > Duration::from_secs(5) {
                    logger.log("\n=== child still running after 5s, killing ===");
                    let _ = child.kill();
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                logger.log(&format!("\n[main] try_wait err: {}", e));
                break;
            }
        }
    }

    let total = read_handle.join().unwrap_or(0);
    logger.log(&format!("\n=== test done, total bytes read: {} ===", total));
}
