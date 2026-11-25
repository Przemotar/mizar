//! B208 (cc-update 2.1.300): Claude Code 2.1.300 writes the request behind every turn into the
//! session transcript - `api-request-shape` (system prompt + tools, per hash), `api-request`
//! (parameters, cache control, which query) and `api-request-blob` (a COPY of each message sent,
//! `message: {role, content}`, user / assistant / system). MEASURED on real 2.1.300 files: about a
//! quarter of a transcript, in subagent files too, every line starting `{"type":"api-request`.
//! A reader that takes any record with a `message` for a conversation message shows each turn
//! twice; these two checks keep them out.

use serde_json::Value;

/// The raw-line check, before any parse (a shape line is ~95 KB). Claude Code writes `type` first.
pub(crate) fn is_api_request_line(line: &str) -> bool {
    line.trim_start().starts_with("{\"type\":\"api-request")
}

/// The parsed check, whatever the key order.
pub(crate) fn is_api_request_record(v: &Value) -> bool {
    v.get("type")
        .and_then(|t| t.as_str())
        .is_some_and(|t| t.starts_with("api-request"))
}

#[cfg(test)]
pub(crate) mod fixture {
    /// Real 2.1.300 record shapes (mock text): a user prompt, the request records Claude Code
    /// writes around it, the assistant's tool call, the blobs copying the call and its result, the
    /// real result, then the answer.
    pub(crate) const TRANSCRIPT_2_1_300: &str = concat!(
        r#"{"type":"user","uuid":"u1","timestamp":"2026-10-15T08:00:00.000Z","sessionId":"s","message":{"role":"user","content":"list the files"}}"#,
        "\n",
        r#"{"type":"api-request-shape","sessionId":"s","shapeHash":"h1","shape":{"system":[{"type":"text","text":"You are Claude Code"}],"tools":[{"name":"Bash"}]},"timestamp":"2026-10-15T08:00:00.100Z","version":"2.1.300"}"#,
        "\n",
        r#"{"type":"api-request-blob","sessionId":"s","hash":"b1","message":{"role":"user","content":[{"type":"text","text":"list the files"}]}}"#,
        "\n",
        r#"{"type":"api-request-blob","sessionId":"s","hash":"b0","message":{"role":"system","content":[{"type":"text","text":"<system-reminder>mock</system-reminder>"}]}}"#,
        "\n",
        r#"{"type":"api-request","sessionId":"s","id":"r1","timestamp":"2026-10-15T08:00:00.200Z","version":"2.1.300","querySource":"repl_main_thread","shapeHash":"h1","params":{"model":"claude-haiku-5-5"},"keep":0,"tail":["b1"],"cacheControl":[],"requestDigest":"d1"}"#,
        "\n",
        r#"{"type":"assistant","uuid":"a1","timestamp":"2026-10-15T08:00:01.000Z","sessionId":"s","message":{"id":"m1","role":"assistant","model":"claude-opus-5-5","content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"ls"}}]}}"#,
        "\n",
        r#"{"type":"api-request-blob","sessionId":"s","hash":"b2","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"ls"}}]}}"#,
        "\n",
        r#"{"type":"api-request-blob","sessionId":"s","hash":"b3","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"a.txt"}]}}"#,
        "\n",
        r#"{"type":"user","uuid":"u2","timestamp":"2026-10-15T08:00:02.000Z","sessionId":"s","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"a.txt"}]}}"#,
        "\n",
        r#"{"type":"assistant","uuid":"a2","timestamp":"2026-10-15T08:00:03.000Z","sessionId":"s","message":{"id":"m2","role":"assistant","model":"claude-opus-5-5","content":[{"type":"text","text":"One file: a.txt"}]}}"#,
        "\n",
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b208_the_request_records_are_recognised_raw_and_parsed() {
        let lines: Vec<&str> = fixture::TRANSCRIPT_2_1_300.lines().collect();
        let raw: Vec<bool> = lines.iter().map(|l| is_api_request_line(l)).collect();
        assert_eq!(
            raw,
            [false, true, true, true, true, false, true, true, false, false]
        );
        for l in &lines {
            let v: Value = serde_json::from_str(l).expect("fixture line parses");
            assert_eq!(is_api_request_record(&v), is_api_request_line(l), "{l}");
        }
        assert!(is_api_request_record(
            &serde_json::json!({"sessionId": "s", "type": "api-request-blob"})
        ));
        assert!(!is_api_request_record(&serde_json::json!({"type": "assistant"})));
    }

    // FAILS BEFORE: the resume replay (and the subagent viewer, which uses the same parser) gave
    // each blob as a message with role "api-request-blob", the copied tool call included.
    #[test]
    fn b208_the_resume_replay_shows_each_turn_once() {
        let lines = fixture::TRANSCRIPT_2_1_300.lines().map(|l| Ok(l.to_string()));
        let msgs = crate::resume::parse_transcript_lines(lines).expect("parses");
        let roles: Vec<&str> = msgs.iter().map(|m| m.role.as_str()).collect();
        assert_eq!(roles, ["user", "assistant", "user", "assistant"], "{roles:?}");
    }

    // FAILS BEFORE: the last `"model":"` was the side request's params.
    #[test]
    fn b208_the_resumed_model_comes_from_the_conversation_not_a_request() {
        let tail = format!(
            "{}{}\n",
            fixture::TRANSCRIPT_2_1_300,
            r#"{"type":"api-request","sessionId":"s","id":"r2","querySource":"side_question","params":{"model":"claude-haiku-5-5"}}"#
        );
        assert_eq!(
            crate::resume::parse_last_model(&tail).as_deref(),
            Some("claude-opus-5-5")
        );
    }

    // FAILS BEFORE: a blob copy of the Artifact call came in as a second use without a time.
    #[test]
    fn b208_artifact_calls_are_not_doubled_by_their_blob_copy() {
        let call = r#"{"type":"assistant","uuid":"a9","timestamp":"2026-10-15T08:05:00.000Z","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_9","name":"Artifact","input":{"file_path":"/mock/alpha/page.html"}}]}}"#;
        let blob = r#"{"type":"api-request-blob","sessionId":"s","hash":"b9","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_9","name":"Artifact","input":{"file_path":"/mock/alpha/page.html"}}]}}"#;
        let got = crate::session_artifacts::filter_transcript([call, blob].into_iter());
        let uses: Vec<_> = got.records.iter().filter(|r| r.kind == "use").collect();
        assert_eq!(uses.len(), 1, "{:?}", got.records.len());
        assert!(uses[0].timestamp.is_some());
    }
}
