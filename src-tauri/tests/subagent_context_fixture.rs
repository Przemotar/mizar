//! T1888 (s852) — the subagent Context panel's numbers against a trimmed REAL worker transcript.
//!
//! `tests/fixtures/subagent-real/` holds the first 70 lines of the s852 launcher worker's transcript
//! (`agent-ad2da50c…`): structure, ids, tool names, timestamps and usage numbers are real; free text
//! is replaced by filler (at most 300 chars per string) and each image keeps only its PNG header.
//! The expected figures were computed independently with a Python pass over the same file.
//! (The full transcript measured 491 calls, context 824,298, cache writes 819,247, 25 images,
//! tool-result text 945,612 chars - Bash 682,743, Read 211,738 - matching the orchestrator's s852
//! hand count taken a few calls earlier.)

use std::path::PathBuf;

use claude_launcher_lib::subagent_context::subagent_observability_in_root;

const SESSION: &str = "ffffffff-1111-4222-8333-444444444444";
const AGENT: &str = "ad2da50cc68565dd0";

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("subagent-real")
}

#[test]
fn the_breakdown_matches_the_independent_count() {
    let o = subagent_observability_in_root(&root(), SESSION, AGENT).expect("fixture resolves");
    let c = &o.context;
    assert_eq!(c.api_calls, 11);
    assert_eq!(c.current, Some(57_462));
    assert_eq!(c.peak, Some(57_462));
    assert_eq!(c.start, Some(23_772));
    assert_eq!(c.cache_writes, 52_537);
    assert_eq!(c.output_tokens, 4_196);
    assert_eq!(c.growth.len(), 11);
    assert_eq!(c.growth.first().map(|p| p.context), Some(23_772));
    assert!(c.growth.iter().all(|p| p.ts_ms.is_some()));
    // the agent's own output
    assert_eq!(c.text_chars, 68);
    assert_eq!(c.thinking_chars, Some(1_052));
    assert_eq!(c.tool_input_chars, 4_106);
    // tool results as text, per tool, heaviest first
    assert_eq!(c.tool_result_chars, 4_678);
    let tools: Vec<(&str, u64)> = c
        .tool_results
        .iter()
        .map(|t| (t.tool.as_str(), t.chars))
        .collect();
    assert_eq!(&tools[..3], &[("Bash", 3_178), ("Read", 900), ("Grep", 600)]);
    // images: two screenshots read by the worker, 1049x64 and 1061x465
    assert_eq!(c.images, 2);
    assert_eq!(c.images_unsized, 0);
    assert_eq!(c.image_tokens_est, Some(90 + 658));
    assert_eq!(c.brief_chars, Some(300));
}

#[test]
fn events_come_from_the_session_parser_under_the_subagent_key() {
    let o = subagent_observability_in_root(&root(), SESSION, AGENT).expect("fixture resolves");
    assert_eq!(o.session_key, format!("subagent:{AGENT}"));
    assert!(!o.events.is_empty());
    let json = serde_json::to_value(&o.events).unwrap();
    let kinds: Vec<&str> = json
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["kind"].as_str())
        .collect();
    assert!(kinds.contains(&"tool"), "tool events: {kinds:?}");
    assert!(kinds.contains(&"tool_result"), "tool_result events: {kinds:?}");
    assert!(
        kinds.contains(&"context_growth"),
        "context_growth events: {kinds:?}"
    );
    assert!(json
        .as_array()
        .unwrap()
        .iter()
        .all(|e| e["session_id"] == format!("subagent:{AGENT}")));
}

#[test]
fn an_unknown_agent_is_the_not_found_error() {
    let e = subagent_observability_in_root(&root(), SESSION, "nope").unwrap_err();
    assert!(e.starts_with("SUBAGENT_TRANSCRIPT_NOT_FOUND:"), "{e}");
}
