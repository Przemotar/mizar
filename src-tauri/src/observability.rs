// T501 Track C / T542 session 213: observability backend module.
//
// Per-session log of agent tool_use events for the user introspection panel.
// Captures Skill + Read invocations (Phase 1), extensible to Edit / Write / Bash
// / Grep / Glob / WebFetch / WebSearch (Phase 2).
//
// Architecture:
//   - The reader loop in lib.rs parses the stream-json output -> the detect_and_emit_*
//     functions detect tool_use blocks with `name="Skill"` or `name="Read"`
//     -> append to the per-session log in ObservabilityState
//   - Tauri command `get_observability_log` returns sorted Vec for frontend
//   - Tauri event `claude:observability-event` emitted in real time for the live UI
//
// Foundation: the empirical skill + read tool_use format (schema captured from CC v2.1.144).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::State;

// B83: the event type, the per-session store, the extractors, the transcript backfill and the context-load records live in observability/; this file keeps the log command and the shared tests. It was 3159 lines.
mod event;
pub(crate) use event::*;
mod state;
pub(crate) use state::*;
mod extract;
pub(crate) use extract::*;
mod backfill;
pub(crate) use backfill::*;
mod context_load;
pub(crate) use context_load::*;
/// B83: the events one forwarded stream line yields, in the order both readers (the `-p` stdout
/// reader and the PTY transcript tail) always recorded them: skills, file reads, tools, tool
/// results, context growth, injected context. Context loads are read separately (the PTY tail
/// reads them off the RAW row, before the forward filter). Pure, so the order is pinned by a test.
pub(crate) fn line_events(
    session_id: &str,
    line: &str,
    turn: u32,
    cwd: Option<&std::path::Path>,
) -> Vec<ObservabilityEvent> {
    let mut out = extract_skill_events(session_id, line, turn, cwd);
    out.extend(extract_file_read_events(session_id, line, turn));
    out.extend(extract_tool_events(session_id, line, turn));
    // s811: the result half — size of what came back into the model's context.
    out.extend(extract_tool_result_events(session_id, line, turn));
    // s811: measured per-turn context growth (usage.cache_creation + input).
    out.extend(extract_context_growth_events(session_id, line, turn));
    // s811: injected context (system-reminders / isMeta) — size into the trace.
    out.extend(extract_injected_events(session_id, line, turn));
    out
}

/// B83: record events in the session's store and tell the UI about each NEW one. The two readers
/// carried this loop fifteen times between them.
pub(crate) fn publish<R: tauri::Runtime>(app: &tauri::AppHandle<R>, events: Vec<ObservabilityEvent>) {
    use tauri::{Emitter, Manager};
    let state = app.state::<ObservabilityState>();
    for event in events {
        if state.append(event.clone()) {
            let _ = app.emit("claude:observability-event", &event);
        }
    }
}

#[cfg(test)]
mod line_events_tests {
    use super::*;

    // B83: both readers recorded the six extractors' events inline, in this order. `line_events`
    // must give exactly that sequence for every kind of line, and not be vacuous on the lines that
    // carry events.
    #[test]
    fn line_events_is_the_six_extractors_in_their_old_order() {
        let lines = [
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Skill","input":{"skill":"review"}}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t2","name":"Read","input":{"file_path":"/w/a.rs"}}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t3","name":"Bash","input":{"command":"cat /w/b.md"}}]}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t3","content":"hello world"}]}}"#,
            r#"{"type":"assistant","message":{"usage":{"input_tokens":5,"cache_creation_input_tokens":900,"output_tokens":3},"content":[{"type":"text","text":"ok"}]}}"#,
            r#"{"type":"result","subtype":"success"}"#,
        ];
        let mut non_empty = 0;
        for line in lines {
            let mut want = extract_skill_events("s", line, 2, None);
            want.extend(extract_file_read_events("s", line, 2));
            want.extend(extract_tool_events("s", line, 2));
            want.extend(extract_tool_result_events("s", line, 2));
            want.extend(extract_context_growth_events("s", line, 2));
            want.extend(extract_injected_events("s", line, 2));
            let got = line_events("s", line, 2, None);
            let as_json = |v: &Vec<ObservabilityEvent>| serde_json::to_value(v).unwrap();
            // Timestamps are taken per call; compare everything else.
            let strip = |mut v: serde_json::Value| {
                if let Some(a) = v.as_array_mut() {
                    for e in a {
                        if let Some(o) = e.as_object_mut() {
                            o.remove("timestamp");
                        }
                    }
                }
                v
            };
            assert_eq!(strip(as_json(&got)), strip(as_json(&want)), "line: {line}");
            if !got.is_empty() {
                non_empty += 1;
            }
        }
        assert!(non_empty >= 3, "the Skill / Read / Bash lines must yield events");
    }
}

/// Get the observability events for a specific session (or all of them when session_id=None).
/// Sorted chronologically, ascending by timestamp.
#[tauri::command(async)]
pub fn get_observability_log(
    state: State<'_, ObservabilityState>,
    session_id: Option<String>,
) -> Result<Vec<ObservabilityEvent>, String> {
    let events = match session_id {
        Some(id) => state.get(&id),
        None => state.get_all(),
    };
    Ok(events)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_recover_from_poison_without_cascade() {
        // A panic while holding either mutex poisons it. With std `.lock().expect()` every
        // later observability call would then panic (cascade). lock_or_recover must instead
        // recover the inner data so the subsystem keeps working.
        let state = ObservabilityState::default();
        state.bump_turn("s1"); // turn = 2 before poison
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _g = state.events.lock().unwrap();
            panic!("intentional poison of events mutex");
        }));
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _g = state.turns.lock().unwrap();
            panic!("intentional poison of turns mutex");
        }));
        // Post-poison: all public accessors keep working, no panic.
        assert!(state.get("any").is_empty());
        assert!(state.get_all().is_empty());
        assert_eq!(state.current_turn("s1"), 2); // data preserved across poison
        state.bump_turn("s1");
        assert_eq!(state.current_turn("s1"), 3);
        state.set_turn("s1", 7);
        assert_eq!(state.current_turn("s1"), 7);
        state.clear_session("s1");
        assert_eq!(state.current_turn("s1"), 1);
    }

    #[test]
    fn observability_state_append_and_get_single_event() {
        let state = ObservabilityState::default();
        let event = ObservabilityEvent::Skill {
            session_id: "s1".into(),
            tool_use_id: "tu1".into(),
            skill_name: "test-skill".into(),
            args: "".into(),
            bytes: None,
            turn: 1,
            timestamp: 1000,
        };
        state.append(event.clone());
        let events = state.get("s1");
        assert_eq!(events.len(), 1);
    }

    #[test]
    fn observability_state_separate_sessions_isolated() {
        let state = ObservabilityState::default();
        state.append(ObservabilityEvent::Skill {
            session_id: "s1".into(),
            tool_use_id: "tu1".into(),
            skill_name: "a".into(),
            args: "".into(),
            bytes: None,
            turn: 1,
            timestamp: 100,
        });
        state.append(ObservabilityEvent::Skill {
            session_id: "s2".into(),
            tool_use_id: "tu2".into(),
            skill_name: "b".into(),
            args: "".into(),
            bytes: None,
            turn: 1,
            timestamp: 200,
        });
        assert_eq!(state.get("s1").len(), 1);
        assert_eq!(state.get("s2").len(), 1);
        assert_eq!(state.get_all().len(), 2);
    }

    #[test]
    fn observability_state_chronological_sort() {
        let state = ObservabilityState::default();
        // Add in reverse order
        state.append(ObservabilityEvent::Skill {
            session_id: "s1".into(),
            tool_use_id: "tu_late".into(),
            skill_name: "late".into(),
            args: "".into(),
            bytes: None,
            turn: 1,
            timestamp: 1000,
        });
        state.append(ObservabilityEvent::Skill {
            session_id: "s1".into(),
            tool_use_id: "tu_early".into(),
            skill_name: "early".into(),
            args: "".into(),
            bytes: None,
            turn: 1,
            timestamp: 500,
        });
        let events = state.get("s1");
        assert_eq!(events.len(), 2);
        // Verify chronological order
        assert_eq!(events[0].timestamp(), 500);
        assert_eq!(events[1].timestamp(), 1000);
    }

    #[test]
    fn observability_state_cap_drops_oldest() {
        let state = ObservabilityState::default();
        // Add MAX+5 events
        for i in 0..(DEFAULT_MAX_EVENTS_PER_SESSION + 5) {
            state.append(ObservabilityEvent::Skill {
                session_id: "s1".into(),
                tool_use_id: format!("tu{i}"),
                skill_name: "x".into(),
                args: "".into(),
                bytes: None,
                turn: 1,
                timestamp: i as i64,
            });
        }
        let events = state.get("s1");
        // Should have exactly MAX events
        assert_eq!(events.len(), DEFAULT_MAX_EVENTS_PER_SESSION);
        // First event should be event #5 (oldest 5 dropped)
        match &events[0] {
            ObservabilityEvent::Skill { tool_use_id, .. } => assert_eq!(tool_use_id, "tu5"),
            _ => panic!("unexpected variant"),
        }
    }

    #[test]
    fn observability_state_clear_session() {
        let state = ObservabilityState::default();
        state.append(ObservabilityEvent::Skill {
            session_id: "s1".into(),
            tool_use_id: "tu1".into(),
            skill_name: "x".into(),
            args: "".into(),
            bytes: None,
            turn: 1,
            timestamp: 0,
        });
        assert_eq!(state.get("s1").len(), 1);
        state.clear_session("s1");
        assert_eq!(state.get("s1").len(), 0);
    }

    // --- Turn tracking (T569 #19) ---

    #[test]
    fn current_turn_defaults_to_one() {
        let state = ObservabilityState::default();
        assert_eq!(state.current_turn("never-seen"), 1);
    }

    #[test]
    fn bump_turn_advances_per_session_independently() {
        let state = ObservabilityState::default();
        assert_eq!(state.current_turn("s1"), 1);
        state.bump_turn("s1");
        assert_eq!(state.current_turn("s1"), 2);
        state.bump_turn("s1");
        assert_eq!(state.current_turn("s1"), 3);
        // s2 untouched
        assert_eq!(state.current_turn("s2"), 1);
    }

    #[test]
    fn clear_session_resets_turn_counter() {
        let state = ObservabilityState::default();
        state.bump_turn("s1");
        state.bump_turn("s1");
        assert_eq!(state.current_turn("s1"), 3);
        state.clear_session("s1");
        assert_eq!(state.current_turn("s1"), 1);
    }

    #[test]
    fn is_turn_boundary_line_detects_result_event() {
        let result_line = r#"{"type":"result","subtype":"success","total_cost_usd":0.01}"#;
        assert!(is_turn_boundary_line(result_line));
    }

    #[test]
    fn is_turn_boundary_line_ignores_nested_result_substring() {
        // "result" appears inside content but top-level type is assistant — NOT a boundary.
        let line =
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"the result was good"}]}}"#;
        assert!(!is_turn_boundary_line(line));
        // Line without the substring at all → fast bailout false.
        assert!(!is_turn_boundary_line(r#"{"type":"assistant"}"#));
    }

    // --- T595 transcript backfill ---
    use crate::{TranscriptBlock, TranscriptMessage};

    fn tu_block(
        kind: &str,
        name: Option<&str>,
        id: Option<&str>,
        input: Option<serde_json::Value>,
    ) -> TranscriptBlock {
        TranscriptBlock {
            kind: kind.to_string(),
            text: None,
            tool_use_id: id.map(|s| s.to_string()),
            tool_name: name.map(|s| s.to_string()),
            tool_input: input,
            tool_result_content: None,
            is_error: None,
            signature: None,
        }
    }
    fn text_block(t: &str) -> TranscriptBlock {
        TranscriptBlock {
            kind: "text".into(),
            text: Some(t.to_string()),
            tool_use_id: None,
            tool_name: None,
            tool_input: None,
            tool_result_content: None,
            is_error: None,
            signature: None,
        }
    }
    fn msg(role: &str, ts: Option<&str>, blocks: Vec<TranscriptBlock>) -> TranscriptMessage {
        msg_full(role, ts, blocks, None, None)
    }

    /// T1745: the shapes the turn-boundary rule has to tell apart need `is_meta`.
    fn msg_full(
        role: &str,
        ts: Option<&str>,
        blocks: Vec<TranscriptBlock>,
        is_meta: Option<bool>,
        fresh: Option<u64>,
    ) -> TranscriptMessage {
        TranscriptMessage {
            role: role.to_string(),
            blocks,
            timestamp: ts.map(|s| s.to_string()),
            is_meta,
            origin_kind: None,
            usage_fresh_tokens: fresh,
            usage_cache_creation: None,
            usage_cache_creation_5m: None,
            usage_cache_creation_1h: None,
            usage_cache_read: None,
            usage_input: None,
            usage_output: None,
            api_call_id: None,
            thinking_duration_ms: None,
            subtype: None,
            turn_duration_ms: None,
            turn_ended_at: None,
            turn_waiting_agents: None,
            mid_turn: None,
            tool_answers: None,
            tool_annotations: None,
        }
    }

    // --- T1710 (s829): the resumed HISTORY gets measured `+tok` too ---------------------------

    fn msg_with_usage(
        role: &str,
        ts: Option<&str>,
        blocks: Vec<TranscriptBlock>,
        fresh: Option<u64>,
    ) -> TranscriptMessage {
        msg_full(role, ts, blocks, None, fresh)
    }

    fn growths(events: &[ObservabilityEvent]) -> Vec<(u64, u32)> {
        events
            .iter()
            .filter_map(|e| match e {
                ObservabilityEvent::ContextGrowth {
                    fresh_tokens, turn, ..
                } => Some((*fresh_tokens, *turn)),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn backfill_emits_context_growth_per_historical_turn() {
        // Three turns, each: a human prompt then an assistant reply carrying usage.
        let messages = vec![
            msg("user", Some("2026-09-12T10:00:00.000Z"), vec![text_block("one")]),
            msg_with_usage(
                "assistant",
                Some("2026-09-12T10:00:01.000Z"),
                vec![text_block("a1")],
                Some(1200),
            ),
            msg("user", Some("2026-09-12T10:01:00.000Z"), vec![text_block("two")]),
            msg_with_usage(
                "assistant",
                Some("2026-09-12T10:01:01.000Z"),
                vec![text_block("a2")],
                Some(3400),
            ),
            msg(
                "user",
                Some("2026-09-12T10:02:00.000Z"),
                vec![text_block("three")],
            ),
            msg_with_usage(
                "assistant",
                Some("2026-09-12T10:02:01.000Z"),
                vec![text_block("a3")],
                Some(50),
            ),
        ];
        let out = backfill_events_from_messages("s1", &messages, None);
        assert_eq!(
            growths(&out.events),
            vec![(1200, 1), (3400, 2), (50, 3)],
            "every historical turn divider needs its own measured growth, stamped with ITS turn"
        );
    }

    #[test]
    fn backfill_emits_no_growth_without_usage() {
        // The honest case the s811 doc comment described: a transcript whose assistant lines carry
        // no usage produces NO ContextGrowth — never a zero, never a guess.
        let messages = vec![
            msg("user", Some("2026-09-12T10:00:00.000Z"), vec![text_block("one")]),
            msg(
                "assistant",
                Some("2026-09-12T10:00:01.000Z"),
                vec![text_block("a1")],
            ),
            msg_with_usage(
                "assistant",
                Some("2026-09-12T10:00:02.000Z"),
                vec![text_block("a2")],
                Some(0),
            ),
        ];
        let out = backfill_events_from_messages("s1", &messages, None);
        assert!(growths(&out.events).is_empty());
    }

    #[test]
    fn event_from_tool_block_builds_skill() {
        let input = serde_json::json!({"skill": "non-stop-mode", "args": "go"});
        let ev = event_from_tool_block("s1", "Skill", "tu1", Some(&input), 3, 111, None);
        match ev {
            ObservabilityEvent::Skill {
                skill_name,
                args,
                turn,
                timestamp,
                ..
            } => {
                assert_eq!(skill_name, "non-stop-mode");
                assert_eq!(args, "go");
                assert_eq!(turn, 3);
                assert_eq!(timestamp, 111);
            }
            _ => panic!("expected Skill"),
        }
    }

    #[test]
    fn event_from_tool_block_builds_file_read() {
        let input = serde_json::json!({"file_path": "C:/x.md", "offset": 10, "limit": 50});
        let ev = event_from_tool_block("s1", "Read", "tu2", Some(&input), 1, 222, None);
        match ev {
            ObservabilityEvent::FileRead {
                file_path,
                offset,
                limit,
                ..
            } => {
                assert_eq!(file_path, "C:/x.md");
                assert_eq!(offset, Some(10));
                assert_eq!(limit, Some(50));
            }
            _ => panic!("expected FileRead"),
        }
    }

    #[test]
    fn event_from_tool_block_builds_generic_tool_with_summary() {
        let input = serde_json::json!({"command": "ls -la", "description": "list"});
        let ev = event_from_tool_block("s1", "Bash", "tu3", Some(&input), 2, 333, None);
        match ev {
            ObservabilityEvent::Tool {
                tool_name, summary, ..
            } => {
                assert_eq!(tool_name, "Bash");
                assert_eq!(summary, "ls -la");
            }
            _ => panic!("expected Tool"),
        }
    }

    #[test]
    fn parse_iso_to_millis_valid_and_invalid() {
        assert_eq!(parse_iso_to_millis("1970-01-01T00:00:01Z"), Some(1000));
        assert!(parse_iso_to_millis("not-a-date").is_none());
    }

    #[test]
    fn backfill_counts_turns_and_skips_tool_result_only_user() {
        let messages = vec![
            msg("user", Some("2026-05-26T10:00:00Z"), vec![text_block("prompt 1")]), // turn 1
            msg(
                "assistant",
                Some("2026-05-26T10:00:01Z"),
                vec![
                    tu_block(
                        "tool_use",
                        Some("Read"),
                        Some("r1"),
                        Some(serde_json::json!({"file_path": "a.md"})),
                    ),
                    tu_block(
                        "tool_use",
                        Some("Bash"),
                        Some("b1"),
                        Some(serde_json::json!({"command": "echo hi"})),
                    ),
                ],
            ),
            // tool_result carrier (user role, no text) — must NOT advance turn
            msg(
                "user",
                Some("2026-05-26T10:00:02Z"),
                vec![tu_block("tool_result", None, Some("r1"), None)],
            ),
            msg("user", Some("2026-05-26T10:01:00Z"), vec![text_block("prompt 2")]), // turn 2
            msg(
                "assistant",
                Some("2026-05-26T10:01:01Z"),
                vec![tu_block(
                    "tool_use",
                    Some("Skill"),
                    Some("s1"),
                    Some(serde_json::json!({"skill": "x"})),
                )],
            ),
        ];
        let result = backfill_events_from_messages("sess", &messages, None);
        // s811: the tool_result carrier still does NOT advance the turn, but it now EMITS a
        // ToolResult event (result size for the trace) — 4 events, not 3.
        assert_eq!(result.events.len(), 4);
        assert_eq!(result.events[0].turn(), 1); // Read
        assert_eq!(result.events[1].turn(), 1); // Bash
        assert!(matches!(result.events[2], ObservabilityEvent::ToolResult { .. })); // r1's result
        assert_eq!(result.events[2].turn(), 1);
        assert_eq!(result.events[3].turn(), 2); // Skill
                                                // live should continue at 3 (2 completed historical turns + 1)
        assert_eq!(result.next_turn, 3);
    }

    #[test]
    fn backfill_timestamps_monotonic_with_synthetic_fallback() {
        let messages = vec![
            msg("user", None, vec![text_block("p1")]),
            msg(
                "assistant",
                None,
                vec![tu_block(
                    "tool_use",
                    Some("Bash"),
                    Some("b1"),
                    Some(serde_json::json!({"command": "a"})),
                )],
            ),
            msg(
                "assistant",
                Some("2026-05-26T10:00:00Z"),
                vec![tu_block(
                    "tool_use",
                    Some("Bash"),
                    Some("b2"),
                    Some(serde_json::json!({"command": "b"})),
                )],
            ),
            msg(
                "assistant",
                None,
                vec![tu_block(
                    "tool_use",
                    Some("Bash"),
                    Some("b3"),
                    Some(serde_json::json!({"command": "c"})),
                )],
            ),
        ];
        let result = backfill_events_from_messages("sess", &messages, None);
        let ts: Vec<i64> = result.events.iter().map(|e| e.timestamp()).collect();
        assert_eq!(ts.len(), 3);
        assert!(ts[0] < ts[1], "synthetic precedes real");
        assert!(ts[1] <= ts[2], "synthetic after real stays monotonic");
    }

    #[test]
    fn set_turn_overrides_counter() {
        let state = ObservabilityState::default();
        state.set_turn("s1", 7);
        assert_eq!(state.current_turn("s1"), 7);
        // floors at 1
        state.set_turn("s2", 0);
        assert_eq!(state.current_turn("s2"), 1);
    }

    #[test]
    fn extract_skill_events_real_jsonl_line() {
        // An empirical line from the session 213 jsonl (shortened)
        let line = r#"{"message":{"content":[{"type":"tool_use","id":"toolu_012AJCZqCRc9eEkGe68kxvLc","name":"Skill","input":{"skill":"non-stop-mode","args":"Worktree=test fresh"}}]}}"#;
        let events = extract_skill_events("test-session", line, 4, None);
        assert_eq!(events.len(), 1);
        match &events[0] {
            ObservabilityEvent::Skill {
                session_id,
                tool_use_id,
                skill_name,
                args,
                turn,
                ..
            } => {
                assert_eq!(session_id, "test-session");
                assert_eq!(tool_use_id, "toolu_012AJCZqCRc9eEkGe68kxvLc");
                assert_eq!(skill_name, "non-stop-mode");
                assert_eq!(args, "Worktree=test fresh");
                assert_eq!(*turn, 4);
            }
            _ => panic!("expected Skill variant"),
        }
    }

    #[test]
    fn extract_skill_events_skips_non_skill_tool_use() {
        // A Read tool_use, NOT a Skill - must be skipped
        let line = r#"{"message":{"content":[{"type":"tool_use","id":"toolu_1","name":"Read","input":{"file_path":"x.md"}}]}}"#;
        let events = extract_skill_events("test", line, 1, None);
        assert_eq!(events.len(), 0);
    }

    #[test]
    fn extract_skill_events_fast_bailout_no_skill_substring() {
        // A line without the "name":"Skill" substring - fast bailout (does NOT parse the JSON)
        let line = r#"{"some":"other","data":"here"}"#;
        let events = extract_skill_events("test", line, 1, None);
        assert_eq!(events.len(), 0);
    }

    #[test]
    fn extract_skill_events_handles_invalid_json() {
        // Partial / invalid JSON - silently ignored
        let line = r#"{"name":"Skill" partial"#;
        let events = extract_skill_events("test", line, 1, None);
        assert_eq!(events.len(), 0);
    }

    /// s841 point 7 (owner obs 19) — a Bash call that reads files IS a file read, in the same
    /// channel. Without this the Trace's loaded-files list stayed empty while six files went into
    /// one turn's context through `cat` and `sed -n`.
    #[test]
    fn a_bash_command_that_reads_files_emits_file_read_events() {
        let line = r#"{"message":{"content":[{"type":"tool_use","id":"toolu_bash1","name":"Bash","input":{"command":"sed -n '10,40p' src/main.rs && cat README.md"}}]}}"#;
        let events = extract_file_read_events("s1", line, 3);
        assert_eq!(events.len(), 2, "{events:?}");
        match &events[0] {
            ObservabilityEvent::FileRead {
                tool_use_id,
                file_path,
                offset,
                limit,
                scope,
                turn,
                ..
            } => {
                assert_eq!(tool_use_id, "toolu_bash1");
                assert_eq!(file_path, "src/main.rs");
                assert_eq!(*offset, Some(10));
                assert_eq!(*limit, Some(31));
                assert_eq!(scope.as_deref(), Some("lines 10-40"));
                assert_eq!(*turn, 3);
            }
            other => panic!("expected FileRead, got {other:?}"),
        }
        match &events[1] {
            ObservabilityEvent::FileRead { file_path, scope, .. } => {
                assert_eq!(file_path, "README.md");
                assert_eq!(scope.as_deref(), Some("whole"));
            }
            other => panic!("expected FileRead, got {other:?}"),
        }
    }

    /// The direction of failure: a command whose files cannot be named produces NOTHING, and the
    /// call stays a "Ran" row. A fabricated read is worse than a missing one.
    #[test]
    fn a_bash_command_that_reads_nothing_nameable_emits_no_file_read() {
        for cmd in [
            "echo hello",
            "cat > out.txt",
            "git show HEAD:src/main.rs",
            "cat logs/run-$SID.txt",
        ] {
            let line = format!(
                r#"{{"message":{{"content":[{{"type":"tool_use","id":"t1","name":"Bash","input":{{"command":"{}"}}}}]}}}}"#,
                cmd.replace('"', "\\\"")
            );
            let events = extract_file_read_events("s1", &line, 1);
            assert!(events.is_empty(), "{cmd} produced {events:?}");
        }
    }

    #[test]
    fn extract_file_read_events_real_jsonl_line() {
        let line = r#"{"message":{"content":[{"type":"tool_use","id":"toolu_013Kn3nYo6o1dE9rmCPN1gMD","name":"Read","input":{"file_path":"D:\\AI\\test\\file.md"}}]}}"#;
        let events = extract_file_read_events("test-session", line, 7);
        assert_eq!(events.len(), 1);
        match &events[0] {
            ObservabilityEvent::FileRead {
                session_id,
                tool_use_id,
                file_path,
                offset,
                limit,
                pages,
                turn,
                ..
            } => {
                assert_eq!(session_id, "test-session");
                assert_eq!(tool_use_id, "toolu_013Kn3nYo6o1dE9rmCPN1gMD");
                assert_eq!(file_path, "D:\\AI\\test\\file.md");
                assert_eq!(*offset, None);
                assert_eq!(*limit, None);
                assert_eq!(*pages, None);
                assert_eq!(*turn, 7);
            }
            _ => panic!("expected FileRead variant"),
        }
    }

    #[test]
    fn extract_file_read_events_with_offset_limit() {
        let line = r#"{"message":{"content":[{"type":"tool_use","id":"toolu_x","name":"Read","input":{"file_path":"x.md","offset":10,"limit":50}}]}}"#;
        let events = extract_file_read_events("test", line, 1);
        assert_eq!(events.len(), 1);
        match &events[0] {
            ObservabilityEvent::FileRead { offset, limit, .. } => {
                assert_eq!(*offset, Some(10));
                assert_eq!(*limit, Some(50));
            }
            _ => panic!("expected FileRead"),
        }
    }

    // --- Generic Tool extractor (T569 #19 extension) ---

    #[test]
    fn extract_tool_events_captures_bash_with_summary() {
        let line = r#"{"message":{"content":[{"type":"tool_use","id":"toolu_b","name":"Bash","input":{"command":"git status","description":"check repo"}}]}}"#;
        let events = extract_tool_events("s1", line, 3);
        assert_eq!(events.len(), 1);
        match &events[0] {
            ObservabilityEvent::Tool {
                tool_name,
                summary,
                turn,
                ..
            } => {
                assert_eq!(tool_name, "Bash");
                assert_eq!(summary, "git status");
                assert_eq!(*turn, 3);
            }
            _ => panic!("expected Tool variant"),
        }
    }

    #[test]
    fn extract_tool_events_skips_skill_and_read() {
        let skill =
            r#"{"message":{"content":[{"type":"tool_use","id":"t1","name":"Skill","input":{"skill":"x"}}]}}"#;
        let read = r#"{"message":{"content":[{"type":"tool_use","id":"t2","name":"Read","input":{"file_path":"a.md"}}]}}"#;
        assert_eq!(extract_tool_events("s1", skill, 1).len(), 0);
        assert_eq!(extract_tool_events("s1", read, 1).len(), 0);
    }

    #[test]
    fn extract_tool_events_grep_and_edit_summaries() {
        let grep = r#"{"message":{"content":[{"type":"tool_use","id":"g","name":"Grep","input":{"pattern":"TODO","output_mode":"content"}}]}}"#;
        let edit = r#"{"message":{"content":[{"type":"tool_use","id":"e","name":"Edit","input":{"file_path":"/x/y.rs","old_string":"a","new_string":"b"}}]}}"#;
        match &extract_tool_events("s1", grep, 1)[0] {
            ObservabilityEvent::Tool {
                tool_name, summary, ..
            } => {
                assert_eq!(tool_name, "Grep");
                assert_eq!(summary, "TODO");
            }
            _ => panic!("expected Tool"),
        }
        match &extract_tool_events("s1", edit, 1)[0] {
            ObservabilityEvent::Tool {
                tool_name, summary, ..
            } => {
                assert_eq!(tool_name, "Edit");
                assert_eq!(summary, "/x/y.rs");
            }
            _ => panic!("expected Tool"),
        }
    }

    // s811: the result half — size + error flag per tool_result block.
    #[test]
    fn extract_tool_result_events_string_and_array_content() {
        let s = r#"{"message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"12345"}]}}"#;
        match &extract_tool_result_events("s1", s, 2)[0] {
            ObservabilityEvent::ToolResult {
                tool_use_id,
                bytes,
                is_error,
                turn,
                ..
            } => {
                assert_eq!(tool_use_id, "t1");
                assert_eq!(*bytes, 5);
                assert!(!is_error);
                assert_eq!(*turn, 2);
            }
            _ => panic!("expected ToolResult"),
        }
        // Array-of-parts content: text lengths sum; UTF-8 bytes (accented chars are multi-byte).
        let arr = r#"{"message":{"content":[{"type":"tool_result","tool_use_id":"t2","content":[{"type":"text","text":"éèêë"},{"type":"text","text":"ab"}],"is_error":true}]}}"#;
        match &extract_tool_result_events("s1", arr, 1)[0] {
            ObservabilityEvent::ToolResult { bytes, is_error, .. } => {
                assert_eq!(*bytes, 8 + 2); // éèêë = 8 UTF-8 bytes
                assert!(is_error);
            }
            _ => panic!("expected ToolResult"),
        }
    }

    #[test]
    fn extract_tool_result_events_bails_fast_without_marker() {
        assert_eq!(
            extract_tool_result_events("s1", r#"{"type":"assistant"}"#, 1).len(),
            0
        );
        assert_eq!(
            extract_tool_result_events("s1", "not json \"type\":\"tool_result\"", 1).len(),
            0
        );
    }

    #[test]
    fn backfill_emits_tool_results_from_user_messages() {
        let msgs = vec![
            msg("user", Some("2026-08-02T10:00:00Z"), vec![text_block("do it")]),
            msg(
                "assistant",
                Some("2026-08-02T10:00:01Z"),
                vec![TranscriptBlock {
                    kind: "tool_use".into(),
                    text: None,
                    tool_use_id: Some("tu9".into()),
                    tool_name: Some("Bash".into()),
                    tool_input: Some(serde_json::json!({"command":"ls"})),
                    tool_result_content: None,
                    is_error: None,
                    signature: None,
                }],
            ),
            msg(
                "user",
                Some("2026-08-02T10:00:02Z"),
                vec![TranscriptBlock {
                    kind: "tool_result".into(),
                    text: None,
                    tool_use_id: Some("tu9".into()),
                    tool_name: None,
                    tool_input: None,
                    tool_result_content: Some("output!".into()),
                    is_error: Some(false),
                    signature: None,
                }],
            ),
        ];
        let result = backfill_events_from_messages("s1", &msgs, None);
        let tool_results: Vec<_> = result
            .events
            .iter()
            .filter(|e| matches!(e, ObservabilityEvent::ToolResult { .. }))
            .collect();
        assert_eq!(tool_results.len(), 1);
        match tool_results[0] {
            ObservabilityEvent::ToolResult {
                tool_use_id, bytes, ..
            } => {
                assert_eq!(tool_use_id, "tu9");
                assert_eq!(*bytes, 7);
            }
            _ => unreachable!(),
        }
        // A tool_result-only user message must NOT advance the turn (unchanged contract).
        assert_eq!(result.next_turn, 2);
    }

    #[test]
    fn extract_tool_events_unknown_tool_falls_back_or_empty() {
        // Unknown tool, no obvious field → still emits a Tool event (timeline complete).
        let line =
            r#"{"message":{"content":[{"type":"tool_use","id":"u","name":"MysteryTool","input":{}}]}}"#;
        let events = extract_tool_events("s1", line, 1);
        assert_eq!(events.len(), 1);
        match &events[0] {
            ObservabilityEvent::Tool {
                tool_name, summary, ..
            } => {
                assert_eq!(tool_name, "MysteryTool");
                assert_eq!(summary, "");
            }
            _ => panic!("expected Tool"),
        }
    }

    #[test]
    fn extract_tool_events_summary_collapses_newlines_and_clamps() {
        let mut long = String::from("line1\nline2 ");
        long.push_str(&"x".repeat(300));
        let input = serde_json::json!({ "command": long });
        let summary = summarize_tool_input("Bash", Some(&input));
        assert!(!summary.contains('\n'));
        assert!(summary.ends_with('…'));
        // 200 chars + ellipsis
        assert_eq!(summary.chars().count(), 201);
    }

    #[test]
    fn extract_tool_events_fast_bailout_no_tool_use() {
        let line = r#"{"type":"result","subtype":"success"}"#;
        assert_eq!(extract_tool_events("s1", line, 1).len(), 0);
    }
    // --- T1745 (s832): the two duplicate producers + the turn-boundary rule ------------------
    //
    // Every fixture below is a TRIMMED REAL record shape taken from the user's s832 transcript
    // (~/.claude/projects/...e6274133-....jsonl), not an invented one.

    fn tool_result_block(id: &str, content: &str) -> TranscriptBlock {
        let mut b = tu_block("tool_result", None, Some(id), None);
        b.tool_result_content = Some(content.to_string());
        b
    }

    fn read_block(id: &str, path: &str) -> TranscriptBlock {
        tu_block(
            "tool_use",
            Some("Read"),
            Some(id),
            Some(serde_json::json!({ "file_path": path })),
        )
    }

    #[test]
    fn a_real_prompt_starts_a_turn_but_cc_authored_user_records_do_not() {
        // Shape 1 of 4 measured in the s832 transcript: the human prompt (31 of 172).
        assert!(starts_a_turn(&msg("user", None, vec![text_block("Czesc")])));
        // Shape 2: CC's image follow-up after a Read of a PNG (12 of 172) - isMeta + "[Image:".
        let img = msg_full(
            "user",
            None,
            vec![text_block(
                "[Image: original 3024x1964, displayed at 2000x1299. Multiply coordinates by 1.51]",
            )],
            Some(true),
            None,
        );
        assert!(!starts_a_turn(&img), "an image follow-up is not a prompt");
        // Shape 3: the skill base-directory injection (1 of 172).
        let skill_inject = msg_full(
            "user",
            None,
            vec![text_block(
                "Base directory for this skill: C:/mock/.claude/skills/alpha-check",
            )],
            Some(true),
            None,
        );
        assert!(!starts_a_turn(&skill_inject));
        // Shape 4: a tool_result-only record (128 of 172).
        assert!(!starts_a_turn(&msg(
            "user",
            None,
            vec![tool_result_block("toolu_1", "ok")]
        )));
        // Assistant records never start a turn.
        assert!(!starts_a_turn(&msg("assistant", None, vec![text_block("hi")])));
    }

    #[test]
    fn an_image_read_keeps_its_loads_in_the_agents_turn() {
        // The exact s832 sequence that mis-parented the loads: prompt -> agent reads a PNG ->
        // tool_result -> CC's "[Image: ...]" user record -> the agent keeps working.
        // Before the fix the image record opened turn 2, so the Read landed under the USER's
        // next message. Everything here must stay in turn 1.
        let messages = vec![
            msg("user", None, vec![text_block("look at this image")]),
            msg("assistant", None, vec![read_block("toolu_img", "/tmp/shot.png")]),
            msg("user", None, vec![tool_result_block("toolu_img", "[image]")]),
            msg_full(
                "user",
                None,
                vec![text_block("[Image: original 3024x1964, displayed at 2000x1299.]")],
                Some(true),
                None,
            ),
            msg("assistant", None, vec![text_block("i see it")]),
        ];
        let out = backfill_events_from_messages("s1", &messages, None);
        let reads: Vec<u32> = out
            .events
            .iter()
            .filter(|e| matches!(e, ObservabilityEvent::FileRead { .. }))
            .map(|e| e.turn())
            .collect();
        assert_eq!(reads, vec![1], "the Read belongs to the turn the agent did it in");
        assert_eq!(
            out.next_turn, 2,
            "one real prompt was seen, so the next turn is 2"
        );
    }

    #[test]
    fn one_api_calls_usage_is_counted_once_however_many_block_records_repeat_it() {
        // MEASURED: CC writes one record per assistant content block (thinking / text / tool_use)
        // and repeats the SAME message.id and the SAME usage on each. In the s832 transcript 30
        // message ids appear on 3 records and 62 on 2 - the user's "everything x3".
        let line = r#"{"type":"assistant","message":{"id":"msg_01ABC","usage":{"input_tokens":2,"cache_creation_input_tokens":55078,"cache_read_input_tokens":0,"output_tokens":106,"cache_creation":{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":55078}}}}"#;
        let state = ObservabilityState::default();
        let mut accepted = 0;
        for _ in 0..3 {
            for ev in extract_context_growth_events("s1", line, 1) {
                if state.append(ev) {
                    accepted += 1;
                }
            }
        }
        assert_eq!(
            accepted, 1,
            "three block records of one API call = one growth event"
        );
        let events = state.get("s1");
        assert_eq!(events.len(), 1);
        match &events[0] {
            ObservabilityEvent::ContextGrowth {
                fresh_tokens,
                cache_creation_tokens,
                cache_creation_1h,
                cache_creation_5m,
                cache_read_tokens,
                output_tokens,
                api_call_id,
                ..
            } => {
                assert_eq!(*fresh_tokens, 55080);
                assert_eq!(*cache_creation_tokens, 55078);
                assert_eq!(*cache_creation_1h, 55078);
                assert_eq!(*cache_creation_5m, 0);
                assert_eq!(*cache_read_tokens, 0);
                assert_eq!(*output_tokens, 106);
                assert_eq!(api_call_id, "msg_01ABC");
            }
            other => panic!("expected ContextGrowth, got {other:?}"),
        }
    }

    #[test]
    fn replaying_the_same_transcript_twice_does_not_double_any_row() {
        // The other producer: the live JsonlTail and `backfill_events_from_messages` read the same
        // records, and StreamView fires the backfill on every mount. One plant, one row.
        let messages = vec![
            msg("user", None, vec![text_block("go")]),
            msg("assistant", None, vec![read_block("toolu_a", "/tmp/a.md")]),
            msg("user", None, vec![tool_result_block("toolu_a", "hello")]),
        ];
        let state = ObservabilityState::default();
        for _ in 0..2 {
            for ev in backfill_events_from_messages("s1", &messages, None).events {
                state.append(ev);
            }
        }
        let events = state.get("s1");
        let reads = events
            .iter()
            .filter(|e| matches!(e, ObservabilityEvent::FileRead { .. }))
            .count();
        let results = events
            .iter()
            .filter(|e| matches!(e, ObservabilityEvent::ToolResult { .. }))
            .count();
        assert_eq!(
            reads, 1,
            "a second pass over the same transcript must not add a row"
        );
        assert_eq!(results, 1);
    }

    #[test]
    fn append_reports_whether_the_event_was_new_so_the_caller_can_skip_the_emit() {
        let state = ObservabilityState::default();
        let ev = ObservabilityEvent::Skill {
            session_id: "s1".into(),
            tool_use_id: "tu1".into(),
            skill_name: "alpha-check".into(),
            args: String::new(),
            bytes: Some(10),
            turn: 1,
            timestamp: 1000,
        };
        assert!(state.append(ev.clone()), "first append is new");
        assert!(
            !state.append(ev),
            "the repeat is refused, so no duplicate event is emitted"
        );
        assert_eq!(state.get("s1").len(), 1);
    }

    #[test]
    fn the_identity_ignores_the_timestamp_but_separates_different_turns() {
        // The same load re-read on a second pass carries a different clock; that must not
        // create a row. A genuinely different turn must.
        let mk = |turn: u32, ts: i64| ObservabilityEvent::FileRead {
            session_id: "s1".into(),
            tool_use_id: "tu1".into(),
            file_path: "/tmp/a.md".into(),
            offset: None,
            limit: None,
            pages: None,
            scope: None,
            bytes: Some(5),
            turn,
            timestamp: ts,
        };
        assert_eq!(mk(1, 100).identity(), mk(1, 999).identity());
        assert_ne!(mk(1, 100).identity(), mk(2, 100).identity());
    }
}
