//! B2 (s813-batch) — the main-thread gate for `#[tauri::command]` handlers.
//!
//! ## Why this test exists
//!
//! A NON-async Tauri v2 command invoked from the UI runs **on the main thread**. The scar is
//! written out in `sessions.rs` above `detach_tab_to_window`: a sync command that blocked the main
//! thread froze the entire app (dead window chrome, white webview) and cost two live user-caught
//! incidents before the cause was found.
//!
//! The same class was still live in s813: `read_resume_transcript` — whose own doc-comment cites a
//! 19 MB / 1766-message transcript — was sync, while its far LIGHTER sibling
//! `list_resumable_sessions` had been moved off-thread back in s387. Nothing connected the two,
//! because nothing was watching. That is what this file is.
//!
//! ## The rule
//!
//! **Default: `pub async fn`.** A command may be sync only if it is on [`SYNC_ALLOWED`], which
//! makes every exception a recorded decision with a reason instead of an oversight.
//!
//! Deliberately a source scan, not a runtime check: the property ("this handler is a future") is
//! syntactic, it must hold for handlers that need a live app to invoke, and a new command should
//! fail this on the commit that adds it — not on the day a user's window freezes.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// Commands that may stay synchronous, each with the reason it is safe on the main thread.
///
/// Adding a name here is a JUDGEMENT: "this cannot block the UI perceptibly". Unbounded file
/// reads, whole-transcript parses, process spawns and network calls do not qualify.
const SYNC_ALLOWED: &[(&str, &str)] = &[
    // --- pure in-memory reads of already-parsed state ---
    ("list_active_sessions", "walks the in-memory registry map; no IO"),
    (
        "release_artifact_previews",
        "B158: drops a session's tokens from the in-memory admit map behind a mutex; no IO",
    ),
    (
        "set_status_snapshot",
        "B138: replaces the in-memory status snapshot behind a mutex; no IO",
    ),
    ("get_observability_log", "in-memory ring buffer read"),
    (
        "rebuild_status",
        "T1836: clones the in-memory rebuild status behind a mutex; no IO",
    ),
    (
        "ui_driver_enabled",
        "returns a cached bool (argv/env, read once); no IO",
    ),
    (
        "ui_driver_window_label",
        "copies the calling window's label out of the Window handle; no IO, no lock",
    ),
    (
        "ui_driver_result",
        "in-memory registry removal + a non-blocking oneshot send",
    ),
    // --- small, bounded config/state files (single-digit KB, fixed shape) ---
    ("claude_account", "one small credentials JSON"),
    (
        "detect_project_markers",
        "a handful of exists() checks in one dir",
    ),
    // --- OS notification / trivial one-shots ---
    (
        "notify_pane_ready",
        "hands a toast to the OS notification service",
    ),
    (
        "set_window_title",
        "B326: sets the main window's title and moves its three title-bar buttons; no IO, and AppKit wants the main thread",
    ),
    // --- user-initiated, one-per-click config writes; small and rare ---
    ("add_project", "appends one entry to the small projects overlay"),
    (
        "remove_project",
        "removes one entry from the small projects overlay",
    ),
    (
        "update_project",
        "updates one entry in the small projects overlay",
    ),
    ("known_models", "returns a static table"),
    ("cc_default_model", "reads one small CC settings JSON"),
    ("cc_default_effort", "reads one small CC settings JSON"),
    ("cc_permissions", "reads one small CC settings JSON"),
    // T1789: the SAME settings chain as cc_permissions, read once when the Config tab is opened.
    (
        "cc_config",
        "reads the same small CC settings chain as cc_permissions",
    ),
    // s835: same chain, same size, and read ONCE per app run (the frontend caches the promise).
    (
        "cc_thinking_display",
        "reads the same small CC settings chain as cc_permissions",
    ),
    ("list_agents", "reads the small agents registry + overlay"),
    ("open_agent_config", "hands one path to the OS default editor"),
];

/// s813-batch: how many allow-listed commands are recorded DEBT rather than genuinely safe.
/// [`debt_only_shrinks`] pins it so the number can go DOWN as handlers are converted, and a new
/// handler cannot be quietly parked as debt to dodge the gate. B407 converted the last 13 entries,
/// so the budget is zero: a `DEBT` reason on SYNC_ALLOWED now fails the gate outright.
const DEBT_BUDGET: usize = 0;

/// Commands whose async-ness was won by fixing a REAL incident. Regressing any of these to sync
/// re-opens a bug that already reached the user, so they are pinned by name.
const MUST_STAY_ASYNC: &[(&str, &str)] = &[
    (
        "detach_tab_to_window",
        "s691: sync main-thread WebviewWindowBuilder::build() deadlocked the app",
    ),
    (
        "read_resume_transcript",
        "s813-batch B2: parses up to a 19MB transcript",
    ),
    (
        "backfill_observability_from_transcript",
        "s813-batch B2: parses the FULL history (tail=None)",
    ),
    (
        "read_session_backlog",
        "s813-batch B2: copies up to 512KB out from under two locks",
    ),
    ("close_session", "s813-batch B3: kills the child process"),
    (
        "list_resumable_sessions",
        "s387: sweeps every worktree project dir, head+tail per jsonl",
    ),
    ("write_session", "T1368 F2: blocking PTY write held the executor"),
    ("interrupt_session", "T935: blocking PTY write held the executor"),
    ("pty_send_keys", "T935: blocking PTY write held the executor"),
    ("spawn_session", "spawns a process"),
    (
        "search_sessions",
        "B407: greps every transcript on disk, the heaviest read of them all",
    ),
    (
        "claude_help",
        "B407: spawns `claude --help` and waits for the child",
    ),
    (
        "claude_version",
        "B407: spawns `claude --version` and waits up to 20 s for the child",
    ),
    (
        "claude_install_status",
        "B407: runs `claude --version` behind an allow-list reason that said 'a which/exists probe'",
    ),
    (
        "get_runtime_diagnostics",
        "B407: resolves the claude binary and reads the agents config files",
    ),
    (
        "read_file_tree",
        "B407: canonicalizes and lists a folder of an arbitrary root",
    ),
    ("list_files", "B407: walks a whole project tree, up to 5000 files"),
    (
        "read_file",
        "B407: whole-file read of an arbitrary file, up to 2 MB",
    ),
    (
        "read_file_preview",
        "B407: probes several roots, may search a project by name, reads the file",
    ),
    ("write_file", "B407: whole-file write of an arbitrary file"),
    (
        "save_pty_capture",
        "B407: two whole-buffer disk writes per capture",
    ),
    (
        "cli_scanned_models",
        "B407: the first call scans the claude binary",
    ),
    ("cc_skills", "B407: walks the skills folders, reads each SKILL.md"),
    ("cc_hooks", "B407: reads the settings chain from disk"),
];

#[derive(Debug, PartialEq)]
struct Command {
    name: String,
    is_async: bool,
    file: String,
}

fn src_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

/// Find every `#[tauri::command]` and whether the item it annotates is `async`.
///
/// Intentionally a line scanner rather than a syn-based parse: the property is a two-line shape,
/// and a dependency-free test cannot itself rot.
fn collect_commands() -> Vec<Command> {
    // B83: modules split into folders (`sessions/`, `rebuild/`, ...) keep commands in their child
    // files, so the walk goes into subfolders.
    fn rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(dir)
            .expect("src dir must be readable")
            .flatten()
        {
            let path = entry.path();
            if path.is_dir() {
                rs_files(&path, out);
            } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
                out.push(path);
            }
        }
    }
    let mut files = Vec::new();
    rs_files(&src_dir(), &mut files);
    let mut out = Vec::new();
    for path in files {
        let file = path
            .strip_prefix(src_dir())
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        let text = std::fs::read_to_string(&path).expect("source file must be readable");
        let lines: Vec<&str> = text.lines().collect();
        for (i, line) in lines.iter().enumerate() {
            if line.trim() != "#[tauri::command]" {
                continue;
            }
            // Skip attributes/doc-comments between the marker and the item itself.
            let sig = lines[i + 1..]
                .iter()
                .find(|l| {
                    let t = l.trim_start();
                    !t.is_empty() && !t.starts_with("//") && !t.starts_with("#[")
                })
                .unwrap_or_else(|| panic!("{file}: #[tauri::command] on line {} has no item", i + 1));
            let is_async = sig.contains("pub async fn ") || sig.contains("async fn ");
            let name = sig
                .split("fn ")
                .nth(1)
                .and_then(|rest| rest.split(['(', '<', ' ']).next())
                .unwrap_or_else(|| panic!("{file}: cannot read a fn name from {sig:?}"))
                .to_string();
            out.push(Command {
                name,
                is_async,
                file: file.clone(),
            });
        }
    }
    assert!(
        out.len() > 30,
        "the scanner found only {} commands — it has stopped matching the real source shape, \
         which would make this gate silently vacuous",
        out.len()
    );
    out
}

#[test]
fn every_sync_tauri_command_is_explicitly_allowed() {
    let allowed: BTreeSet<&str> = SYNC_ALLOWED.iter().map(|(n, _)| *n).collect();
    let offenders: Vec<String> = collect_commands()
        .into_iter()
        .filter(|c| !c.is_async && !allowed.contains(c.name.as_str()))
        .map(|c| format!("{}::{}", c.file, c.name))
        .collect();
    assert!(
        offenders.is_empty(),
        "these #[tauri::command] handlers are SYNC, so they run on the MAIN THREAD when invoked \
         from the UI (s691: that froze the whole app).\n\n  {}\n\n\
         Make each one `pub async fn` (use tauri::async_runtime::spawn_blocking for the blocking \
         part), or add it to SYNC_ALLOWED in this file WITH the reason it cannot block the UI.",
        offenders.join("\n  ")
    );
}

#[test]
fn commands_that_earned_their_async_never_regress() {
    let cmds = collect_commands();
    for (name, why) in MUST_STAY_ASYNC {
        let found = cmds
            .iter()
            .find(|c| c.name == *name)
            .unwrap_or_else(|| panic!("{name} is gone — if it was renamed, update MUST_STAY_ASYNC"));
        assert!(found.is_async, "{name} must stay async — {why}");
    }
}

#[test]
fn the_sync_allowlist_has_no_stale_entries() {
    // A name left here after its command went async (or was deleted) would quietly re-permit a
    // future sync command of the same name.
    let cmds = collect_commands();
    let stale: Vec<&str> = SYNC_ALLOWED
        .iter()
        .map(|(n, _)| *n)
        .filter(|n| !cmds.iter().any(|c| &c.name == n && !c.is_async))
        .collect();
    assert!(
        stale.is_empty(),
        "stale SYNC_ALLOWED entries (now async, or gone): {stale:?}"
    );
}

#[test]
fn debt_only_shrinks() {
    let debt = SYNC_ALLOWED
        .iter()
        .filter(|(_, why)| why.starts_with("DEBT"))
        .count();
    // `==`, not `<=`: with the budget at zero clippy rejects `<=` as an always-equal comparison,
    // and an exact count also forces the budget down on the commit that converts an entry.
    assert!(
        debt == DEBT_BUDGET,
        "{debt} main-thread DEBT entries vs a budget of {DEBT_BUDGET}. A NEW command must not be \
         parked as debt to get past this gate — make it async. When you convert one, lower \
         DEBT_BUDGET so the ratchet holds."
    );
}

#[test]
fn every_allowlist_entry_states_a_reason() {
    for (name, why) in SYNC_ALLOWED {
        assert!(
            why.len() > 12,
            "{name} is allow-listed without a real reason — the reason IS the review"
        );
    }
}
