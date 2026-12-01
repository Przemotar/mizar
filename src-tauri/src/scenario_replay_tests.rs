//! B626 (T3 plan K8): the Rust half of a scenario replay (src/lib/scenarios/, docs/scenarios/README.md).
//! - Each transcript line goes through the PTY tail's own rules (`should_emit_transcript_line`, the
//!   turn-end `result` it synthesises): what the pane receives must equal the scenario's `stream`, so the
//!   TypeScript replay feeds the pane exactly what this code sends it. `SCENARIOS_WRITE=1` rewrites the
//!   `stream` fields from this code (a new recording, or the tail's rules changed on purpose).
//! - The PTY bytes go through the Rust screen model (B411); every check's `screenHas` rows must be on
//!   its screen too, as on the emulator the pane runs.

use crate::pty_transcript::{is_turn_end_marker, should_emit_transcript_line, turn_end_result};
use crate::screen_model::ScreenModel;
use base64::Engine;
use std::path::PathBuf;

fn scenarios_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("src")
        .join("lib")
        .join("scenarios")
}

/// What the pane receives for one transcript line: the forwarded line and, after a turn-end marker,
/// the synthesised `result` (as the PTY tail emits them).
fn stream_of(uuid: &str, line: &str) -> Vec<serde_json::Value> {
    let mut out = Vec::new();
    if let Some(l) = should_emit_transcript_line(line) {
        if let Ok(v) = serde_json::from_str(&l) {
            out.push(v);
        }
    }
    if is_turn_end_marker(line) {
        let ev = turn_end_result(uuid, line);
        if let Some(v) = ev
            .get("line")
            .and_then(|l| l.as_str())
            .and_then(|l| serde_json::from_str(l).ok())
        {
            out.push(v);
        }
    }
    out
}

fn screen_text(m: &ScreenModel, rows: u16) -> Vec<String> {
    let all = m.rows_now();
    all[all.len().saturating_sub(rows as usize)..]
        .iter()
        .map(|r| r.text.clone())
        .collect()
}

#[test]
fn b626_scenarios_replay_through_the_tail_and_the_rust_screen_model() {
    let write = std::env::var("SCENARIOS_WRITE").is_ok_and(|v| v == "1");
    let mut seen = 0;
    let mut failures: Vec<String> = Vec::new();
    for entry in std::fs::read_dir(scenarios_dir()).expect("src/lib/scenarios") {
        let path = entry.unwrap().path();
        if !path.to_string_lossy().ends_with(".scenario.jsonl") {
            continue;
        }
        seen += 1;
        let text = std::fs::read_to_string(&path).unwrap();
        let mut lines: Vec<serde_json::Value> = text
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let name = lines[0]["scenario"].as_str().unwrap_or("?").to_string();
        let cols = lines[0]["cols"].as_u64().unwrap_or(120) as u16;
        let rows = lines[0]["rows"].as_u64().unwrap_or(40) as u16;
        let uuid = format!("scenario-sid-{name}");
        let mut model = ScreenModel::new(cols, rows);
        let mut changed = false;
        for ev in lines.iter_mut().skip(1) {
            if let Some(b64) = ev.get("pty").and_then(|v| v.as_str()) {
                model.feed(&base64::engine::general_purpose::STANDARD.decode(b64).unwrap());
            } else if let Some(rec) = ev.get("transcript") {
                let want = serde_json::Value::Array(stream_of(&uuid, &rec.to_string()));
                if ev.get("stream") != Some(&want) {
                    if write {
                        ev["stream"] = want;
                        changed = true;
                    } else {
                        failures.push(format!(
                            "{name} t={}: the tail sends {want} where the scenario says {}",
                            ev["t"],
                            ev.get("stream").cloned().unwrap_or_default()
                        ));
                    }
                }
            } else if let Some(rows_wanted) = ev.pointer("/check/screenHas").and_then(|v| v.as_array()) {
                let screen = screen_text(&model, rows);
                for want in rows_wanted.iter().filter_map(|w| w.as_str()) {
                    if !screen.iter().any(|row| row.contains(want)) {
                        failures.push(format!(
                            "{name} {}: the Rust screen lacks {want:?}",
                            ev["check"]["label"]
                        ));
                    }
                }
            }
        }
        if write && changed {
            let out: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
            std::fs::write(&path, out.join("\n") + "\n").unwrap();
        }
    }
    assert!(
        seen >= 3,
        "expected the B600 / B602 / B604 scenarios at least, found {seen}"
    );
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
