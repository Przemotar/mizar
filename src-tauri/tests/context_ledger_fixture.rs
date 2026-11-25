//! T1838 SPEC v2 (s853) — the Context panel's ledger against a synthesized, real-shaped transcript.
//!
//! `tests/fixtures/context-ledger/session.jsonl` carries no private content: every record has the
//! shape Claude Code writes (one assistant record per content block with the usage repeated,
//! attachments, a queued prompt, a task notification, a skill body, a PNG header), and the usage is
//! built so every delta = round(new item chars / 2.5) + the previous request's output_tokens
//! + image tokens. The file's true chars-per-token is therefore 2.5.

use claude_launcher_lib::context_ledger::{context_ledger, ContextLedger};

fn ledger() -> ContextLedger {
    let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("context-ledger")
        .join("session.jsonl");
    context_ledger(&std::fs::read_to_string(path).expect("fixture"))
}

#[test]
fn requests_are_grouped_by_message_id_with_measured_totals_and_deltas() {
    let l = ledger();
    // 11 assistant records, 6 API calls.
    let ids: Vec<&str> = l.requests.iter().map(|r| r.api_call_id.as_str()).collect();
    assert_eq!(ids, ["msg_A", "msg_B", "msg_C", "msg_D", "msg_E", "msg_F"]);
    let totals: Vec<u64> = l.requests.iter().map(|r| r.total).collect();
    assert_eq!(totals, [6000, 6966, 14646, 14762, 16000, 18767]);
    let deltas: Vec<i64> = l.requests.iter().map(|r| r.delta).collect();
    assert_eq!(deltas, [6000, 966, 7680, 116, 1238, 2767]);
    assert_eq!(l.requests[4].output, 700);
}

#[test]
fn turns_count_typed_and_queued_prompts_and_sum_their_deltas() {
    let l = ledger();
    let turns: Vec<(u32, bool, i64, u32, u64)> = l
        .turns
        .iter()
        .map(|t| (t.turn, t.queued, t.delta, t.requests, t.end_total))
        .collect();
    // turn 1 = requests 1-2 (request 0 is the start), turn 2 = request 3, turn 3 (queued) = 4-5.
    assert_eq!(
        turns,
        [
            (1, false, 8646, 2, 14646),
            (2, false, 116, 1, 14762),
            (3, true, 4005, 2, 18767)
        ]
    );
    assert_eq!(
        l.turns[0].first_words,
        "Please check the build config and run the"
    );
    assert_eq!(l.turns[2].first_words, "also check the changelog");
    // The task notification is an item, never a turn.
    assert!(l.requests[5]
        .items
        .iter()
        .any(|i| i.kind == "agent_result" && i.label.contains("Review changelog")));
}

#[test]
fn calibration_recovers_the_files_chars_per_token_from_measured_deltas() {
    let c = ledger().calibration;
    assert!(c.calibrated);
    assert_eq!(c.n, 5);
    assert!(
        (c.chars_per_token - 2.5).abs() < 0.03,
        "fitted {}",
        c.chars_per_token
    );
}

#[test]
fn the_items_explain_each_delta() {
    let l = ledger();
    for r in &l.requests[1..] {
        let pct = r.explained as f64 / r.delta as f64;
        assert!(
            (0.97..=1.03).contains(&pct),
            "request {} explains {:.2} of {}",
            r.idx,
            pct,
            r.delta
        );
    }
    // The jump: request 2 is dominated by the Bash result (19,000 chars / 2.5).
    let top = &l.requests[2].items[0];
    assert_eq!(
        (top.kind.as_str(), top.label.as_str(), top.chars),
        ("bash", "Run the test suite", 19_000)
    );
    assert!((7550..=7650).contains(&top.est_tokens));
    // A Read result is labelled with its path relative to the session's folder and keeps the path.
    let read = l.requests[1].items.iter().find(|i| i.kind == "read").unwrap();
    assert_eq!(read.label, "src/config.ts");
    assert_eq!(read.path.as_deref(), Some("/work/demo/src/config.ts"));
    // An image in a tool result costs width x height / 750.
    let img = l.requests[5].items.iter().find(|i| i.kind == "image").unwrap();
    assert_eq!((img.est_tokens, img.basis.as_str()), (1500, "image"));
    // The skill body and the hook output are their own kinds.
    assert!(l.requests[4]
        .items
        .iter()
        .any(|i| i.kind == "skill" && i.label == "skill body: release"));
    assert!(l.requests[3]
        .items
        .iter()
        .any(|i| i.kind == "hook" && i.label == "hook UserPromptSubmit"));
    // A hook_success record is not model input.
    assert!(l.requests[0].items.iter().filter(|i| i.kind == "hook").count() == 1);
}

#[test]
fn the_agents_own_output_is_an_item_split_from_the_measured_output_tokens() {
    let l = ledger();
    let own: Vec<(&str, u64)> = l.requests[5]
        .items
        .iter()
        .filter(|i| i.kind == "own_output")
        .map(|i| (i.label.as_str(), i.est_tokens))
        .collect();
    assert_eq!(own.len(), 3);
    assert_eq!(own.iter().map(|(_, t)| t).sum::<u64>(), 700);
    assert!(own
        .iter()
        .any(|(l, _)| *l == "tool input: Agent Review changelog"));
    assert!(own.iter().any(|(l, _)| *l == "thinking"));
    assert!(l.requests[5]
        .items
        .iter()
        .filter(|i| i.kind == "own_output")
        .all(|i| i.basis == "output_share"));
    // Request 0 has no previous output.
    assert!(l.requests[0].items.iter().all(|i| i.kind != "own_output"));
}

#[test]
fn the_start_breaks_down_request_0_with_files_parts_prompt_and_tool_schemas() {
    let s = ledger().startup;
    assert_eq!(s.total, 6000);
    let files: Vec<(&str, &str, u64)> = s
        .files
        .iter()
        .map(|f| (f.path.as_str(), f.file_type.as_str(), f.chars))
        .collect();
    assert_eq!(
        files,
        [
            ("/work/demo/CLAUDE.md", "Project", 1200),
            ("/home/user/.claude/CLAUDE.md", "User", 600)
        ]
    );
    assert_eq!(s.files[0].est_tokens, 480);
    assert!(!s.instructions_uuid.is_empty());
    let labels: Vec<&str> = s.parts.iter().map(|p| p.label.as_str()).collect();
    assert_eq!(labels, ["skill_listing", "hook context", "your first message"]);
    assert_eq!(s.parts[0].chars, 900);
    assert_eq!(s.parts[0].group, "skills");
    // "You are a coding agent in a desktop launcher." + "Be brief."
    assert_eq!(s.system_prompt_chars, 54);
    // Tool schemas: the whole JSON of each tool, heaviest first.
    let schemas: Vec<(&str, u64)> = s
        .tool_schemas
        .iter()
        .map(|t| (t.name.as_str(), t.chars))
        .collect();
    assert_eq!(schemas, [("Bash", 1068), ("Read", 530)]);
    // residual = measured total - visible estimate (+-25 %), i.e. what the transcript does not carry.
    assert!(s.residual_lo < s.residual_hi && s.residual_hi < s.total);
}

#[test]
fn heaviest_ranks_session_wide_items_with_their_loads() {
    let h = ledger().heavy;
    assert_eq!(h[0].kind, "bash");
    assert_eq!(h[0].loads, 1);
    let prompts = h.iter().find(|x| x.label == "your prompts (all turns)").unwrap();
    assert_eq!(prompts.loads, 2);
    let own_thinking = h
        .iter()
        .find(|x| x.kind == "own_output" && x.label == "thinking")
        .unwrap();
    assert_eq!(own_thinking.loads, 2);
}
