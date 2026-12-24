// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // CLI short-circuits before booting Tauri, so autonomous smoke tests
    // can probe the binary without launching a WebView. `--version` and
    // `--help` handled here; anything else falls through to `run()`.
    let args: Vec<String> = std::env::args().collect();
    // T1775 (s847) / B297: STATUSLINE SHIM MODE. Claude Code runs this binary as its statusLine
    // command in every launcher-hosted session (a per-spawn `--settings` override); it stores CC's
    // statusline JSON whole for that session and exits. It must short-circuit before Tauri boots -
    // this is a one-shot store, not a second window.
    // B590: never for a link launch (a link may only focus a pane, B419).
    let link = claude_launcher_lib::argv_carries_app_link(&args);
    if let Some(i) = args
        .iter()
        .position(|a| a == claude_launcher_lib::SHIM_FLAG)
        .filter(|_| !link)
    {
        let session = args.get(i + 1).cloned().unwrap_or_default();
        claude_launcher_lib::run_statusline_shim(&session);
        return;
    }
    // B767 / D0081: the step Mizar puts in front of the user's own statusLine (Settings > Interface
    // "Usage from every session"): prints stdin for the user's command, stores the reading, exits.
    if !link && claude_launcher_lib::run_statusline_global(&args) {
        return;
    }
    if !link
        && args
            .get(1)
            .is_some_and(|a| a == claude_launcher_lib::UNINSTALL_FLAG)
    {
        claude_launcher_lib::before_uninstall();
        return;
    }
    // The login shell asks for its own environment (src/login_env.rs).
    if !link
        && args
            .get(1)
            .is_some_and(|a| a == claude_launcher_lib::PRINT_ENV_FLAG)
    {
        claude_launcher_lib::print_env();
        return;
    }
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!(
            "claude-launcher {} (Tauri 2.10, T205 Phase 4A-4E + 4F Sub-1 MSYS sanitize + Plan Mode button)",
            env!("CARGO_PKG_VERSION"),
        );
        return;
    }
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("claude-launcher — multi-session Claude Code launcher (T205)");
        println!();
        println!("USAGE:");
        println!("    claude-launcher                    Start the GUI");
        println!("    claude-launcher --spawn <json>     Open a session and exit-or-forward");
        println!("    claude-launcher --version          Print version and exit");
        println!("    claude-launcher --help             Print this help and exit");
        println!();
        println!("CONTROL CHANNEL (s790):");
        println!("    An external script controls the launcher by RUNNING it. If an instance is");
        println!("    already up, the second launch hands its arguments over and exits; if not,");
        println!("    this launch becomes the instance and performs the command itself.");
        println!("    This path needs no port at all. (The app does bind 127.0.0.1 for its local");
        println!("    control API; /orchestrator/* and /ui/* on that port require the");
        println!("    per-launch token from <app config dir>/control-token-<port>, and refuse any");
        println!("    request carrying a browser Origin/Referer.)");
        println!();
        println!("    claude-launcher --spawn '{{\"agent_id\":\"alpha\",\"label\":\"relay l4\"}}'");
        println!("    Payload is the same JSON POST /orchestrator/spawn accepts.");
        println!();
        println!("Config: agents-config.yaml (APPCONFIG override or dev path).");
        println!("Port:   1435 (vite dev server); tray/window mode for built binary.");
        println!("Docs:   README.md next to the source");
        return;
    }

    claude_launcher_lib::run();
}
