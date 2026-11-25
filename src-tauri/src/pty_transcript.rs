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
    const KNOWN_DROPPED: [&str; 22] = [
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

/// Strip ANSI / VT escapes (CSI `ESC[...`, OSC `ESC]...BEL`/`ST`, 2-char `ESC<x>`) so rendered TUI
/// text can be substring-matched.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek() {
                Some('[') => {
                    chars.next(); // '['
                    while let Some(&pc) = chars.peek() {
                        chars.next();
                        if ('\x40'..='\x7e').contains(&pc) {
                            break; // CSI final byte
                        }
                    }
                }
                Some(']') => {
                    chars.next(); // ']'
                    while let Some(&pc) = chars.peek() {
                        if pc == '\x07' {
                            chars.next();
                            break; // BEL terminator
                        }
                        if pc == '\x1b' {
                            chars.next();
                            if chars.peek() == Some(&'\\') {
                                chars.next();
                            }
                            break; // ST terminator (ESC \)
                        }
                        chars.next();
                    }
                }
                // s842: charset designation (`ESC ( B`, `ESC ) 0`, …) is THREE bytes; as two it
                // left `B` / `0` in the rows the dialog parsers read (MEASURED on a tmux client).
                Some(&('(' | ')' | '*' | '+' | '-' | '.' | '/')) => {
                    chars.next(); // the intermediate byte
                    chars.next(); // the charset id
                }
                Some(_) => {
                    chars.next(); // 2-char ESC sequence
                }
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// How much of the stripped 8 KB accumulator counts as the CURRENT screen for
/// [`looks_like_trust_prompt`]; a dialog not on screen is not what an Enter would answer.
const TRUST_SCREEN_TAIL: usize = 2048;

/// B4: is claude's workspace-trust dialog on screen RIGHT NOW? The responder answers it with a bare
/// `\r`, the most dangerous byte this program writes. A substring test on 8 KB of output fired on
/// replayed conversation text (s813: a blind CR ran `/compact` on the resume dialog). So:
///  * **recency**: only the last [`TRUST_SCREEN_TAIL`] chars;
///  * **structure**: the question AND a menu-shaped affirmative option, on different lines;
///  * **shape**: the option is a TUI menu row (selector glyph or `N.`/`N)` index).
///
/// The question matches CC's current wording too ("Do you trust the files in this folder?").
pub fn looks_like_trust_prompt(acc: &str) -> bool {
    let screen = tail_chars(acc, TRUST_SCREEN_TAIL).to_lowercase();
    // s836 point A (MEASURED): claude places words with `ESC[<col>G`, not spaces, so the stripped
    // screen reads `accessingworkspace:`; every literal is matched whitespace-free.
    let squashed = squash_ws(&screen);
    let has_question = squashed.contains("trustthefilesinthisfolder")
        || squashed.contains("trustthisfolder")
        || squashed.contains("doyoutrustthefiles")
        // s829: CC 2.1.269's wording, captured live.
        || squashed.contains("accessingworkspace")
        || squashed.contains("isthisaprojectyoucreatedoroneyoutrust");
    if !has_question {
        return false;
    }
    let has_affirmative_row = screen_rows(&screen).any(is_trust_affirmative_menu_row);
    has_affirmative_row
}

/// s836 point A: a screen with every whitespace character (spaces, NBSP, CR, LF) removed.
pub(crate) fn squash_ws(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).collect()
}

/// s836 point A: the rows of a painted TUI screen. Claude separates them with CR + cursor moves,
/// not LF (`pty::screen_rows`), so `lines()` alone sees ONE row.
pub(crate) fn screen_rows(screen: &str) -> impl Iterator<Item = &str> {
    screen.split(['\n', '\r'])
}

/// What to WRITE to answer the trust dialog (s829).
#[derive(Debug, PartialEq, Eq)]
pub enum TrustDrive {
    /// The caret is already on the affirmative row: a single CR confirms it.
    Confirm,
    /// The caret is `n` rows ABOVE the affirmative row: arrow down `n` times, then CR.
    MoveDownThenConfirm(usize),
}

impl TrustDrive {
    /// The exact bytes for this drive.
    pub fn keys(&self) -> String {
        match self {
            TrustDrive::Confirm => "\r".to_string(),
            TrustDrive::MoveDownThenConfirm(n) => format!("{}\r", "\x1b[B".repeat(*n)),
        }
    }
}

/// s829: HOW to answer the workspace-trust dialog, or `None` when it cannot be told. MEASURED live
/// on CC 2.1.269 (macOS, PTY), the dialog is:
///
/// ```text
///  Accessing workspace:
///  /path/to/dir
///  Quick safety check: Is this a project you created or one you trust? …
///  Claude Code'll be able to read, edit, and execute files here.
///  Security guide
///  ❯ No, exit
///    Yes, I trust this folder
///  Enter to confirm · Esc to cancel
/// ```
///
/// Unnumbered rows, reversed order, caret on **No, exit**: a bare CR ended the child (the next
/// write got EIO); `ESC[B` + CR continued. So the move is computed from the SCREEN (caret row to
/// affirmative row). `None` = a trust dialog whose selection is unreadable: the caller writes
/// NOTHING and says so (a visible hang, not a silent exit).
pub fn trust_prompt_drive(acc: &str) -> Option<TrustDrive> {
    if !looks_like_trust_prompt(acc) {
        return None;
    }
    let screen = tail_chars(acc, TRUST_SCREEN_TAIL);
    // The option block: every row that reads as a menu choice, in screen order. A trust dialog
    // always offers both an affirmative and a negative — requiring both keeps prose out.
    let rows: Vec<(bool, bool)> = screen_rows(screen)
        .filter_map(|line| {
            let lower = line.to_lowercase();
            let affirmative = is_trust_affirmative_menu_row(&lower);
            let negative = is_trust_negative_menu_row(&lower);
            if affirmative || negative {
                Some((affirmative, has_caret(line)))
            } else {
                None
            }
        })
        .collect();
    // s842: score the LAST repaint. A dialog on screen is repainted: MEASURED on the tmux host the
    // tail held two frames, and "exactly one caret in the tail" refused a readable dialog. The
    // frame is scored from its bottom: the last affirmative row and the nearest caret at or above
    // it; a trust dialog has two options, so a caret further up is not this frame's.
    let affirmative_at = rows.iter().rposition(|(aff, _)| *aff)?;
    // Both choices must exist somewhere on the screen, or this is not a two-option dialog.
    rows.iter().position(|(aff, _)| !*aff)?;
    // The frame = the two-option block ending at that row. Exactly one caret in it, else nothing is
    // written (two carets = a repaint caught mid-move).
    let frame_start = affirmative_at.saturating_sub(1);
    let frame = &rows[frame_start..=affirmative_at];
    if frame.iter().filter(|(_, caret)| *caret).count() != 1 {
        return None;
    }
    let caret_at = frame_start + frame.iter().position(|(_, caret)| *caret)?;
    match affirmative_at - caret_at {
        0 => Some(TrustDrive::Confirm),
        1 => Some(TrustDrive::MoveDownThenConfirm(1)),
        // Unreachable for a two-row frame, and kept explicit rather than as a fallthrough: a wider
        // dialog must be measured before it is driven.
        _ => None,
    }
}

/// s842 point 1: why `trust_prompt_drive` returned `None`, in one line for the log. Counts only,
/// never the screen text (a session's content).
pub fn trust_prompt_diagnosis(acc: &str) -> String {
    let screen = tail_chars(acc, TRUST_SCREEN_TAIL);
    let mut affirmative = 0;
    let mut negative = 0;
    let mut carets = 0;
    let mut menu_rows = 0;
    for line in screen_rows(screen) {
        let lower = line.to_lowercase();
        let aff = is_trust_affirmative_menu_row(&lower);
        let neg = is_trust_negative_menu_row(&lower);
        if aff || neg {
            menu_rows += 1;
            if aff {
                affirmative += 1;
            }
            if neg {
                negative += 1;
            }
            if has_caret(line) {
                carets += 1;
            }
        }
    }
    format!(
        "menu_rows={menu_rows} affirmative={affirmative} negative={negative} carets={carets} \
         screen_chars={}",
        screen.chars().count()
    )
}

/// A selector glyph at the start of a row — the caret. `❯` is what CC 2.1.269 draws.
fn has_caret(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with('❯') || t.starts_with('>') || t.starts_with('▶') || t.starts_with('◉')
}

/// The "don't" choice. Needed because the drive has to know where the caret is RELATIVE to the
/// affirmative row, which means both rows must be identifiable.
fn is_trust_negative_menu_row(line: &str) -> bool {
    let Some(body) = trust_menu_row_body(line) else {
        return false;
    };
    let body = squash_ws(&body);
    body.starts_with("no,exit") || body.starts_with("no,thanks") || body == "no"
}

/// A menu row the trust dialog offers as its "go ahead" choice. Requires BOTH the affirmative text
/// and a menu shape, so a line of prose can never qualify.
fn is_trust_affirmative_menu_row(line: &str) -> bool {
    let Some(body) = trust_menu_row_body(line) else {
        return false;
    };
    let body = squash_ws(&body);
    body.starts_with("yes,proceed") || body.starts_with("yes,itrust") || body == "yes"
}

/// The choice text of a menu row, or `None` when the line is not menu-shaped. Three shapes, all
/// seen on a real binary: a selector glyph (`❯ No, exit`, CC 2.1.269); an index (`❯ 1. Yes,
/// proceed`); s829: no prefix (`  Yes, I trust this folder`), accepted only when the row is
/// EXACTLY a known choice, and `trust_prompt_drive` also requires the question, both choices and
/// one caret.
fn trust_menu_row_body(line: &str) -> Option<String> {
    let t = line.trim();
    let stripped = t
        .trim_start_matches(['❯', '>', '▶', '●', '◉', '○', '◯', '*', '-', ' '])
        .trim_start();
    let indexed = {
        let mut c = stripped.chars();
        matches!(c.next(), Some(d) if d.is_ascii_digit()) && matches!(c.next(), Some('.') | Some(')'))
    };
    let has_selector = stripped.len() < t.len();
    let body = stripped
        .trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == ')')
        .trim()
        .to_string();
    if has_selector || indexed {
        return Some(body);
    }
    // Bare row: only an EXACT choice, so a sentence containing "yes, …" can never qualify.
    const BARE_CHOICES: &[&str] = &["yes,itrustthisfolder", "yes,proceed", "no,exit", "yes", "no"];
    if BARE_CHOICES.contains(&squash_ws(&body).as_str()) {
        return Some(body);
    }
    None
}

/// Last `n` chars of `s`, sliced on a char boundary (never mid-codepoint).
fn tail_chars(s: &str, n: usize) -> &str {
    if s.len() <= n {
        return s;
    }
    let mut idx = s.len() - n;
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    &s[idx..]
}

#[cfg(test)]
mod trust_prompt_tests {
    //! B4: the guard on the single most dangerous byte the launcher writes.
    use super::looks_like_trust_prompt;

    /// The real dialog, current CC wording.
    const REAL_DIALOG: &str = "\
Do you trust the files in this folder?

C:\\Repo\\projects\\alpha

Claude Code may read files in this folder. Reading untrusted files with
Claude Code may lead to prompt injection.

❯ 1. Yes, proceed
  2. No, exit
";

    #[test]
    fn the_real_dialog_is_recognised() {
        assert!(looks_like_trust_prompt(REAL_DIALOG));
    }

    #[test]
    fn the_older_wording_is_still_recognised() {
        let older = "Do you trust this folder?\n\n❯ 1. Yes, I trust it\n  2. No\n";
        assert!(looks_like_trust_prompt(older));
    }

    #[test]
    fn a_plain_index_menu_without_a_selector_glyph_counts() {
        let s = "Do you trust the files in this folder?\n1. Yes, proceed\n2. No, exit\n";
        assert!(looks_like_trust_prompt(s));
    }

    // --- the false positives that made this a blind-CR hazard ---

    #[test]
    fn replayed_prose_about_the_dialog_does_not_arm_it() {
        // The exact class: a resumed session repaints conversation text that DISCUSSES the dialog.
        let replayed = "\
> The spawn responder auto-answers the \"do you trust the files in this folder\" prompt by
  writing a bare CR. That is why I asked whether we should trust this folder automatically —
  yes, it is convenient, but it submits whatever is focused.
";
        assert!(!looks_like_trust_prompt(replayed), "prose must never arm the CR");
    }

    #[test]
    fn the_question_alone_without_a_menu_row_is_not_enough() {
        assert!(!looks_like_trust_prompt(
            "Do you trust the files in this folder?\n"
        ));
    }

    #[test]
    fn a_menu_row_alone_without_the_question_is_not_enough() {
        assert!(!looks_like_trust_prompt("❯ 1. Yes, proceed\n  2. No, exit\n"));
    }

    #[test]
    fn a_sentence_containing_yes_is_not_a_menu_row() {
        let s = "Do you trust the files in this folder? yes, proceed carefully when you do.\n";
        assert!(!looks_like_trust_prompt(s), "a selector/index shape is required");
    }

    #[test]
    fn a_dialog_scrolled_out_of_the_current_screen_no_longer_counts() {
        // The 8KB accumulator holds several screens on a resume; only the newest one is live.
        let stale = format!("{REAL_DIALOG}{}", "filler line that pushes it away\n".repeat(200));
        assert!(
            !looks_like_trust_prompt(&stale),
            "an answered/scrolled-away dialog must not re-arm the CR"
        );
    }

    #[test]
    fn multibyte_output_does_not_panic_on_the_tail_slice() {
        let s = format!("{}{REAL_DIALOG}", "éèêë — ✻ ⧉ ❯ ".repeat(400));
        assert!(looks_like_trust_prompt(&s));
        assert!(!looks_like_trust_prompt(&"éèêë ✻ ".repeat(2000)));
    }

    #[test]
    fn empty_and_tiny_input_is_safe() {
        assert!(!looks_like_trust_prompt(""));
        assert!(!looks_like_trust_prompt("\n\n"));
    }
}

#[cfg(test)]
mod trust_drive_tests {
    // Test names carry emphasis caps on purpose (house style, cf. `occupancy.rs`): the name IS the
    // finding, and "needs a MOVE before the CR or it answers EXIT" is the whole point of the file.
    #![allow(non_snake_case)]
    //! s829: the dialog as CC 2.1.269 draws it (a LIVE capture: `claude --model haiku` under a
    //! 200x50 PTY in a directory unknown to `~/.claude.json`, resolved to screen lines like the
    //! hidden xterm.js does). MEASURED: a bare `\r` ENDS the child (EIO on the next write);
    //! `ESC[B` then `\r` continues to the prompt.
    use super::{looks_like_trust_prompt, trust_prompt_drive, TrustDrive};

    const CC_2_1_269: &str = "\
────────────────────────────────────────────────────────────
 Accessing workspace:

 /private/tmp/trustdir3

 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this
 folder first.

 Claude Code'll be able to read, edit, and execute files here.

 Security guide

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
";

    /// The older dialog, whose caret sat on the AFFIRMATIVE row — which is why a blind CR was
    /// once correct, and why nothing noticed when the order flipped.
    const CC_OLD: &str = "\
Do you trust the files in this folder?

C:\\Repo\\projects\\alpha

Claude Code may read files in this folder.

❯ 1. Yes, proceed
  2. No, exit
";

    #[test]
    fn the_2_1_269_dialog_is_recognised_at_all() {
        // Before s829 this was FALSE: the spawn hung on the dialog (s703).
        assert!(looks_like_trust_prompt(CC_2_1_269));
    }

    /// Why it was not recognised before s829: every menu row needed a selector or an `N.` index;
    /// 2.1.269's affirmative row has neither, and the caret is on the negative one.
    #[test]
    fn the_pre_s829_shape_gate_could_not_see_the_2_1_269_affirmative_row() {
        let old_gate = |line: &str| -> bool {
            let t = line.trim();
            let stripped = t
                .trim_start_matches(['❯', '>', '▶', '●', '◉', '○', '◯', '*', '-', ' '])
                .trim_start();
            let mut c = stripped.chars();
            let indexed = matches!(c.next(), Some(d) if d.is_ascii_digit())
                && matches!(c.next(), Some('.') | Some(')'));
            let has_selector = stripped.len() < t.len();
            (has_selector || indexed) && stripped.to_lowercase().starts_with("yes, i trust")
        };
        assert!(
            !CC_2_1_269.lines().any(old_gate),
            "if this ever passes, the dialog shape changed again — re-measure before trusting it"
        );
        // The new gate sees it.
        assert!(looks_like_trust_prompt(CC_2_1_269));
    }

    #[test]
    fn the_2_1_269_dialog_needs_a_MOVE_before_the_CR_or_it_answers_EXIT() {
        // THE BUG: the caret starts on "No, exit". A bare `\r` here kills the session.
        assert_eq!(
            trust_prompt_drive(CC_2_1_269),
            Some(TrustDrive::MoveDownThenConfirm(1))
        );
        assert_eq!(
            trust_prompt_drive(CC_2_1_269).unwrap().keys(),
            "\x1b[B\r",
            "the exact bytes verified live against claude 2.1.269"
        );
    }

    #[test]
    fn the_older_dialog_still_confirms_with_a_plain_CR() {
        assert_eq!(trust_prompt_drive(CC_OLD), Some(TrustDrive::Confirm));
        assert_eq!(trust_prompt_drive(CC_OLD).unwrap().keys(), "\r");
    }

    #[test]
    fn a_dialog_with_no_readable_caret_is_NOT_driven() {
        // Selection state unknown → write nothing. A visible hang beats a keystroke that might
        // answer "exit" (or whatever else is focused).
        let no_caret = "Do you trust the files in this folder?\n1. Yes, proceed\n2. No, exit\n";
        assert!(looks_like_trust_prompt(no_caret), "still a trust dialog");
        assert_eq!(trust_prompt_drive(no_caret), None, "but not drivable");
    }

    #[test]
    fn two_carets_are_not_driven_either() {
        let ambiguous = "Accessing workspace:\n❯ No, exit\n❯ Yes, I trust this folder\n";
        assert_eq!(trust_prompt_drive(ambiguous), None);
    }

    /// s842, MEASURED on the tmux host: the 2048-char tail held TWO repaints of the dialog.
    #[test]
    fn two_repaints_of_the_same_dialog_are_driven_from_the_last_one() {
        let two_frames = "\
Accessing workspace:
 Do you trust the files in this folder?
 ❯ No, exit
   Yes, I trust this folder
Accessing workspace:
 Do you trust the files in this folder?
 ❯ No, exit
   Yes, I trust this folder
";
        assert_eq!(
            trust_prompt_drive(two_frames),
            Some(TrustDrive::MoveDownThenConfirm(1))
        );
    }

    /// The other half of the same change: a repaint caught MID-MOVE (the caret drawn on both rows
    /// of the last block) is still ambiguous, and still answered with nothing.
    #[test]
    fn a_half_painted_frame_is_still_refused() {
        let torn = "\
Accessing workspace:
 Do you trust the files in this folder?
 ❯ No, exit
   Yes, I trust this folder
 ❯ No, exit
 ❯ Yes, I trust this folder
";
        assert_eq!(trust_prompt_drive(torn), None);
    }

    #[test]
    fn prose_about_the_dialog_yields_no_drive() {
        let replayed = "\
> The responder answers the \"do you trust the files in this folder\" prompt with a bare CR —
  yes, it is convenient, but on 2.1.269 the caret starts on No, exit.
";
        assert!(!looks_like_trust_prompt(replayed));
        assert_eq!(trust_prompt_drive(replayed), None);
    }

    #[test]
    fn a_question_without_both_choices_yields_no_drive() {
        let half = "Accessing workspace:\n\n ❯ No, exit\n\n Enter to confirm · Esc to cancel\n";
        assert_eq!(trust_prompt_drive(half), None, "no affirmative row to move to");
    }
}

#[cfg(test)]
mod tests {

    /// L13: the fresh-dir start-up screen of CC 2.1.273 (captured live; path redacted). `accept.mjs`
    /// on a fresh dir depends on it: None here hangs on "session not started".
    #[test]
    fn the_2_1_273_fresh_dir_trust_dialog_is_read_and_driven() {
        let screen = include_str!("../tests/fixtures/pty-screens/trust-dialog-2.1.273.txt");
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

        let truncated = r#"{"type":"attachment","attachment":{"type":"read_truncation_notice","banner":"output truncated"}}"#;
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
        assert!(
            should_emit_transcript_line(r#"{"type":"assistant","message":{"role":"assistant"}}"#).is_none()
        );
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
            pending_background_agents(
                r#"{"type":"system","subtype":"init","pendingBackgroundAgentCount":2}"#
            ),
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
}
