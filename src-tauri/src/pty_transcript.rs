//! T611 PTY transport: transcript helpers. Off `-p`, the only structured source is the transcript
//! JSONL interactive `claude` writes to `~/.claude/projects/<sanitized-cwd>/<uuid>.jsonl`. These
//! decide which lines to forward and tail the file. Content lines have the stream-json shape the
//! frontend already parses (`src/lib/stream-json.ts`), so they are forwarded verbatim.

use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

/// B487: how much of a SessionStart hook's text crosses IPC (the row shows it folded; the full
/// text stays in the transcript).
const START_HOOK_TEXT_CAP: usize = 8_000;

/// B526: how much of a Stop hook's answer crosses IPC (the done line's fold shows it).
const STOP_HOOK_OUTPUT_CAP: usize = 4_000;

/// The line to emit verbatim as a `claude-stream` stdout payload, or `None` for transcript-only
/// metadata (or an unparseable line). Content events (`assistant` / `user` / `system` / `result`)
/// pass unchanged.
pub fn should_emit_transcript_line(line: &str) -> Option<String> {
    emit_with_title_kind(line).map(|(line, _)| line)
}

/// [`should_emit_transcript_line`] plus, for a forwarded title, its kind from the same parse.
/// B346: `Some(true)` = a `custom-title` (`/rename`), `Some(false)` = an `ai-title`.
fn emit_with_title_kind(line: &str) -> Option<(String, Option<bool>)> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    let t = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
    let kind = match t {
        "custom-title" => Some(true),
        "ai-title" => Some(false),
        _ => None,
    };
    emit_parsed(line, &v, t).map(|out| (out, kind))
}

/// The filter itself, on a line already parsed into `v` with type `t`.
fn emit_parsed(line: &str, v: &serde_json::Value, t: &str) -> Option<String> {
    match t {
        "assistant" | "user" | "system" | "result" => {
            // assistant/user must carry a message.content we can render.
            if (t == "assistant" || t == "user") && v.get("message").and_then(|m| m.get("content")).is_none()
            {
                return None;
            }
            Some(line.to_string())
        }
        // s790: the live permission mode, written on every change (shift-tab, /permissions).
        "permission-mode" => Some(line.to_string()),

        // T1748: the user's MID-TURN messages. CC writes no `user` record for them but
        // `{"type":"queue-operation","operation":"enqueue","content":"…"}` (MEASURED: 13 messages of
        // one day had no bubble). Only `enqueue` carries content. T1875: `remove` (the message went
        // into the running turn at a pause) and `dequeue` (it became the next turn) are forwarded
        // too: the tray holds a queued message until one of them arrives (MEASURED on CC 2.1.281).
        "queue-operation" => {
            let op = v.get("operation").and_then(|o| o.as_str()).unwrap_or("");
            if matches!(op, "enqueue" | "remove" | "dequeue") {
                Some(line.to_string())
            } else {
                None
            }
        }

        // s825 N5-a: `{"type":"ai-title","aiTitle":"…"}`, so the open pane takes the title the
        // Resume list shows. A user rename still wins (tabsStore.applyAiTitle).
        "ai-title" => Some(line.to_string()),
        // B346: Claude Code's `/rename`, `{"type":"custom-title","customTitle":"…"}`, sent in the
        // `ai-title` shape the pane already takes (handle-stream-event -> applyAiTitle). That a rename
        // wins over a later generated title is `JsonlTail::forward`'s job (it knows the history).
        "custom-title" => {
            let title = v.get("customTitle").and_then(|t| t.as_str()).unwrap_or("").trim();
            if title.is_empty() {
                return None;
            }
            let mut out = serde_json::json!({ "type": "ai-title", "aiTitle": title });
            if let Some(id) = v.get("sessionId") {
                out["sessionId"] = id.clone();
            }
            Some(out.to_string())
        }

        // s790: of the attachment subtypes, most are prompt plumbing CC's own TUI does not render
        // (task_reminder, skill_listing, *_delta); these are things the terminal SHOWS.
        "attachment" => {
            const USEFUL: [&str; 7] = [
                // B529 (b): a hook that timed out or was cancelled ({hookName, hookEvent, command,
                // durationMs, timedOut, timeoutMs}) and a hook's answer to a permission request
                // ({decision, hookEvent, toolUseID}) - MEASURED 2.1.322-2.1.326; both slim.
                "hook_cancelled",
                "hook_permission_decision",
                // A tool call a hook REFUSED — 2 198 in the corpus, invisible in the launcher.
                "hook_blocking_error",
                "hook_non_blocking_error",
                // "output truncated, full text at <path>" — the user currently sees nothing.
                "read_truncation_notice",
                // {filename, snippet} of a file CC edited.
                "edited_text_file",
                // s829: a message a HOOK writes for the operator, {type, content, hookName,
                // hookEvent, toolUseID} (MEASURED, CC 2.1.26x); the terminal prints `content`.
                "hook_system_message",
            ];
            let kind = v
                .get("attachment")
                .and_then(|a| a.get("type"))
                .and_then(|t| t.as_str())
                .unwrap_or("");
            // s839 obs 15b: the rows under `Compacted`. A `file` attachment (a file re-read to
            // rebuild context) carries the WHOLE body, so only the three fields the row renders
            // cross IPC. `compact_file_reference` (too large to re-include; MEASURED on 2.1.272:
            // {type, filename, displayPath}) is already slim and travels verbatim.
            if kind == "compact_file_reference" {
                return Some(line.to_string());
            }
            if kind == "file" {
                let att = v.get("attachment");
                let file = att.and_then(|a| a.get("content")).and_then(|c| c.get("file"));
                let display = att
                    .and_then(|a| a.get("displayPath"))
                    .and_then(|p| p.as_str())
                    .or_else(|| att.and_then(|a| a.get("filename")).and_then(|p| p.as_str()))
                    .unwrap_or("");
                if display.is_empty() {
                    return None;
                }
                let slim = serde_json::json!({
                    "type": "attachment",
                    "attachment": {
                        "type": "file",
                        "displayPath": display,
                        "filename": att.and_then(|a| a.get("filename")).cloned().unwrap_or(serde_json::Value::Null),
                        "numLines": file.and_then(|f| f.get("numLines")).cloned().unwrap_or(serde_json::Value::Null),
                    },
                });
                return Some(slim.to_string());
            }
            // B487 (owner 2026-11-08; the maintainer's pick: as recommended): what a SessionStart hook added to
            // the model's context (startup, resume, /clear). The terminal draws none of it, so the
            // pane said nothing about it; it crosses as name + text, the text capped, for one quiet
            // folded row. Other hook successes stay dropped (one per tool call; noise).
            if kind == "hook_success" {
                let att = v.get("attachment");
                // B526 (owner 2026-11-18, the maintainer's pick H2): what a Stop hook answered at the end of the
                // turn, for the done line's "· n hooks" fold: kind, status and output, capped. It
                // crosses as our own `turn_end_hook` kind (the pane never spells a hook event; the
                // event list belongs to the generated manifest, cc-literals-gate).
                if att.and_then(|a| a.get("hookEvent")).and_then(|e| e.as_str()) == Some("Stop") {
                    let field = |k: &str| -> String {
                        att.and_then(|a| a.get(k))
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .chars()
                            .take(STOP_HOOK_OUTPUT_CAP)
                            .collect()
                    };
                    let slim = serde_json::json!({
                        "type": "attachment",
                        "attachment": {
                            "type": "turn_end_hook",
                            "command": field("command"),
                            "exitCode": att.and_then(|a| a.get("exitCode")).cloned().unwrap_or(serde_json::Value::Null),
                            "stdout": field("stdout"),
                            "stderr": field("stderr"),
                        },
                    });
                    return Some(slim.to_string());
                }
                if att.and_then(|a| a.get("hookEvent")).and_then(|e| e.as_str()) != Some("SessionStart") {
                    return None;
                }
                let name = att
                    .and_then(|a| a.get("hookName"))
                    .and_then(|n| n.as_str())
                    .unwrap_or("SessionStart");
                let content = att
                    .and_then(|a| a.get("content"))
                    .and_then(|c| c.as_str())
                    .unwrap_or("");
                if content.trim().is_empty() {
                    return None;
                }
                let capped: String = content.chars().take(START_HOOK_TEXT_CAP).collect();
                let slim = serde_json::json!({
                    "type": "attachment",
                    "attachment": {
                        "type": "hook_success",
                        "hookEvent": "SessionStart",
                        "hookName": name,
                        "content": capped,
                        "chars": content.chars().count(),
                    },
                });
                return Some(slim.to_string());
            }
            if USEFUL.contains(&kind) {
                Some(line.to_string())
            } else {
                note_unforwarded_attachment(kind);
                None
            }
        }

        // ai-title and custom-title (forwarded above), last-prompt, file-history-snapshot/delta, summary, mode,
        // frame-link: deliberately not forwarded. Anything else is NEW, and s790 logs it.
        other => {
            note_unforwarded_type(other);
            None
        }
    }
}

/// s829: log each attachment SUBTYPE that is not forwarded, once. CC adds things on this channel:
/// a 45-day census (37 transcripts, 3 570 attachment lines) found 25 subtypes. The known-dropped
/// list below is that census minus the forwarded ones, so a NEW subtype is one loud log line.
fn note_unforwarded_attachment(kind: &str) {
    use std::collections::HashSet;
    use std::sync::{Mutex, OnceLock};
    static SEEN: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    // Prompt plumbing + bookkeeping CC's own TUI does not render either. Forwarding any of these
    // would be strictly worse than silence (the first one alone is 2 716 lines in 45 days).
    const KNOWN_DROPPED: [&str; 24] = [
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
        "instructions",
        "silent_turn_reminder",
        // B795 (census 2.12, 2.1.334): MCP servers' instructions put into the context (since 2.1.260;
        // its size is a context load, observability/context_load.rs) and the account's organization
        // id (since 2.1.295). Claude Code's screen shows neither.
        "mcp_instructions_delta",
        "credential_org",
    ];
    if kind.is_empty() || KNOWN_DROPPED.contains(&kind) {
        return;
    }
    // T1746: `instructions` (agent-definition text injected before a turn) and
    // `silent_turn_reminder` (an instruction to the model) are prompt plumbing CC's TUI does not
    // render either: dropped on purpose.
    let cell = SEEN.get_or_init(|| Mutex::new(HashSet::new()));
    if let Ok(mut seen) = cell.lock() {
        if seen.insert(kind.to_string()) {
            log::warn!(
                "attachment subtype '{kind}' is not forwarded and is not on the known-dropped \
                 list — Claude Code may have added something the launcher does not render"
            );
        }
    }
}

/// Log each unforwarded top-level transcript type ONCE per process: a signal that CC started
/// writing something new, not a flood.
fn note_unforwarded_type(t: &str) {
    use std::collections::HashSet;
    use std::sync::{Mutex, OnceLock};
    static SEEN: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    if t.is_empty() || is_known_dropped_type(t) {
        return;
    }
    let cell = SEEN.get_or_init(|| Mutex::new(HashSet::new()));
    if let Ok(mut seen) = cell.lock() {
        if seen.insert(t.to_string()) {
            log::warn!(
                "transcript type '{t}' is not forwarded and is not on the known-dropped list - \
                 Claude Code may have added an event this launcher does not render"
            );
        }
    }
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
        // B644: consumed by the tail (JsonlTail::note_move_hints), which follows a moved file with them.
        "relocated",
        "worktree-state",
    ];
    KNOWN_DROPPED.contains(&t)
}

/// True if a line ends an assistant turn: the interactive transcript writes
/// `{type:"system","subtype":"turn_duration"}`, not a `-p` `result`, so the launcher synthesises one.
pub fn is_turn_end_marker(line: &str) -> bool {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
        return false;
    };
    v.get("type").and_then(|t| t.as_str()) == Some("system")
        && v.get("subtype").and_then(|s| s.as_str()) == Some("turn_duration")
}

/// T611: the pane event a turn-end marker becomes - the `result` the interactive transcript does not
/// write, so the frontend ends the turn. One builder for the PTY tail and the shared follower (B610).
pub fn turn_end_result(uuid: &str, marker: &str) -> serde_json::Value {
    serde_json::json!({
        "type": "stdout",
        "line": serde_json::json!({
            "type": "result",
            "session_id": uuid,
            // B250 A15: Claude Code's own figure for the footer.
            "duration_ms": turn_duration_ms(marker),
            // B491: > 0 = a sub-turn ended; the turn waits for its background agents (no done line yet).
            "pending_background_agents": pending_background_agents(marker),
            // B352: when Claude Code wrote it, so a done line that lands after his next send is placed above it.
            "timestamp": record_timestamp(marker),
        })
        .to_string(),
    })
}

/// B352: a record's own `timestamp` (ISO 8601, as Claude Code wrote it), or None.
pub fn record_timestamp(line: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    v.get("timestamp")?.as_str().map(str::to_owned)
}

/// B250 A15: Claude Code's own duration of the turn (`durationMs` of `system/turn_duration`), the
/// number its footer prints ("Crunched for 7s"); the launcher's wall clock also counted the time a
/// permission card waited for the operator.
pub fn turn_duration_ms(line: &str) -> Option<u64> {
    let v = serde_json::from_str::<serde_json::Value>(line).ok()?;
    if v.get("subtype").and_then(|s| s.as_str()) != Some("turn_duration") {
        return None;
    }
    v.get("durationMs").and_then(|d| d.as_u64())
}

/// B491: how many background agents Claude Code still waits for when it wrote this turn end
/// (`pendingBackgroundAgentCount` of `system/turn_duration`, MEASURED on 2.1.207 and 2.1.319). While
/// it is above 0 the turn goes on: Claude Code draws `Waiting for N background agents to finish`
/// with its spinner running, and the next sub-turn starts when an agent or a monitor reports back.
/// None = absent (0 agents, or a Claude Code that does not write it).
pub fn pending_background_agents(line: &str) -> Option<u64> {
    let v = serde_json::from_str::<serde_json::Value>(line).ok()?;
    if v.get("subtype").and_then(|s| s.as_str()) != Some("turn_duration") {
        return None;
    }
    v.get("pendingBackgroundAgentCount").and_then(|d| d.as_u64())
}

/// claude's live activity status from ANSI-stripped TUI text: the inner text of the latest spinner
/// parenthetical `(Ns · ↓ Xk tokens · thinking with xhigh effort)`, or None. Off `-p` the
/// transcript is segment-batched, so this says "working" between flushes.
pub fn extract_activity(text: &str) -> Option<String> {
    // The spinner redraws in place and the stripped cursor moves make frames CONCATENATE (T616):
    // take the LAST well-formed `(Ns · …)` by scanning backward (the nearest '(' before the last
    // ')'), and reject over-long segments (multi-frame blobs).
    let mut search_end = text.len();
    while let Some(close) = text[..search_end].rfind(')') {
        let Some(open) = text[..close].rfind('(') else {
            break;
        };
        let seg = text[open + 1..close].trim();
        // claude's spinner status: a time prefix plus tokens / effort / interrupt. The prefix is
        // "44s", then "1m 18s" / "1h 2m 3s" (sometimes "166s"); "^\d+s" alone froze at 60s (T1249,
        // mirrors `pty-activity.ts`).
        let starts_with_time = {
            let digits: String = seg.chars().take_while(|c| c.is_ascii_digit()).collect();
            !digits.is_empty()
                && matches!(
                    seg[digits.len()..].chars().next(),
                    Some('h') | Some('m') | Some('s')
                )
        };
        // B585 (24b), the TS reader's B491 form (MEASURED 2.1.319): `(3s · thinking)` and
        // `(5s · thought for 3s)` carry no token count, effort or interrupt hint - the phase is its
        // own ` · ` segment (so a reply's "(5 minutes of thinking)" is not one).
        let phase = seg.split('·').skip(1).map(str::trim).any(|p| {
            p == "thinking"
                || p.strip_prefix("thought for ")
                    .is_some_and(|t| t.chars().next().is_some_and(|c| c.is_ascii_digit()))
        });
        if starts_with_time
            && seg.chars().count() <= 90
            && (seg.contains("token") || seg.contains("effort") || seg.contains("interrupt") || phase)
        {
            // Collapse internal whitespace runs (TUI redraws leave odd spacing).
            return Some(seg.split_whitespace().collect::<Vec<_>>().join(" "));
        }
        // Not a clean single-frame status — keep scanning to the left of this '('.
        search_end = open;
    }
    None
}

/// T1107: the most bytes kept as an un-terminated trailing line. A real JSONL line is at most a few
/// hundred KB; past this the partial is DROPPED (corrupt or runaway output), so memory stays bounded.
const CARRY_CAP: usize = 4 * 1024 * 1024; // 4 MiB

/// Pure carry-cap decision: keep the partial if within `cap`, else drop it (return empty). Extracted
/// so the "pathological un-terminated line" branch is unit-testable without a filesystem fixture.
fn cap_carry(carry: Vec<u8>, cap: usize) -> Vec<u8> {
    if carry.len() > cap {
        Vec::new()
    } else {
        carry
    }
}

/// Stateful tailer: a byte offset + a carry buffer for the trailing partial line, so it returns only
/// COMPLETE lines. Truncation / rotation restarts from 0.
pub struct JsonlTail {
    path: PathBuf,
    offset: u64,
    /// The trailing partial line as RAW BYTES: a multi-byte UTF-8 character split by a poll
    /// boundary would otherwise become U+FFFD for good.
    carry: Vec<u8>,
    /// The file was opened at least once: from then on a missing file MOVED (EnterWorktree /
    /// ExitWorktree move `<uuid>.jsonl` to the new cwd's project dir, s854); before, it is not written yet.
    seen: bool,
    /// B49: after `continue_in`, the record uuids the old transcript delivered; the new one starts
    /// with a COPY of that history, skipped so it is not drawn twice.
    skip_uuids: std::collections::HashSet<String>,
    /// B346: the session carries a `/rename` (`custom-title`), so a later `ai-title` is not forwarded.
    renamed: bool,
    /// B644: the cwds the file may move to next, newest first, from its own `relocated`
    /// (`relocatedCwd`) and `worktree-state` (`worktreeSession.originalCwd`, where ExitWorktree takes
    /// it back) records; tried before scanning every project dir.
    move_hints: Vec<String>,
}

/// B49 (CC 2.1.287): `←` on an empty prompt moves the conversation to the background as a NEW
/// session id and writes `{"type":"continued-in","continuedInSessionId":…}` into the old transcript.
/// The new id, or None for any other line.
pub(crate) fn continued_in_target(raw: &str) -> Option<String> {
    if !raw.contains("\"continued-in\"") {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(raw).ok()?;
    if v.get("type")?.as_str()? != "continued-in" {
        return None;
    }
    let id = v.get("continuedInSessionId")?.as_str()?;
    // It becomes a file name: a uuid's characters only.
    let plain = !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    plain.then(|| id.to_string())
}

/// The record uuids of a transcript file (none when it cannot be read).
fn record_uuids_in(path: &std::path::Path) -> Vec<String> {
    let raw = std::fs::read(path).unwrap_or_default();
    String::from_utf8_lossy(&raw)
        .lines()
        .filter_map(record_uuid)
        .collect()
}

/// The top-level `uuid` of a transcript record, if it has one.
fn record_uuid(raw: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(raw).ok()?;
    v.get("uuid")?.as_str().map(str::to_string)
}

impl JsonlTail {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            offset: 0,
            carry: Vec::new(),
            seen: false,
            skip_uuids: std::collections::HashSet::new(),
            renamed: false,
            move_hints: Vec::new(),
        }
    }

    /// The line to emit for `raw` ([`should_emit_transcript_line`]) with the title precedence on
    /// top. B346: a `/rename` wins over any later generated title, as in `read_resume_state`.
    pub fn forward(&mut self, raw: &str) -> Option<String> {
        let (line, kind) = emit_with_title_kind(raw)?;
        match kind {
            Some(true) => self.renamed = true,
            Some(false) if self.renamed => return None,
            _ => {}
        }
        Some(line)
    }

    /// B49: follow the conversation into `<new_uuid>.jsonl` beside the current file, from its
    /// start, skipping the copied history (see `skip_uuids`). The new file may not exist yet.
    pub fn continue_in(&mut self, new_uuid: &str) {
        self.skip_uuids.extend(record_uuids_in(&self.path));
        self.path = self.path.with_file_name(format!("{new_uuid}.jsonl"));
        self.offset = 0;
        self.carry.clear();
        self.seen = false;
    }

    /// B483: the process started a NEW conversation (`/clear` on 2.1.319): read `<new_uuid>.jsonl`
    /// beside the current file from its start. Nothing is copied over, so nothing is skipped; a
    /// rename belonged to the old conversation.
    pub fn switch_to(&mut self, new_uuid: &str) {
        self.path = self.path.with_file_name(format!("{new_uuid}.jsonl"));
        self.offset = 0;
        self.carry.clear();
        self.seen = false;
        self.renamed = false;
    }

    /// The session id this tail reads (its file's stem).
    pub fn uuid(&self) -> String {
        self.path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_string()
    }

    /// The file this tail reads now (it changes on `continue_in` and when the transcript moves).
    pub fn path(&self) -> &std::path::Path {
        &self.path
    }

    /// B765: how far into its file this tail has read (bytes).
    pub fn offset(&self) -> u64 {
        self.offset
    }

    /// T1368 F1: start at the file's CURRENT end: a resumed session's history is rendered by the
    /// resume replay, not re-emitted as live lines. Missing file -> 0.
    /// B346: a rename in the history this tail skips is read from the file's end, where Claude Code
    /// re-appends it (see `crate::resume::read_tail_custom_title`, in resume/listing.rs).
    pub fn new_from_end(path: PathBuf) -> Self {
        let offset = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let renamed = crate::resume::read_tail_custom_title(&path).is_some();
        Self {
            path,
            offset,
            carry: Vec::new(),
            seen: false,
            skip_uuids: std::collections::HashSet::new(),
            renamed,
            move_hints: Vec::new(),
        }
    }

    /// B596: a resume through `claude --bg --resume <old>` (B518) FORKS the conversation: Claude
    /// Code answers with a NEW id whose transcript starts with a COPY of the old history (its
    /// `derived-from` record, `via: fork`; the records keep their uuids). The pane drew that history
    /// from the old file already, and the copy may land after this tail starts (measured 2026-11-22:
    /// a tail from the end found the file still empty and re-drew every copied turn as live, its
    /// done line stamped with the resume time). So read the new file from its start and skip every
    /// record the old one holds, whenever the fork writes it.
    pub fn new_forked_from(path: PathBuf, old: &std::path::Path) -> Self {
        let mut tail = Self::new(path);
        tail.skip_uuids = record_uuids_in(old).into_iter().collect();
        tail.renamed = crate::resume::read_tail_custom_title(old).is_some();
        tail
    }

    /// The same `<uuid>.jsonl` under another project dir (`<projects>/<slug>/<uuid>.jsonl`): first
    /// where the file's own move records point (B644), then any project dir.
    fn relocated(&self) -> Option<PathBuf> {
        let uuid = self.path.file_stem()?.to_str()?;
        let slug = self.path.parent()?.file_name()?.to_str()?;
        let projects = self.path.parent()?.parent()?;
        let name = format!("{uuid}.jsonl");
        for cwd in &self.move_hints {
            let hinted = projects
                .join(crate::path::claude_project_slug_in(
                    projects,
                    std::path::Path::new(cwd),
                ))
                .join(&name);
            if hinted != self.path && hinted.is_file() {
                return Some(hinted);
            }
        }
        crate::path::locate_transcript(projects, slug, uuid)
    }

    /// B644: learn where the file may move next from its `relocated` / `worktree-state` records.
    fn note_move_hints(&mut self, lines: &[String]) {
        for l in lines {
            if !(l.contains("\"relocated\"") || l.contains("\"worktree-state\"")) {
                continue;
            }
            let Ok(v) = serde_json::from_str::<serde_json::Value>(l) else {
                continue;
            };
            let cwd = match v.get("type").and_then(|t| t.as_str()) {
                Some("relocated") => v.get("relocatedCwd"),
                Some("worktree-state") => v.get("worktreeSession").and_then(|w| w.get("originalCwd")),
                _ => None,
            };
            if let Some(c) = cwd.and_then(|c| c.as_str()).filter(|c| !c.is_empty()) {
                self.move_hints.retain(|h| h != c);
                self.move_hints.insert(0, c.to_string());
                self.move_hints.truncate(4);
            }
        }
    }

    pub fn read_new_lines(&mut self) -> std::io::Result<Vec<String>> {
        let mut f = match std::fs::File::open(&self.path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && !self.seen => return Ok(vec![]),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Unknown is not zero: gone everywhere is an error the pane shows, not a silent freeze.
                let moved = self.relocated().ok_or_else(|| {
                    std::io::Error::new(
                        e.kind(),
                        format!("transcript {:?} is gone and no project dir holds it", self.path),
                    )
                })?;
                log::info!("JsonlTail: transcript moved {:?} -> {moved:?}", self.path);
                self.path = moved;
                // The move keeps the content, so the byte offset and the carry stay valid.
                std::fs::File::open(&self.path)?
            }
            Err(e) => return Err(e),
        };
        self.seen = true;
        let len = f.metadata()?.len();
        if len < self.offset {
            // file truncated / rotated → restart
            self.offset = 0;
            self.carry.clear();
        }
        f.seek(SeekFrom::Start(self.offset))?;
        let mut buf = Vec::new();
        let read = f.read_to_end(&mut buf)?;
        self.offset += read as u64;

        // Split on '\n' at the BYTE level: only the unfinished last line (maybe mid-UTF-8) is carried.
        let mut combined = std::mem::take(&mut self.carry);
        combined.extend_from_slice(&buf);
        let (complete, rest): (&[u8], &[u8]) = match combined.iter().rposition(|&b| b == b'\n') {
            Some(i) => (&combined[..=i], &combined[i + 1..]),
            None => (&[][..], &combined[..]),
        };
        let rest_vec = rest.to_vec();
        if rest_vec.len() > CARRY_CAP {
            // Pathological un-terminated line — drop it (see CARRY_CAP). Warn as the truncate-marker
            // (an injected fake line would just be filtered out by the JSONL render path).
            log::warn!(
                "JsonlTail: dropping a {}-byte un-terminated line (exceeds the {CARRY_CAP}-byte carry \
                 cap) — corrupt/runaway transcript write; capping to bound memory",
                rest_vec.len()
            );
        }
        self.carry = cap_carry(rest_vec, CARRY_CAP);
        // Decode only the complete lines. from_utf8_lossy here only replaces GENUINELY-invalid
        // bytes (well-formed JSONL has none) — never a boundary-split char, which is now carried.
        let text = String::from_utf8_lossy(complete);
        let lines: Vec<String> = text
            .split('\n')
            .filter(|s| !s.is_empty())
            .filter(|s| {
                self.skip_uuids.is_empty() || !record_uuid(s).is_some_and(|u| self.skip_uuids.contains(&u))
            })
            .map(|s| s.to_string())
            .collect();
        self.note_move_hints(&lines);
        Ok(lines)
    }
}

/// s836 point A: a screen with every whitespace character (spaces, NBSP, CR, LF) removed.
pub(crate) fn squash_ws(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}
pub(crate) const RUNNING_TURN: &str = "esctointerrupt"; // a running turn's spinner hint, squashed
/// I0006: the last `tail` PTY bytes (`usize::MAX`: all) as plain screen text.
pub(crate) fn screen_text(bytes: &[u8], tail: usize) -> String {
    let from = bytes.len().saturating_sub(tail);
    strip_ansi(&String::from_utf8_lossy(&bytes[from..]))
}
pub(crate) const SCREEN_TAIL: usize = 8192; // a check with no moment to start from: the last screen or two

mod trust;
pub use trust::*;

#[cfg(test)]
mod tests;
