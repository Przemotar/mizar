//! s813-batch — integration test for `subagent_usage` against a COMMITTED fixture projects tree.
//!
//! The unit tests in `src/subagent.rs` build temp trees; this one runs the public `subagent_usage_in_root`
//! seam over `tests/fixtures/subagent-tree/`, which mirrors the real on-disk layout verified on this
//! machine:
//!
//! ```text
//! <projects_root>/C--Fixture-proj/<SESSION>/subagents/agent-<hash>.{jsonl,meta.json}
//! ```
//!
//! It pins the exact returned shape a regression would silently change (token sums incl. cache, the
//! agentId as child_session_id, the transcript model winning over the coarse meta alias, and the
//! reliably-derived nested child_count).

use std::path::PathBuf;

use claude_launcher_lib::subagent::subagent_usage_in_root;

fn fixture_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("subagent-tree")
}

const SESSION: &str = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

#[test]
fn resolves_the_fixture_subagent_with_the_documented_shape() {
    let u = subagent_usage_in_root(&fixture_root(), SESSION, "toolu_FIXTUREPARENT")
        .expect("resolution must not error")
        .expect("the dispatched fixture subagent must resolve");

    // agentId is the child identifier (the transcript reuses the parent sessionId).
    assert_eq!(u.child_session_id.as_deref(), Some("a1b2c3d4e5f6"));
    // output = 30 + 220
    assert_eq!(u.output_tokens, 250);
    // input side = Σ(input + cache_read + cache_creation) = (4+0+52000) + (6+110000+0)
    assert_eq!(u.input_tokens, 4 + 52000 + 6 + 110000);
    assert_eq!(u.cache_creation_tokens, 52000);
    assert_eq!(u.cache_read_tokens, 110000);
    // real transcript model id wins over meta's coarse "opus"
    assert_eq!(u.model.as_deref(), Some("claude-opus-4-8"));
    assert_eq!(u.agent_type.as_deref(), Some("general-purpose"));
    assert_eq!(u.spawn_depth, 1);
    // the depth-1 agent dispatched toolu_FIXTURECHILD, which has its own meta in the same dir.
    assert_eq!(u.child_count, 1);
    // newest timestamp in the transcript → epoch millis.
    assert!(u.last_activity_ms > 0);
}

#[test]
fn a_wrong_session_id_is_none_not_error() {
    let out = subagent_usage_in_root(
        &fixture_root(),
        "00000000-0000-4000-8000-000000000000",
        "toolu_FIXTUREPARENT",
    )
    .expect("must not error");
    assert_eq!(out, None);
}

#[test]
fn path_traversal_in_session_id_is_rejected() {
    let err = subagent_usage_in_root(&fixture_root(), "../../../etc", "toolu_x").unwrap_err();
    assert!(!err.is_empty());
}
