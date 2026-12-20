//! What the transcript reader drops on purpose: the attachment subtypes and top-level record types
//! with nothing for the pane. Anything not listed here and not forwarded is new, and is logged once
//! (`note_unforwarded_attachment`, `note_unforwarded_type`).

/// An attachment subtype the launcher drops on purpose: prompt plumbing and bookkeeping CC's own
/// TUI does not render either. Forwarding any of these would be strictly worse than silence (the
/// first one alone is 2 716 lines in 45 days).
pub(crate) fn is_known_dropped_attachment(kind: &str) -> bool {
    const KNOWN_DROPPED: [&str; 32] = [
        "total_tokens_reminder",
        "batching_reminder_sent",
        "bash_output_audience_note",
        "queued_command",
        "hook_additional_context",
        // B487: a SessionStart one is forwarded (slim); the others stay dropped here.
        "hook_success",
        "skill_listing",
        "deferred_tools_delta",
        "deferred_tools_record",
        "task_reminder",
        "environment",
        "remote_session_change",
        "auto_mode",
        "agent_listing_delta",
        "prompt_snapshot",
        "date",
        "date_change",
        "command_permissions",
        "model",
        "session_context",
        // T1746: `instructions` (agent-definition text injected before a turn) and
        // `silent_turn_reminder` (an instruction to the model) are prompt plumbing CC's TUI does
        // not render either: dropped on purpose.
        "instructions",
        "silent_turn_reminder",
        // B795 (census 2.12, 2.1.334): MCP servers' instructions put into the context (since 2.1.260;
        // its size is a context load, observability/context_load.rs) and the account's organization
        // id (since 2.1.295). Claude Code's screen shows neither.
        "mcp_instructions_delta",
        "credential_org",
        // B857 (qa-run C15, 2.1.332; the same shape since 2.1.197): the plan-mode reminders put
        // into the model's context - `plan_mode` {reminderType, isSubAgent, planFilePath,
        // planExists} on each turn in plan mode ("Plan mode is active ... you MUST NOT make any
        // edits"), `plan_mode_exit` {planFilePath, planExists} once after it ("You have exited
        // plan mode"). Claude Code's screen shows neither; the pane draws plan mode from the
        // EnterPlanMode / ExitPlanMode tool rows and the mode from the statusline.
        "plan_mode",
        "plan_mode_exit",
        // B851 (census 2026-12-20, up to 2.1.352): words to the model and bookkeeping - the spend so
        // far, auto mode's rules, a background hook's answer (as hook_success), a warning about
        // others' content, dropped thinking, prompts auto mode took back. Not on Claude Code's screen.
        "budget_usd",
        "auto_mode_rules",
        "async_hook_response",
        "critical_system_reminder",
        "thinking_drop",
        "blocked_prompts_withdrawn",
    ];
    KNOWN_DROPPED.contains(&kind)
}

/// A top-level transcript type the launcher drops on purpose: plumbing with nothing for the pane.
pub(crate) fn is_known_dropped_type(t: &str) -> bool {
    const KNOWN_DROPPED: [&str; 24] = [
        // s825 N5-a: "ai-title" is forwarded now, so it is not excused here.
        "last-prompt",
        // T1746: session plumbing with no operator-facing content (MEASURED: 100 lines each):
        //   atis-latch:     {type, atis: "", sessionId}, an empty latch marker;
        //   bridge-session: {type, sessionId, bridgeSessionId, lastSequenceNum, owner*Uuid}, the
        //                   web bridge's bookkeeping.
        "atis-latch",
        "bridge-session",
        "file-history-snapshot",
        "file-history-delta",
        "queue-operation",
        "summary",
        "mode",
        "frame-link",
        "agent-name",
        // B49 (2.1.287): the session's running cost totals - plumbing, the statusline has them.
        "cost-state",
        // B49: consumed by the tail itself (`continued_in_target`), which follows it to the new file.
        "continued-in",
        // B208 (2.1.300): the request behind each turn - its shape, parameters and message copies.
        "api-request",
        "api-request-blob",
        "api-request-shape",
        // B644 (census 2026-11-24, his transcripts up to 2.1.331): plumbing, nothing he reads.
        //   session-owner:      {type, accountUuid, organizationUuid, sessionId}, the first line;
        //   data-flow-records / data-flow-incomplete: {type, v, sessionId, records: [...]}, bookkeeping;
        //   tools-used:         {type, tools: [names], sessionId}, a summary of tool names;
        //   artifact-autoreact-ledger / artifact-comment-monitor: artifact watchers' state;
        //   derived-from:       the fork marker B596 reads from the file itself (new_forked_from).
        "session-owner",
        "data-flow-records",
        "data-flow-incomplete",
        "tools-used",
        "artifact-autoreact-ledger",
        "artifact-comment-monitor",
        "derived-from",
        // B851 (census 2026-12-20, 2.1.352), plumbing too:
        //   api-request-route: {type, provider, credential, sessionId}, which login paid for a request;
        //   call-started:      {type, timestamp, toolUseId, name, input}, a tool call as it starts (the
        //                      assistant record that follows carries the call itself);
        //   declined-call:     {type, call, sessionId}; fork-context-ref: a fork's pointer.
        "api-request-route",
        "call-started",
        "declined-call",
        "fork-context-ref",
        // B644: consumed by the tail (JsonlTail::note_move_hints), which follows a moved file with them.
        "relocated",
        "worktree-state",
    ];
    KNOWN_DROPPED.contains(&t)
}
