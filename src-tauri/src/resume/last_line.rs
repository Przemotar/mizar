//! mizar-running-list: the first line of a session's last message, for the sidebar rows.
use super::listing::strip_cc_wrapper_markup;
use super::transcript::transcript_path;

/// mizar-running-list (his pick 27.11, point 4): the first line of a session's last message, for the
/// sidebar row, so a "your turn" row says at a glance whether it is done or asks something. The
/// tail of the transcript only (256 KB), cached by the file's length and mtime: the sidebar asks
/// every few seconds and transcripts grow to tens of MB.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct SessionLastLine {
    pub uuid: String,
    pub line: Option<String>,
    /// B682: when the session last reached the model (its newest main-thread assistant row with
    /// usage in the tail), epoch ms; the status line's, sidebar's and composer's one clock.
    pub last_request_ms: Option<i64>,
}

/// B682: the newest main-thread request in `tail`: an assistant row, not a subagent's, whose usage is
/// non-zero (a local `<synthetic>` row asks nothing of the model).
pub(crate) fn last_request_from_tail(tail: &str) -> Option<i64> {
    tail.lines().rev().find_map(|row| {
        let row = row.trim();
        if crate::transcript_records::is_api_request_line(row) || !row.contains("\"assistant\"") {
            return None;
        }
        let v: serde_json::Value = serde_json::from_str(row).ok()?;
        super::state::main_thread_ctx_tokens(&v)?;
        super::state::line_timestamp_ms(row)
    })
}

const LAST_LINE_TAIL: u64 = 256 * 1024;

/// The first non-empty line of the newest assistant text in `tail` (whole JSONL rows only).
pub(crate) fn last_line_from_tail(tail: &str) -> Option<String> {
    for row in tail.lines().rev() {
        let row = row.trim();
        // a copy of the request (api-request-blob) is not the conversation (B208)
        if crate::transcript_records::is_api_request_line(row) || !row.contains("\"assistant\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(row) else {
            continue;
        };
        if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
            continue;
        }
        let Some(arr) = v
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_array())
        else {
            continue;
        };
        let text = arr
            .iter()
            .filter(|b| b.get("type").and_then(|t| t.as_str()) == Some("text"))
            .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
            .rfind(|t| !strip_cc_wrapper_markup(t).is_empty());
        if let Some(t) = text {
            // lines first (the markup strip collapses whitespace), then each line cleaned
            let first = t
                .lines()
                .map(|l| {
                    strip_cc_wrapper_markup(l)
                        .trim_start_matches(['#', '*', '-', '>', ' '])
                        .trim()
                        .to_string()
                })
                .find(|l| !l.is_empty())?;
            return Some(crate::resume::truncate_120(&first)); // I0053: the rows' one cut
        }
    }
    None
}

#[tauri::command]
pub async fn session_last_lines(items: Vec<(String, String)>) -> Result<Vec<SessionLastLine>, String> {
    // I0051: the tail's answer kept beside the file's length and mtime (scan_cache's Memo)
    static TAILS: super::scan_cache::Memo<(Option<String>, Option<i64>)> = super::scan_cache::Memo::new();
    tauri::async_runtime::spawn_blocking(move || {
        items
            .into_iter()
            .filter_map(|(dir, uuid)| {
                let path = transcript_path(&dir, &uuid).ok().filter(|p| p.is_file())?;
                let (line, last_request_ms) = TAILS.get(&path, |path| {
                    let tail = super::listing::read_tail_text(path, LAST_LINE_TAIL);
                    let rows = tail
                        .as_ref()
                        .map(|(text, start)| super::listing::whole_rows(text, *start));
                    (
                        rows.and_then(last_line_from_tail),
                        rows.and_then(last_request_from_tail),
                    )
                });
                Some(SessionLastLine {
                    uuid,
                    line,
                    last_request_ms,
                })
            })
            .collect()
    })
    .await
    .map_err(|e| format!("session last lines: {e}"))
}

#[cfg(test)]
mod last_line_tests {
    use super::last_line_from_tail;

    #[test]
    fn the_newest_assistant_text_gives_its_first_line_without_markdown_marks() {
        let tail = [
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Old answer."}]}}"#,
            r#"{"type":"user","message":{"content":"next please"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"}]}}"#,
            r###"{"type":"assistant","message":{"content":[{"type":"text","text":"\n## Done: all 14 tests pass.\nDetails follow."}]}}"###,
            r#"{"type":"system","subtype":"turn_duration"}"#,
        ]
        .join("\n");
        assert_eq!(
            last_line_from_tail(&tail).as_deref(),
            Some("Done: all 14 tests pass.")
        );
    }

    #[test]
    fn no_assistant_text_is_none_and_a_long_line_is_cut() {
        assert_eq!(
            last_line_from_tail(r#"{"type":"user","message":{"content":"hi"}}"#),
            None
        );
        let long = format!(
            r#"{{"type":"assistant","message":{{"content":[{{"type":"text","text":"{}"}}]}}}}"#,
            "a".repeat(300)
        );
        assert_eq!(last_line_from_tail(&long).map(|s| s.chars().count()), Some(118));
    }
}

#[cfg(test)]
mod last_request_tests {
    use super::last_request_from_tail;

    /// B682: the newest main-thread request, not a subagent's, not a local row, not a later user line.
    #[test]
    fn the_newest_main_thread_request_is_the_clock() {
        let tail = [
            r#"{"type":"assistant","timestamp":"2026-11-27T22:10:00.000Z","message":{"model":"claude-opus-5-5","usage":{"input_tokens":5,"cache_read_input_tokens":90000}}}"#,
            r#"{"type":"assistant","timestamp":"2026-11-27T22:17:00.000Z","message":{"model":"claude-opus-5-5","usage":{"input_tokens":3,"cache_read_input_tokens":91000}}}"#,
            r#"{"type":"assistant","isSidechain":true,"timestamp":"2026-11-27T22:20:00.000Z","message":{"usage":{"input_tokens":9}}}"#,
            r#"{"type":"assistant","timestamp":"2026-11-27T22:21:00.000Z","message":{"model":"<synthetic>","usage":{"input_tokens":0}}}"#,
            r#"{"type":"user","timestamp":"2026-11-27T22:30:00.000Z","message":{"content":"<local-command-stdout></local-command-stdout>"}}"#,
        ]
        .join("\n");
        let want = chrono::DateTime::parse_from_rfc3339("2026-11-27T22:17:00.000Z")
            .unwrap()
            .timestamp_millis();
        assert_eq!(last_request_from_tail(&tail), Some(want));
        assert_eq!(
            last_request_from_tail(r#"{"type":"user","message":{"content":"hi"}}"#),
            None
        );
    }
}
