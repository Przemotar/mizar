//! T1889 (s852) - a session's scheduled wakeup, read from its transcript.
//!
//! `ScheduleWakeup` leaves a `tool_use` (`delaySeconds`, `reason`, `prompt`; `stop: true` cancels)
//! and a `tool_result` whose `toolUseResult` is `{"scheduledFor": <epoch ms>, "clampedDelaySeconds": N}`
//! (a stop: `"stopped": true`), text "Next wakeup scheduled for 15:45:00 (in 2722s)". The fire is a
//! `user` record with the prompt (MEASURED: `promptSource: "system"`, `isMeta: true`, 0.4 s late).
//! Reports the NEWEST wakeup and its fate; whether a pending one was missed is the frontend's call.

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum WakeupState {
    /// Scheduled, no turn has started since its fire time.
    Pending,
    /// A turn started at or after the fire time.
    Fired,
    /// A later `ScheduleWakeup` with `stop: true` cancelled it.
    Stopped,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct WakeupFacts {
    pub tool_use_id: String,
    pub state: WakeupState,
    /// When the wakeup was scheduled (the tool_use record), epoch ms.
    pub scheduled_at_ms: Option<u64>,
    /// When it fires, epoch ms. `None` when neither `toolUseResult` nor the text names it.
    pub fire_at_ms: Option<u64>,
    pub reason: Option<String>,
    pub prompt: Option<String>,
    /// The session's newest model call (an assistant record with usage), epoch ms - the prompt
    /// cache's clock (its TTL runs from the last call).
    pub last_model_call_ms: Option<u64>,
}

fn ts_ms(v: &serde_json::Value) -> Option<u64> {
    v.get("timestamp")
        .and_then(|t| t.as_str())
        .and_then(crate::observability::parse_iso_to_millis)
        .map(|ms| ms.max(0) as u64)
}

/// "(in 2722s)" in the tool_result text, added to the result record's own time.
fn fire_from_text(text: &str, result_ms: Option<u64>) -> Option<u64> {
    let start = text.find("(in ")? + 4;
    let rest = &text[start..];
    let secs: u64 = rest[..rest.find("s)")?].trim().parse().ok()?;
    Some(result_ms? + secs * 1000)
}

fn tool_result_text(block: &serde_json::Value) -> String {
    match block.get("content") {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Array(items)) => items
            .iter()
            .filter_map(|i| i.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// Pure: the newest wakeup in a transcript and its fate. `None` = the session never scheduled one.
pub fn wakeup_facts(content: &str) -> Option<WakeupFacts> {
    // tool_use id -> (scheduled_at, reason, prompt, is_stop)
    type Call = (Option<u64>, Option<String>, Option<String>, bool);
    let mut calls: std::collections::HashMap<String, Call> = std::collections::HashMap::new();
    let mut current: Option<WakeupFacts> = None;
    let mut last_model_call_ms: Option<u64> = None;
    for line in content.lines() {
        let wake_line = line.contains("ScheduleWakeup") || calls.keys().any(|id| line.contains(id.as_str()));
        let assistant_usage = line.contains("\"type\":\"assistant\"") && line.contains("\"usage\"");
        let turn_start = current.as_ref().is_some_and(|c| c.state == WakeupState::Pending)
            && line.contains("\"type\":\"user\"");
        if !(wake_line || assistant_usage || turn_start) {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let ts = ts_ms(&v);
        let Some(msg) = v.get("message") else { continue };
        match v.get("type").and_then(|t| t.as_str()) {
            Some("assistant") => {
                if msg.get("usage").is_some() && ts.is_some() {
                    last_model_call_ms = last_model_call_ms.max(ts);
                }
                for b in msg
                    .get("content")
                    .and_then(|c| c.as_array())
                    .into_iter()
                    .flatten()
                {
                    if b.get("type").and_then(|t| t.as_str()) != Some("tool_use")
                        || b.get("name").and_then(|n| n.as_str()) != Some("ScheduleWakeup")
                    {
                        continue;
                    }
                    let Some(id) = b.get("id").and_then(|i| i.as_str()) else {
                        continue;
                    };
                    let input = b.get("input");
                    let s = |k: &str| {
                        input
                            .and_then(|i| i.get(k))
                            .and_then(|x| x.as_str())
                            .map(str::to_string)
                    };
                    let stop = input.and_then(|i| i.get("stop")).and_then(|x| x.as_bool()) == Some(true);
                    calls.insert(id.to_string(), (ts, s("reason"), s("prompt"), stop));
                }
            }
            Some("user") => {
                let blocks = msg.get("content").and_then(|c| c.as_array());
                let results: Vec<&serde_json::Value> = blocks
                    .into_iter()
                    .flatten()
                    .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("tool_result"))
                    .collect();
                if results.is_empty() {
                    // A turn starts: the pending wakeup fired if this is at or after its time.
                    if let (Some(c), Some(t)) = (current.as_mut(), ts) {
                        if c.state == WakeupState::Pending && c.fire_at_ms.is_some_and(|f| t >= f) {
                            c.state = WakeupState::Fired;
                        }
                    }
                    continue;
                }
                for b in results {
                    let Some(id) = b.get("tool_use_id").and_then(|i| i.as_str()) else {
                        continue;
                    };
                    let Some((scheduled_at, reason, prompt, stop)) = calls.get(id).cloned() else {
                        continue;
                    };
                    if b.get("is_error").and_then(|e| e.as_bool()) == Some(true) {
                        continue; // not scheduled, nothing replaced
                    }
                    let tur = v.get("toolUseResult");
                    let stopped =
                        stop || tur.and_then(|t| t.get("stopped")).and_then(|s| s.as_bool()) == Some(true);
                    if stopped {
                        if let Some(c) = current.as_mut() {
                            if c.state == WakeupState::Pending {
                                c.state = WakeupState::Stopped;
                            }
                        }
                        continue;
                    }
                    let fire_at_ms = tur
                        .and_then(|t| t.get("scheduledFor"))
                        .and_then(|x| x.as_u64())
                        .filter(|ms| *ms > 0)
                        .or_else(|| fire_from_text(&tool_result_text(b), ts));
                    current = Some(WakeupFacts {
                        tool_use_id: id.to_string(),
                        state: WakeupState::Pending,
                        scheduled_at_ms: scheduled_at,
                        fire_at_ms,
                        reason,
                        prompt,
                        last_model_call_ms: None,
                    });
                }
            }
            _ => {}
        }
    }
    current.map(|mut c| {
        c.last_model_call_ms = last_model_call_ms;
        c
    })
}

/// The newest wakeup of a session, from its transcript. `None` when the session has no
/// transcript yet or never scheduled one.
#[tauri::command]
pub async fn session_wakeup(working_dir: String, session_id: String) -> Result<Option<WakeupFacts>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(path) = crate::resume::transcript_path(&working_dir, &session_id) else {
            return Ok(None);
        };
        match std::fs::read_to_string(&path) {
            Ok(content) => Ok(wakeup_facts(&content)),
            Err(_) => Ok(None),
        }
    })
    .await
    .map_err(|e| format!("spawn_blocking join: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A real session's records (`tests/fixtures/wakeup-session-s852.jsonl`): schedule, result, fire,
    /// a replacement, its result, a stop, its result.
    const FIXTURE: &str = include_str!("../tests/fixtures/wakeup-session-s852.jsonl");

    fn first(n: usize) -> String {
        FIXTURE.lines().take(n).collect::<Vec<_>>().join("\n")
    }

    #[test]
    fn a_scheduled_wakeup_is_pending_with_its_fire_time_reason_and_prompt() {
        let f = wakeup_facts(&first(2)).expect("scheduled");
        assert_eq!(f.state, WakeupState::Pending);
        assert_eq!(f.fire_at_ms, Some(1_790_257_500_000)); // 2026-09-24 13:45:00Z = 15:45 CEST
        assert!(f.reason.as_deref().unwrap().starts_with("Owner away"));
        assert!(f.prompt.as_deref().unwrap().starts_with("Wakeup s852"));
        assert!(f.last_model_call_ms.is_some());
    }

    #[test]
    fn the_turn_it_starts_marks_it_fired() {
        assert_eq!(wakeup_facts(&first(3)).unwrap().state, WakeupState::Fired);
    }

    #[test]
    fn a_later_wakeup_replaces_it_and_the_newest_wins() {
        let f = wakeup_facts(&first(5)).unwrap();
        assert_eq!(f.state, WakeupState::Pending);
        assert_eq!(f.fire_at_ms, Some(1_790_261_820_000)); // 16:57
        assert!(f.reason.as_deref().unwrap().starts_with("Owner not back"));
    }

    #[test]
    fn stop_true_cancels_it() {
        assert_eq!(wakeup_facts(FIXTURE).unwrap().state, WakeupState::Stopped);
    }

    #[test]
    fn the_text_is_the_fallback_when_the_structured_result_is_absent() {
        assert_eq!(
            fire_from_text("Next wakeup scheduled for 15:45:00 (in 2722s).", Some(1_000)),
            Some(2_723_000)
        );
        let no_tur: String = first(2).replace("\"toolUseResult\"", "\"x\"");
        let f = wakeup_facts(&no_tur).unwrap();
        // the result record's time + 2722 s
        assert!(f.fire_at_ms.is_some());
        assert_ne!(f.fire_at_ms, Some(1_790_257_500_000));
    }

    #[test]
    fn no_wakeup_is_none() {
        assert_eq!(
            wakeup_facts("{\"type\":\"user\",\"message\":{\"content\":\"hi\"}}"),
            None
        );
    }
}
