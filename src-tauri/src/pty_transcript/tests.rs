/// L13: the fresh-dir start-up screen of CC 2.1.273 (captured live; path redacted). `accept.mjs`
/// on a fresh dir depends on it: None here hangs on "session not started".
#[test]
fn the_2_1_273_fresh_dir_trust_dialog_is_read_and_driven() {
    let screen = include_str!("../../tests/fixtures/pty-screens/trust-dialog-2.1.273.txt");
    assert!(
        looks_like_trust_prompt(screen),
        "{}",
        trust_prompt_diagnosis(screen)
    );
    assert_eq!(
        trust_prompt_drive(screen),
        Some(TrustDrive::MoveDownThenConfirm(1)),
        "{}",
        trust_prompt_diagnosis(screen)
    );
}
// s790: the forwarding filter.
use super::should_emit_transcript_line as emit;

#[test]
fn forwards_the_live_permission_mode() {
    // Written on every shift-tab / /permissions; dropped before s790.
    let line = r#"{"type":"permission-mode","permissionMode":"acceptEdits","sessionId":"x"}"#;
    assert!(emit(line).is_some());
}

#[test]
fn forwards_only_the_useful_attachment_types() {
    // A tool call a hook REFUSED — the terminal shows it, the launcher showed nothing.
    let blocked = r#"{"type":"attachment","attachment":{"type":"hook_blocking_error","hookName":"guard","blockingError":"nope"}}"#;
    assert!(emit(blocked).is_some(), "hook_blocking_error must reach the UI");

    let truncated =
        r#"{"type":"attachment","attachment":{"type":"read_truncation_notice","banner":"output truncated"}}"#;
    assert!(emit(truncated).is_some());

    // …and NOT the 20 prompt-plumbing types. task_reminder alone is 14 714 lines in the
    // corpus; forwarding the whole channel would be strictly worse than the old silence.
    for noise in [
        r#"{"type":"attachment","attachment":{"type":"task_reminder"}}"#,
        r#"{"type":"attachment","attachment":{"type":"skill_listing"}}"#,
        r#"{"type":"attachment","attachment":{"type":"deferred_tools_delta"}}"#,
    ] {
        assert!(
            emit(noise).is_none(),
            "prompt plumbing must stay filtered: {noise}"
        );
    }
}

// B487: the shape 2.1.319 writes for a SessionStart hook's text (neutral words): forwarded slim,
// capped; a tool call's hook success stays dropped.
#[test]
fn b487_a_session_start_hooks_text_is_forwarded_slim_and_capped() {
    let start = r#"{"type":"attachment","uuid":"u1","attachment":{"type":"hook_success","hookName":"SessionStart:clear","toolUseID":"t","hookEvent":"SessionStart","content":"Shell traps:\n1. quote paths","stdout":"x","exitCode":0}}"#;
    let out: serde_json::Value =
        serde_json::from_str(&emit(start).expect("a SessionStart hook's text is forwarded")).unwrap();
    assert_eq!(out["attachment"]["hookName"], "SessionStart:clear");
    assert_eq!(out["attachment"]["content"], "Shell traps:\n1. quote paths");
    assert!(
        out["attachment"].get("stdout").is_none(),
        "only the fields the row draws"
    );

    let long = format!(
        r#"{{"type":"attachment","attachment":{{"type":"hook_success","hookName":"SessionStart:startup","hookEvent":"SessionStart","content":"{}"}}}}"#,
        "a".repeat(START_HOOK_TEXT_CAP + 50)
    );
    let out: serde_json::Value = serde_json::from_str(&emit(&long).unwrap()).unwrap();
    assert_eq!(
        out["attachment"]["content"].as_str().unwrap().chars().count(),
        START_HOOK_TEXT_CAP
    );
    assert_eq!(out["attachment"]["chars"], START_HOOK_TEXT_CAP + 50);

    let tool = r#"{"type":"attachment","attachment":{"type":"hook_success","hookName":"PostToolUse:Bash","hookEvent":"PostToolUse","content":"ok"}}"#;
    assert!(emit(tool).is_none(), "a tool call's hook success stays dropped");
    let empty = r#"{"type":"attachment","attachment":{"type":"hook_success","hookName":"SessionStart:startup","hookEvent":"SessionStart","content":"  "}}"#;
    assert!(emit(empty).is_none(), "an empty hook text draws nothing");
}

// B526: a Stop hook's answer (shape MEASURED on 2.1.327) crosses slim for the done line's fold.
#[test]
fn b526_a_stop_hooks_answer_is_forwarded_slim() {
    let stop = r#"{"type":"attachment","uuid":"u2","attachment":{"type":"hook_success","hookName":"Stop","toolUseID":"t","hookEvent":"Stop","content":"","stdout":"{}","stderr":"","exitCode":200,"command":"http hook"}}"#;
    let out: serde_json::Value =
        serde_json::from_str(&emit(stop).expect("a Stop hook's answer is forwarded")).unwrap();
    assert_eq!(out["attachment"]["type"], "turn_end_hook");
    assert_eq!(out["attachment"]["command"], "http hook");
    assert_eq!(out["attachment"]["exitCode"], 200);
    assert_eq!(out["attachment"]["stdout"], "{}");
    assert!(
        out["attachment"].get("toolUseID").is_none(),
        "only the fields the fold draws"
    );
}

// s839 obs 15b: the files CC re-read under `Compacted`; forwarded TRIMMED (path + line count).
#[test]
fn a_re_read_file_is_forwarded_without_its_body() {
    // Shape verbatim from a live 2.1.272 compaction (body shortened).
    let line = r#"{"type":"attachment","attachment":{"type":"file","filename":"/work/poem.txt","content":{"type":"text","file":{"filePath":"/work/poem.txt","content":"a very long poem","numLines":286,"startLine":1,"totalLines":286}},"displayPath":"poem.txt"},"uuid":"u1"}"#;
    let out = emit(line).expect("a re-read file must reach the post-compact card");
    assert!(out.contains("\"displayPath\":\"poem.txt\""), "{out}");
    assert!(out.contains("\"numLines\":286"), "{out}");
    assert!(
        !out.contains("a very long poem"),
        "the file BODY must not cross the IPC channel for a row that does not print it: {out}"
    );

    // A record with no path at all names no file — there is no row to draw.
    let pathless = r#"{"type":"attachment","attachment":{"type":"file","content":{"type":"text","file":{"numLines":3}}}}"#;
    assert!(emit(pathless).is_none());

    // The other row kind: read before the summary, too large to re-include. Already slim, so
    // it travels verbatim — this is the `Referenced file …` row the owner saw in the terminal.
    let referenced = r#"{"type":"attachment","attachment":{"type":"compact_file_reference","filename":"/work/tools/render.py","displayPath":"tools/render.py"},"uuid":"u2"}"#;
    let out = emit(referenced).expect("a referenced file must reach the post-compact card");
    assert!(out.contains("compact_file_reference"), "{out}");
}

// s829: the 45-day census of attachment subtypes (CC 2.1.26x); one is a message a HOOK writes
// for the operator.
#[test]
fn a_hook_message_meant_for_the_operator_is_forwarded() {
    // Shape verbatim from the census (only `content` shortened).
    let msg = r#"{"type":"attachment","attachment":{"type":"hook_system_message","content":"Tip: Run /ultrareview before you push","hookName":"PostToolUse:Bash","toolUseID":"toolu_01","hookEvent":"PostToolUse"}}"#;
    assert!(
        emit(msg).is_some(),
        "a hook talking to the user must reach the UI"
    );
}

#[test]
fn the_newest_census_subtypes_are_still_filtered_but_no_longer_silent() {
    // In the census, not in the s790 list: filtered, and excused by name in
    // `note_unforwarded_attachment`, so a really NEW subtype logs once.
    for noise in [
        r#"{"type":"attachment","attachment":{"type":"remote_session_change","url":"https://x"}}"#,
        r#"{"type":"attachment","attachment":{"type":"auto_mode"}}"#,
        r#"{"type":"attachment","attachment":{"type":"deferred_tools_record"}}"#,
        r#"{"type":"attachment","attachment":{"type":"agent_listing_delta"}}"#,
    ] {
        assert!(emit(noise).is_none(), "still filtered: {noise}");
    }
}

#[test]
fn b352_record_timestamp_reads_the_records_own_time() {
    let line = r#"{"type":"system","subtype":"turn_duration","durationMs":1200,"timestamp":"2026-10-26T15:20:01.123Z"}"#;
    assert_eq!(
        record_timestamp(line).as_deref(),
        Some("2026-10-26T15:20:01.123Z")
    );
    assert_eq!(record_timestamp(r#"{"type":"system"}"#), None);
    assert_eq!(record_timestamp("not json"), None);
}

#[test]
fn an_attachment_with_no_type_is_dropped_not_panicked_on() {
    assert!(emit(r#"{"type":"attachment"}"#).is_none());
    assert!(emit(r#"{"type":"attachment","attachment":{}}"#).is_none());
}

#[test]
fn known_dropped_types_stay_dropped_and_stay_quiet() {
    for t in ["last-prompt", "file-history-delta", "summary", "mode"] {
        let line = format!(r#"{{"type":"{t}"}}"#);
        assert!(emit(&line).is_none(), "{t} should not reach the UI");
    }
}

// s825 N5-a: the open pane takes CC's `ai-title` like the Resume list.
#[test]
fn forwards_the_ai_title_record() {
    let line = r#"{"type":"ai-title","aiTitle":"PONG-s825","sessionId":"bb1b4e4f"}"#;
    assert_eq!(emit(line).as_deref(), Some(line));
}

// B346: CC's `/rename` reaches the pane in the `ai-title` shape the frontend takes.
#[test]
fn forwards_a_rename_in_the_ai_title_shape() {
    let line = r#"{"type":"custom-title","customTitle":"alpha renamed","sessionId":"bb1b4e4f"}"#;
    let out: serde_json::Value =
        serde_json::from_str(&emit(line).expect("a rename must reach the pane")).unwrap();
    assert_eq!(out["type"], "ai-title");
    assert_eq!(out["aiTitle"], "alpha renamed");
    assert_eq!(out["sessionId"], "bb1b4e4f");
    assert!(
        emit(r#"{"type":"custom-title","customTitle":"  "}"#).is_none(),
        "a blank rename is dropped"
    );
}

#[test]
fn a_novel_type_is_dropped_but_recorded() {
    // An unrecognised type still does not render, but note_unforwarded_type logs it once.
    assert!(emit(r#"{"type":"some-2026-addition","x":1}"#).is_none());
}

use super::*;
use std::io::Write;

#[test]
fn passes_content_events_skips_metadata() {
    let asst = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"hi"}]},"timestamp":"2026-05-26T18:00:00Z"}"#;
    assert!(should_emit_transcript_line(asst).is_some());

    let usr = r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"x","content":"ok"}]}}"#;
    assert!(should_emit_transcript_line(usr).is_some());

    let sys = r#"{"type":"system","subtype":"init","session_id":"s","model":"m"}"#;
    assert!(should_emit_transcript_line(sys).is_some());

    let res = r#"{"type":"result","session_id":"s","result":"done"}"#;
    assert!(should_emit_transcript_line(res).is_some());

    // s790: `permission-mode` is forwarded now. An attachment with no `attachment.type` is
    // dropped (the decision is made on that field).
    for meta in [
        r#"{"type":"attachment","attachment":{}}"#,
        r#"{"type":"last-prompt"}"#,
        r#"{"type":"file-history-snapshot"}"#,
        // T1748 / T1875: `enqueue`, `remove` and `dequeue` are forwarded (see below).
    ] {
        assert!(
            should_emit_transcript_line(meta).is_none(),
            "should skip metadata: {meta}"
        );
    }

    // assistant without content → skip (defensive)
    assert!(should_emit_transcript_line(r#"{"type":"assistant","message":{"role":"assistant"}}"#).is_none());
    // garbage → None
    assert!(should_emit_transcript_line("not json").is_none());
    assert!(should_emit_transcript_line("").is_none());
    assert!(should_emit_transcript_line("   ").is_none());
}

/// T1748: a message typed while the agent works is a queue operation, not a `user` record.
#[test]
fn forwards_the_users_mid_turn_message_and_only_that_operation() {
    let enqueue = r#"{"type":"queue-operation","operation":"enqueue","content":"one more thing","timestamp":"2026-09-13T13:15:20.646Z","sessionId":"s"}"#;
    assert_eq!(should_emit_transcript_line(enqueue).as_deref(), Some(enqueue));
    // A malformed record with no operation must not be guessed into a bubble.
    assert!(should_emit_transcript_line(r#"{"type":"queue-operation"}"#).is_none());
}

/// T1875 (MEASURED on CC 2.1.281): `remove` (with the text) = the message went INTO the running
/// turn at a pause; `dequeue` = it became the next turn. Without them it stayed in the tray.
#[test]
fn forwards_claude_codes_whole_queue_lifecycle() {
    for op in [
        r#"{"type":"queue-operation","operation":"remove","timestamp":"2026-09-24T08:50:09.518Z","sessionId":"s","content":"one more thing","reason":"absorbed_mid_turn"}"#,
        r#"{"type":"queue-operation","operation":"dequeue","timestamp":"2026-09-24T08:51:35.416Z","sessionId":"s"}"#,
    ] {
        assert_eq!(should_emit_transcript_line(op).as_deref(), Some(op));
    }
    assert!(should_emit_transcript_line(r#"{"type":"queue-operation","operation":"popAll"}"#).is_none());
}

#[test]
fn tail_reads_only_new_complete_lines() {
    let dir = std::env::temp_dir().join(format!("t611-tail-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.jsonl");
    std::fs::write(&path, "line1\nline2\n").unwrap();

    let mut tail = JsonlTail::new(path.clone());
    assert_eq!(
        tail.read_new_lines().unwrap(),
        vec!["line1".to_string(), "line2".to_string()]
    );
    // nothing new
    assert_eq!(tail.read_new_lines().unwrap(), Vec::<String>::new());

    // append a partial line (no newline) → not yet returned
    {
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        f.write_all(b"line3").unwrap();
    }
    assert_eq!(tail.read_new_lines().unwrap(), Vec::<String>::new());

    // complete it + add another
    {
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        f.write_all(b"\nline4\n").unwrap();
    }
    assert_eq!(
        tail.read_new_lines().unwrap(),
        vec!["line3".to_string(), "line4".to_string()]
    );

    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn b596_a_forked_resume_skips_the_copied_history_written_after_the_tail_starts() {
    // B596: `claude --bg --resume old` answers with a new id; its file appears AFTER the tail
    // starts and begins with a copy of the old records (same uuids). Only the new ones show.
    let dir = std::env::temp_dir().join(format!("b596-tail-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let old = dir.join("old.jsonl");
    let copied = "{\"type\":\"user\",\"uuid\":\"u1\"}\n{\"type\":\"assistant\",\"uuid\":\"a1\"}\n";
    std::fs::write(&old, copied).unwrap();
    let new = dir.join("new.jsonl");
    let mut tail = JsonlTail::new_forked_from(new.clone(), &old);
    assert!(
        tail.read_new_lines().unwrap().is_empty(),
        "the fork has not written yet"
    );
    let fresh = "{\"type\":\"system\",\"subtype\":\"bridge_status\",\"uuid\":\"s9\"}";
    std::fs::write(&new, format!("{copied}{fresh}\n")).unwrap();
    assert_eq!(tail.read_new_lines().unwrap(), vec![fresh.to_string()]);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn tail_from_end_skips_existing_history_emits_only_appends() {
    // T1368 F1: resume tails must NOT re-emit the pre-existing transcript.
    let dir = std::env::temp_dir().join(format!("t1368-tail-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.jsonl");
    std::fs::write(&path, "old1\nold2\n").unwrap();

    let mut tail = JsonlTail::new_from_end(path.clone());
    assert_eq!(tail.read_new_lines().unwrap(), Vec::<String>::new());

    use std::io::Write;
    let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
    f.write_all(b"fresh\n").unwrap();
    drop(f);
    assert_eq!(tail.read_new_lines().unwrap(), vec!["fresh".to_string()]);
}

/// B346: the titles a tail forwards, read from the emitted lines.
fn forwarded_titles(tail: &mut JsonlTail) -> Vec<String> {
    tail.read_new_lines()
        .unwrap()
        .iter()
        .filter_map(|raw| tail.forward(raw))
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(&l).ok())
        .filter(|v| v["type"] == "ai-title")
        .map(|v| v["aiTitle"].as_str().unwrap_or("").to_string())
        .collect()
}

const B346_AI: &str = r#"{"type":"ai-title","aiTitle":"Generated later","sessionId":"s"}"#;
const B346_RENAME: &str = r#"{"type":"custom-title","customTitle":"gamma renamed","sessionId":"s"}"#;

// B346: a rename wins over a generated title written after it.
#[test]
fn b346_a_rename_stays_when_a_later_ai_title_arrives() {
    let dir = std::env::temp_dir().join(format!("b346-tail-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.jsonl");
    let first = r#"{"type":"ai-title","aiTitle":"Generated first","sessionId":"s"}"#;
    std::fs::write(&path, format!("{first}\n{B346_RENAME}\n{B346_AI}\n")).unwrap();
    let mut tail = JsonlTail::new(path.clone());
    assert_eq!(
        forwarded_titles(&mut tail),
        vec!["Generated first", "gamma renamed"]
    );
}

// B346: a resumed tail starts at the end; the rename in the history it skips still wins.
#[test]
fn b346_a_resumed_tail_knows_the_rename_in_its_history() {
    let dir = std::env::temp_dir().join(format!("b346-resume-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let renamed = dir.join("renamed.jsonl");
    std::fs::write(&renamed, format!("{B346_RENAME}\n")).unwrap();
    let plain = dir.join("plain.jsonl");
    std::fs::write(&plain, "{\"type\":\"user\",\"message\":{\"content\":\"hi\"}}\n").unwrap();
    let mut renamed_tail = JsonlTail::new_from_end(renamed.clone());
    let mut plain_tail = JsonlTail::new_from_end(plain.clone());
    use std::io::Write;
    for p in [&renamed, &plain] {
        let mut f = std::fs::OpenOptions::new().append(true).open(p).unwrap();
        writeln!(f, "{B346_AI}").unwrap();
    }
    assert!(
        forwarded_titles(&mut renamed_tail).is_empty(),
        "the rename must stay"
    );
    assert_eq!(forwarded_titles(&mut plain_tail), vec!["Generated later"]);
}

// B483 (MEASURED on 2.1.319): `/clear` starts a new transcript with no copy of the old one; the
// tail switches to it and reads it whole, even what was written before the switch was seen.
#[test]
fn b483_the_tail_switches_to_the_new_conversation_and_reads_it_whole() {
    let dir = std::env::temp_dir().join(format!("b483-tail-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let old_id = "11111111-2222-4333-8444-555555555555";
    let new_id = "66666666-7777-4888-9999-000000000000";
    let old = dir.join(format!("{old_id}.jsonl"));
    std::fs::write(
        &old,
        format!(
            "{B346_RENAME}\n{}\n",
            r#"{"type":"user","uuid":"u1","message":{"content":"old"}}"#
        ),
    )
    .unwrap();
    let mut tail = JsonlTail::new(old.clone());
    assert_eq!(tail.read_new_lines().unwrap().len(), 2);
    assert_eq!(tail.uuid(), old_id);

    tail.switch_to(new_id);
    assert_eq!(tail.uuid(), new_id);
    assert_eq!(
        tail.read_new_lines().unwrap(),
        Vec::<String>::new(),
        "not written yet: nothing"
    );
    std::fs::write(
        dir.join(format!("{new_id}.jsonl")),
        format!(
            "{}\n{B346_AI}\n",
            r#"{"type":"user","uuid":"n1","message":{"content":"task 5"}}"#
        ),
    )
    .unwrap();
    let lines = tail.read_new_lines().unwrap();
    assert_eq!(lines.len(), 2, "the whole new file, from its start");
    assert!(
        tail.forward(&lines[1]).is_some(),
        "the old rename does not hold back the new title"
    );
}

// B49 (MEASURED on 2.1.287): the new transcript begins with the old history COPIED under the
// same uuids; the tail follows it and delivers only what is new.
#[test]
fn b49_the_tail_follows_continued_in_and_skips_the_copied_history() {
    let dir = std::env::temp_dir().join(format!("b49-tail-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let new_id = "fb8df96b-62e9-4d7d-a46d-3be4da43fd46";
    let old = dir.join("11111111-2222-4333-8444-555555555555.jsonl");
    let marker = format!(
        r#"{{"type":"continued-in","sessionId":"11111111-2222-4333-8444-555555555555","continuedInSessionId":"{new_id}"}}"#
    );
    std::fs::write(
        &old,
        format!(
            "{}\n{}\n{marker}\n",
            r#"{"type":"user","uuid":"u1"}"#, r#"{"type":"assistant","uuid":"a1"}"#
        ),
    )
    .unwrap();
    let mut tail = JsonlTail::new(old.clone());
    let lines = tail.read_new_lines().unwrap();
    assert_eq!(lines.len(), 3);
    assert_eq!(continued_in_target(&lines[2]).as_deref(), Some(new_id));
    assert_eq!(continued_in_target(&lines[0]), None);

    tail.continue_in(new_id);
    // the new file does not exist yet: nothing, not an error
    assert_eq!(tail.read_new_lines().unwrap(), Vec::<String>::new());
    std::fs::write(
        dir.join(format!("{new_id}.jsonl")),
        concat!(
            r#"{"type":"ai-title","sessionId":"x"}"#,
            "\n",
            r#"{"type":"user","uuid":"u1"}"#,
            "\n",
            r#"{"type":"assistant","uuid":"a1"}"#,
            "\n",
            r#"{"type":"user","uuid":"u2"}"#,
            "\n",
        ),
    )
    .unwrap();
    assert_eq!(
        tail.read_new_lines().unwrap(),
        vec![
            r#"{"type":"ai-title","sessionId":"x"}"#.to_string(),
            r#"{"type":"user","uuid":"u2"}"#.to_string()
        ]
    );
}

#[test]
fn b49_a_continued_in_target_must_look_like_a_session_id() {
    assert_eq!(
        continued_in_target(r#"{"type":"continued-in","continuedInSessionId":"../../x"}"#),
        None
    );
    assert_eq!(
        continued_in_target(r#"{"type":"user","text":"\"continued-in\""}"#),
        None
    );
}

#[test]
fn tail_from_end_missing_file_behaves_like_new() {
    let mut tail = JsonlTail::new_from_end(PathBuf::from("/nonexistent/t1368/nope.jsonl"));
    assert_eq!(tail.read_new_lines().unwrap(), Vec::<String>::new());
}

#[test]
fn tail_missing_file_returns_empty() {
    let mut tail = JsonlTail::new(PathBuf::from("/nonexistent/t611/nope.jsonl"));
    assert_eq!(tail.read_new_lines().unwrap(), Vec::<String>::new());
}

/// s854: EnterWorktree / ExitWorktree MOVE `<uuid>.jsonl` (history included); the tail followed
/// the old path and the pane froze.
#[test]
/// E1 (B644): the plumbing records of 2.1.331 are dropped on purpose, so they log no warning.
fn b644_plumbing_types_of_2_1_331_are_known_dropped() {
    for t in [
        "session-owner",
        "data-flow-records",
        "data-flow-incomplete",
        "tools-used",
        "artifact-autoreact-ledger",
        "artifact-comment-monitor",
        "derived-from",
        "relocated",
        "worktree-state",
    ] {
        assert!(is_known_dropped_type(t), "{t}");
    }
    assert!(!is_known_dropped_type("user"));
}

/// B857 (qa-run C15, 2.1.332): the plan-mode reminders are prompt plumbing - not forwarded, and on
/// the known-dropped list, so they log no "Claude Code may have added something" warning. The
/// records are real ones (2.1.197 / 2.1.263; the path and ids neutralised, `rendered` cut short).
#[test]
fn b857_plan_mode_reminders_are_dropped_on_purpose() {
    let enter = r#"{"parentUuid":"p1","isSidechain":false,"attachment":{"type":"plan_mode","reminderType":"full","isSubAgent":false,"planFilePath":"C:\\Users\\u\\.claude\\plans\\soft-inventing-scone.md","planExists":false},"type":"attachment","uuid":"a1","timestamp":"2026-07-01T17:00:17.279Z","userType":"external","entrypoint":"cli","cwd":"C:\\Bare","sessionId":"s1","version":"2.1.197","gitBranch":"HEAD","slug":"soft-inventing-scone"}"#;
    let exit = r#"{"parentUuid":"p2","isSidechain":false,"attachment":{"type":"plan_mode_exit","planFilePath":"C:\\Users\\u\\.claude\\plans\\drifting-rolling-jellyfish.md","planExists":false},"type":"attachment","uuid":"a2","timestamp":"2026-09-07T09:27:54.600Z","rendered":[{"content":"<system-reminder>\n## Exited Plan Mode\n\nYou have exited plan mode. You can now make edits, run tools, and take actions.\n</system-reminder>"}],"userType":"external","entrypoint":"cli","cwd":"C:\\Bare","sessionId":"s2","version":"2.1.263","gitBranch":"HEAD","slug":"drifting-rolling-jellyfish"}"#;
    assert_eq!(emit(enter), None);
    assert_eq!(emit(exit), None);
    assert!(is_known_dropped_attachment("plan_mode"));
    assert!(is_known_dropped_attachment("plan_mode_exit"));
    assert!(!is_known_dropped_attachment("hook_blocking_error"));
}

/// E1 (B644): a moved transcript is found where its own `worktree-state` record points
/// (ExitWorktree's way back), before any other project dir holding the same file name.
#[test]
fn b644_tail_follows_a_move_to_where_its_own_record_points() {
    use std::io::Write;
    let root = std::env::temp_dir().join(format!("b644-reloc-{}", uuid::Uuid::new_v4()));
    let wt = root.join("C--mock-repo--claude-worktrees-wt");
    let back_cwd = std::path::Path::new("/mock/repo");
    let back = root.join(crate::path::claude_project_slug_in(&root, back_cwd));
    let decoy = root.join("A--decoy");
    for d in [&wt, &back, &decoy] {
        std::fs::create_dir_all(d).unwrap();
    }
    let line = r#"{"type":"worktree-state","worktreeSession":{"originalCwd":"/mock/repo","worktreePath":"/mock/repo/.claude/worktrees/wt"},"sessionId":"u1"}"#;
    std::fs::write(wt.join("u1.jsonl"), format!("{line}\n")).unwrap();
    let mut tail = JsonlTail::new(wt.join("u1.jsonl"));
    assert_eq!(tail.read_new_lines().unwrap().len(), 1);

    std::fs::rename(wt.join("u1.jsonl"), back.join("u1.jsonl")).unwrap();
    std::fs::write(decoy.join("u1.jsonl"), "x\n").unwrap();
    std::fs::OpenOptions::new()
        .append(true)
        .open(back.join("u1.jsonl"))
        .unwrap()
        .write_all(b"back\n")
        .unwrap();
    assert_eq!(tail.read_new_lines().unwrap(), vec!["back"]);
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn tail_follows_a_transcript_moved_to_another_project_dir() {
    use std::io::Write;
    let root = std::env::temp_dir().join(format!("s854-reloc-{}", uuid::Uuid::new_v4()));
    let (old_dir, new_dir) = (root.join("C--repo"), root.join("C--repo--claude-worktrees-wt"));
    std::fs::create_dir_all(&old_dir).unwrap();
    std::fs::create_dir_all(&new_dir).unwrap();
    let (old, moved) = (old_dir.join("u1.jsonl"), new_dir.join("u1.jsonl"));
    std::fs::write(&old, "a\nb\n").unwrap();

    let mut tail = JsonlTail::new(old.clone());
    assert_eq!(tail.read_new_lines().unwrap(), vec!["a", "b"]);
    // A half-written line straddles the move: it must arrive once, whole.
    std::fs::OpenOptions::new()
        .append(true)
        .open(&old)
        .unwrap()
        .write_all(b"c-par")
        .unwrap();
    assert!(tail.read_new_lines().unwrap().is_empty());

    std::fs::rename(&old, &moved).unwrap();
    std::fs::OpenOptions::new()
        .append(true)
        .open(&moved)
        .unwrap()
        .write_all(b"t\nd\n")
        .unwrap();
    assert_eq!(tail.read_new_lines().unwrap(), vec!["c-part", "d"]);
    // ExitWorktree moves it back.
    std::fs::rename(&moved, &old).unwrap();
    std::fs::OpenOptions::new()
        .append(true)
        .open(&old)
        .unwrap()
        .write_all(b"e\n")
        .unwrap();
    assert_eq!(tail.read_new_lines().unwrap(), vec!["e"]);

    std::fs::remove_dir_all(&root).ok();
}

/// Unknown is not zero: a transcript that was being read and vanished without a trace under
/// any project dir is an error the pane can show, not an endless empty poll.
#[test]
fn tail_reports_a_transcript_that_vanished_everywhere() {
    let root = std::env::temp_dir().join(format!("s854-gone-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(root.join("C--repo")).unwrap();
    let path = root.join("C--repo").join("u2.jsonl");
    std::fs::write(&path, "a\n").unwrap();
    let mut tail = JsonlTail::new(path.clone());
    assert_eq!(tail.read_new_lines().unwrap(), vec!["a"]);
    std::fs::remove_file(&path).unwrap();
    assert_eq!(
        tail.read_new_lines().unwrap_err().kind(),
        std::io::ErrorKind::NotFound
    );
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn tail_preserves_multibyte_char_split_across_polls() {
    // A multi-byte character ('é' = 0xC3 0xA9) split by a poll boundary must arrive intact.
    let dir = std::env::temp_dir().join(format!("t611-utf8-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("t.jsonl");
    let full = "un café".as_bytes().to_vec(); // the trailing é is 2-byte
    let split = full.len() - 1; // cut mid-way through the last multibyte char

    std::fs::write(&path, &full[..split]).unwrap();
    let mut tail = JsonlTail::new(path.clone());
    // No newline yet → nothing complete; the partial (incl. a split char) is carried as bytes.
    assert_eq!(tail.read_new_lines().unwrap(), Vec::<String>::new());

    {
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        f.write_all(&full[split..]).unwrap();
        f.write_all(b"\n").unwrap();
    }
    assert_eq!(tail.read_new_lines().unwrap(), vec!["un café".to_string()]);

    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn extract_activity_pulls_spinner_status() {
    // Real claude TUI spinner (ANSI already stripped).
    let s = "✶ Deciphering… (44s · ↓ 2.3k tokens · thinking more with xhigh effort)";
    assert_eq!(
        extract_activity(s).as_deref(),
        Some("44s · ↓ 2.3k tokens · thinking more with xhigh effort")
    );
    // working phase with esc-to-interrupt
    let w = "✻ Garnishing… (5s · ↑234 ↓89 · esc to interrupt)";
    assert_eq!(
        extract_activity(w).as_deref(),
        Some("5s · ↑234 ↓89 · esc to interrupt")
    );
    // takes the LAST status in a flood of redraws
    let flood = "(12s · thinking with xhigh effort) blah (44s · ↓ 2.3k tokens · thinking some more with xhigh effort)";
    assert_eq!(
        extract_activity(flood).as_deref(),
        Some("44s · ↓ 2.3k tokens · thinking some more with xhigh effort")
    );
    // ignores non-status parentheticals
    assert_eq!(
        extract_activity("Searching for 1 pattern (ctrl+o to expand)"),
        None
    );
    assert_eq!(extract_activity("no parens here"), None);
    assert_eq!(extract_activity(""), None);
}

// a one-second turn's last spinner stayed in the rolling text, and the next thing drawn read it as work
#[test]
fn a_spinner_of_the_turn_before_is_not_read_again() {
    let mut acc = String::from("✶ Cooking… (1s · ↓ 23 tokens)");
    assert_eq!(
        extract_activity_since(&acc, 0).as_deref(),
        Some("1s · ↓ 23 tokens")
    );
    let fresh = "✻ Cooked for 1s · done 11:28 ❯ Try (something)";
    acc.push_str(fresh);
    assert_eq!(extract_activity_since(&acc, acc.len() - fresh.len()), None);
    // one cut by the read boundary counts when its end comes
    let mut split = String::from("✶ Cooking… (2s · ↓ 4");
    split.push_str("1 tokens)");
    assert_eq!(
        extract_activity_since(&split, split.len() - 9).as_deref(),
        Some("2s · ↓ 41 tokens")
    );
}

#[test]
fn extract_activity_accepts_minute_and_hour_time_prefixes() {
    // T1249: "1m 18s" / "1h 2m 3s" past a minute; mirrors pty-activity.test.ts.
    assert_eq!(
        extract_activity("✻ Wrangling… (1m 18s · ↓ 3.2k tokens · thinking with xhigh effort)").as_deref(),
        Some("1m 18s · ↓ 3.2k tokens · thinking with xhigh effort"),
    );
    assert_eq!(
        extract_activity("✻ Baking… (1h 2m 3s · thinking with xhigh effort)").as_deref(),
        Some("1h 2m 3s · thinking with xhigh effort"),
    );
    // raw seconds (166s) still accepted
    assert_eq!(
        extract_activity("✻ Simmering… (166s · thinking with xhigh effort)").as_deref(),
        Some("166s · thinking with xhigh effort"),
    );
}

#[test]
fn extract_activity_reads_the_bare_phase_forms_b585() {
    // B585 (24b): the forms the TS reader took in B491 (QA5 C05: `(1s · thinking)`)
    assert_eq!(
        extract_activity("· Inferring… (1s · thinking)").as_deref(),
        Some("1s · thinking")
    );
    assert_eq!(
        extract_activity("✻ Pondering… (5s · thought for 3s)").as_deref(),
        Some("5s · thought for 3s")
    );
    // a reply's own parenthetical is not a spinner
    assert_eq!(extract_activity("it took (5s of thinking) to see"), None);
}

#[test]
fn extract_activity_ignores_concatenated_redraw_frames() {
    // T616: concatenated redraw frames - pick the LAST clean single-frame status.
    let garbled = "✻ Misting… (10s · thinking with xhigh effort ✻ Misting… (10s · thinking with xhigh effortthinking with xhigh effort (12s · thinking with xhigh effort)";
    assert_eq!(
        extract_activity(garbled).as_deref(),
        Some("12s · thinking with xhigh effort")
    );
    // status-line / tool bleed: the last ')' belongs to the spinner frame; a tool paren
    // like Bash(...) doesn't start with "<n>s" so it's never mistaken for the status.
    let bleed = "↓ 488500 Bash(git pull origin master) ✻ Misting… (7s · ↓ 1 tokens)";
    assert_eq!(extract_activity(bleed).as_deref(), Some("7s · ↓ 1 tokens"));
    // an unclosed spanned blob (no trailing clean frame) → None, not garbage.
    let unclosed = "(10s · thinking with xhigh effort (11s · thinking with xhigh effort";
    assert_eq!(extract_activity(unclosed), None);
}

#[test]
fn extract_activity_handles_multibyte_without_panicking() {
    // s541: the backward scan and the `seg[digits.len()..]` slice index BYTES; multibyte input
    // must neither panic nor break the extraction.
    let multibyte = "éèêë ✶ Réflexion… (5s · ↓ 2k tokens · thinking with xhigh effort) àâçü";
    assert_eq!(
        extract_activity(multibyte).as_deref(),
        Some("5s · ↓ 2k tokens · thinking with xhigh effort")
    );

    // Multibyte INSIDE the status segment, AFTER the digit prefix (exercises
    // `seg[digits.len()..]` + the final `split_whitespace` on non-ASCII bytes).
    let inner = "(7s · ↑1 ↓2 · réfléchis plus fort avec xhigh effort)";
    assert_eq!(
        extract_activity(inner).as_deref(),
        Some("7s · ↑1 ↓2 · réfléchis plus fort avec xhigh effort")
    );

    // A non-status parenthetical that opens with a multibyte char (digit-prefix scan must
    // bail cleanly, not index mid-codepoint), followed by the real status.
    let mixed = "(épreuve à) 🎯 (3s · esc to interrupt)";
    assert_eq!(extract_activity(mixed).as_deref(), Some("3s · esc to interrupt"));

    // Non-ASCII (Arabic-Indic) digits must NOT be treated as the "<n>s" prefix — and must
    // not panic on the byte slice. No valid ASCII-digit status here → None.
    assert_eq!(extract_activity("(٥s · ↓ 2k tokens)"), None);

    // Emoji flush directly against the parens on both sides.
    assert_eq!(
        extract_activity("🎯(2s · ↓ 1 tokens)🎯").as_deref(),
        Some("2s · ↓ 1 tokens")
    );

    // Pure multibyte, no parens → None (and no panic).
    assert_eq!(extract_activity("éèêëàâ ✶✻✽ 日本語"), None);
}

#[test]
fn turn_duration_ms_reads_claude_codes_own_number() {
    assert_eq!(
        turn_duration_ms(r#"{"type":"system","subtype":"turn_duration","durationMs":2330}"#),
        Some(2330)
    );
    assert_eq!(
        turn_duration_ms(r#"{"type":"system","subtype":"turn_duration"}"#),
        None
    );
    assert_eq!(
        turn_duration_ms(r#"{"type":"system","subtype":"init","durationMs":5}"#),
        None
    );
}

#[test]
fn pending_background_agents_b491_reads_the_count() {
    assert_eq!(
        pending_background_agents(
            r#"{"type":"system","subtype":"turn_duration","durationMs":41000,"pendingBackgroundAgentCount":2}"#
        ),
        Some(2)
    );
    assert_eq!(
        pending_background_agents(r#"{"type":"system","subtype":"turn_duration","durationMs":59000}"#),
        None
    );
    assert_eq!(
        pending_background_agents(r#"{"type":"system","subtype":"init","pendingBackgroundAgentCount":2}"#),
        None
    );
}

#[test]
fn turn_end_marker_detects_turn_duration() {
    assert!(is_turn_end_marker(
        r#"{"type":"system","subtype":"turn_duration","durationMs":2330}"#
    ));
    assert!(!is_turn_end_marker(r#"{"type":"system","subtype":"init"}"#));
    assert!(!is_turn_end_marker(
        r#"{"type":"assistant","message":{"content":[]}}"#
    ));
    assert!(!is_turn_end_marker("garbage"));
}

#[test]
fn strip_ansi_makes_interleaved_text_matchable() {
    assert_eq!(strip_ansi("\x1b[31mhi\x1b[0m"), "hi");
    assert_eq!(strip_ansi("a\x1b[6nb"), "ab");
    // the real-world case: rendered text with escapes between characters
    assert_eq!(strip_ansi("tr\x1b[1must \x1b[0mthis folder"), "trust this folder");
    // OSC title sequence (ESC ] ... BEL)
    assert_eq!(strip_ansi("\x1b]0;title\x07text"), "text");
    assert_eq!(strip_ansi("plain"), "plain");
    // s842: charset designation is THREE bytes (MEASURED: `AccessingB workspace:`).
    assert_eq!(strip_ansi("Accessing\x1b(B workspace:"), "Accessing workspace:");
    assert_eq!(
        strip_ansi("Enter to confirm \x1b(0~\x1b(B\x1b(B Esc"),
        "Enter to confirm ~ Esc"
    );
    assert_eq!(strip_ansi("a\x1b)0b"), "ab");
}

// T1107: a partial line is kept; only an over-cap un-terminated one is dropped.
#[test]
fn cap_carry_keeps_normal_partial_and_drops_oversized() {
    let small = b"{\"partial\":\"line".to_vec();
    assert_eq!(
        cap_carry(small.clone(), CARRY_CAP),
        small,
        "normal partial is kept intact"
    );

    let huge = vec![b'x'; CARRY_CAP + 1];
    assert!(
        cap_carry(huge, CARRY_CAP).is_empty(),
        "over-cap partial is dropped"
    );

    let exactly = vec![b'y'; CARRY_CAP];
    assert_eq!(
        cap_carry(exactly.clone(), CARRY_CAP).len(),
        CARRY_CAP,
        "at-cap is kept (strict >)"
    );
}
