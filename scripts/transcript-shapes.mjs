#!/usr/bin/env node
/**
 * transcript-shapes.mjs — every shape Claude Code writes into a transcript, classified.
 *
 * ## The disease this treats (T1748)
 *
 * "Why does the terminal show more than the launcher?" has one structural answer: Claude Code keeps
 * adding record types, content blocks and tool-result fields, and the launcher learns each one when
 * a bug report arrives. Measured over one day's transcript (CC 2.1.270, 2 191 records): a Bash
 * command's file edits, the user's own mid-turn messages, hook failures and the link from an agent
 * row to its worker were all present in the data and absent from the screen.
 *
 * So the inventory becomes a TEST. Every shape must be in exactly one of two lists:
 *
 *   RENDERED      — a widget or row exists, named here so the claim is checkable.
 *   KNOWN_DROPPED — deliberately not rendered, with the reason on the same line.
 *
 * A shape in neither fails the test WITH ITS NAME. That is the whole mechanism: the next CC release
 * cannot add something invisible without saying so.
 *
 * ## Usage
 *
 *   node scripts/transcript-shapes.mjs <transcript.jsonl> [more.jsonl ...]
 *
 * Exit 0 = every shape classified. Exit 1 = unclassified shapes (listed by name).
 * `--json` prints a machine-readable report for the drift gate.
 */

import { readFileSync } from "node:fs";

// ---------------------------------------------------------------------------
// Shape extraction — one line in, shape keys out.
// ---------------------------------------------------------------------------

/**
 * Shape keys are namespaced by where they live, so `text` the content block and `text` the
 * tool-result part can never collide:
 *   record:<type> · system:<subtype> · attachment:<type> · block:<type> · tool:<name> ·
 *   toolUseResult.<field> · tool_result_content:<type> · queue-operation:<operation>
 */
export const IMAGE_DIMS_NOTE_RE =
  /^\s*\[Image:\s*original\s+\d+\s*[x\u00d7]\s*\d+\s*,\s*displayed at\s+\d+\s*[x\u00d7]\s*\d+[^\]]*\]\s*$/i;

export function shapesOfRecord(record) {
  const out = [];
  if (!record || typeof record !== "object") return out;
  const type = record.type;
  if (type === "user" || type === "assistant") {
    const content = record.message?.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== "object") continue;
        out.push(`block:${block.type}`);
        if (block.type === "tool_use") out.push(`tool:${block.name}`);
        if (block.type === "tool_result" && Array.isArray(block.content)) {
          for (const part of block.content) {
            if (part && typeof part === "object") out.push(`tool_result_content:${part.type}`);
          }
        }
      }
    } else if (typeof content === "string") {
      out.push("block:str");
    }
    const result = record.toolUseResult;
    if (result && typeof result === "object" && !Array.isArray(result)) {
      for (const field of Object.keys(result)) out.push(`toolUseResult.${field}`);
    }
    // T1751 item 6 (s832): an isMeta row whose whole content is CC's image-dimension note is
    // DROPPED by the render path, so it gets its own shape key rather than hiding inside the
    // `user:isMeta` bucket that is classified as rendered. The regex mirrors `isImageDimsNote` in
    // src/lib/image-record.ts, and a test asserts the two agree on the measured sample.
    if (record.isMeta) {
      const text = typeof record.message?.content === "string" ? record.message.content : null;
      out.push(text && IMAGE_DIMS_NOTE_RE.test(text) ? "user:isMeta:image-dims-note" : "user:isMeta");
    }
    if (record.origin?.kind) out.push(`origin:${record.origin.kind}`);
  } else if (type === "attachment") {
    out.push(`attachment:${record.attachment?.type}`);
  } else if (type === "system") {
    out.push(`system:${record.subtype}`);
  } else if (type === "queue-operation") {
    out.push(`queue-operation:${record.operation}`);
  } else {
    out.push(`record:${type}`);
  }
  return out;
}

/** Walk JSONL text → Map<shape, count>. Unparseable lines are counted, never silently skipped. */
export function collectShapes(jsonlText) {
  const counts = new Map();
  let unparsable = 0;
  for (const line of jsonlText.split("\n")) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      unparsable++;
      continue;
    }
    for (const shape of shapesOfRecord(record)) {
      counts.set(shape, (counts.get(shape) ?? 0) + 1);
    }
  }
  return { counts, unparsable };
}

// ---------------------------------------------------------------------------
// The two lists. Every entry is a claim someone can check against the source.
// ---------------------------------------------------------------------------

/** shape -> where it is rendered. */
export const RENDERED = {
  // --- records ---
  "record:assistant": "Messages/AssistantBlock",
  "record:user": "Messages user row",
  "record:result": "StreamView turn teardown",
  "record:system": "StreamView system arms (see system:* below)",
  "record:permission-mode": "PaneStatusline mode chip",
  "record:ai-title": "tab title",
  "record:attachment": "StreamView attachment arms (see attachment:* below)",
  "queue-operation:enqueue": "user bubble tagged 'sent mid-turn' (T1748)",

  // --- content blocks ---
  "block:text": "AssistantTextMessage / UserTextMessage",
  "block:thinking": "AssistantThinkingMessage",
  "block:tool_use": "ToolWidget",
  "block:tool_result": "attached to its tool_use widget",
  "block:image": "ImageMessage (T1746 item 9)",
  "block:str": "normalized by userContentBlocks, then the text path",
  "user:isMeta": "UserTextMessage 'injected context' strip",
  "origin:human": "the operator's own bubble",
  "origin:task-notification": "NewSubagentReportRow (T1748 item 4a, T1843 M9)",
  "tool_result_content:text": "the tool widget's output",
  "tool_result_content:image": "ImageMessage",
  "tool_result_content:tool_reference": "a tool chip in the result (T1748)",

  // --- system subtypes ---
  "system:turn_duration": "synthesized into a `result` — ends the turn",
  "system:stop_hook_summary": "HookSummaryRow when a hook errored or produced output (T1748)",
  "system:local_command": "a system line + the turn release",
  // s839 obs 15b: the boundary OPENS the post-compact card (label, trigger, pre/post tokens); the
  // summary record and the re-read file attachments below fill it in.
  "system:compact_boundary": "CompactCard's header (lib/compact-card) — label, trigger, pre→post tokens",
  "system:api_error": "an error system line",
  "system:informational": "an informational system line",
  "system:model_consent_fallback": "a 'model switched' line",
  "system:model_refusal_fallback": "a 'model switched' line",
  "system:scheduled_task_fire": "a scheduled-wakeup line",
  "system:away_summary": "an away-recap line (T1748)",
  "system:agents_killed": "an 'agents stopped' line (T1748)",
  "system:init": "the pane's init info",

  // --- attachments the launcher forwards ---
  "attachment:hook_blocking_error": "a hook-refusal row",
  "attachment:hook_non_blocking_error": "a hook-warning row",
  "attachment:hook_system_message": "a hook message row",
  "attachment:read_truncation_notice": "a truncation notice on the Read row",
  "attachment:edited_text_file": "an edited-file row",
  // s839 obs 15b (CC 2.1.272): one per file CC re-read to rebuild context after `/compact` — the
  // `⎿ Read poem.txt (286 lines)` rows the terminal prints under `Compacted`. Forwarded slim (path
  // + line count; the record itself carries the whole file body) and rendered into the post-compact
  // card, or as its own row when no compaction is open.
  "attachment:file": "CompactCard's re-read file rows (lib/compact-card) · a `Read <path>` row otherwise",
  // s839 obs 15b (CC 2.1.272): the OTHER row kind under `Compacted` — a file that was read before
  // the summary and is too large to re-include, so CC only notes that it exists. Measured shape:
  // {filename, displayPath} and no line count, which is why the row prints none.
  "attachment:compact_file_reference":
    "CompactCard's `Referenced file <path>` rows (lib/compact-card) · the same row on its own otherwise",

  // --- tools: where each one is drawn (B264: the classic per-tool widgets are gone) ---
  "tool:Bash": "NewActionRow - verb + summary (lib/conversation-new) · the command card",
  "tool:Read": "NewActionRow - verb + summary (lib/conversation-new)",
  "tool:Write": "NewActionRow - verb + summary (lib/conversation-new) · its diff box",
  "tool:Edit": "NewActionRow - verb + summary (lib/conversation-new) · its diff box",
  "tool:Grep": "NewActionRow - verb + summary (lib/conversation-new)",
  "tool:Glob": "NewActionRow - verb + summary (lib/conversation-new)",
  "tool:Agent": "AgentToolUI",
  "tool:Task": "AgentToolUI",
  // s839 obs 11: the entry named ONE of the two render paths. A focused pane reaches SkillToolUI;
  // a background pane and every action-group row go through ActionGroup's verb+summary, which had
  // no `Skill` case and drew "🧩 Used" with no name. Both paths are named now, so the claim is
  // checkable at the seam that broke.
  "tool:Skill": "SkillToolUI (inline) · NewActionRow (grouped + background)",
  "tool:WebFetch": "NewActionRow - verb + summary (lib/conversation-new)",
  "tool:WebSearch": "NewActionRow - verb + summary (lib/conversation-new)",
  "tool:AskUserQuestion": "the question card",
  "tool:TodoWrite": "NewActionRow - verb + summary (lib/conversation-new)",
  "tool:NotebookEdit": "NewActionRow - verb + summary (lib/conversation-new) · +added -removed",
  "tool:TaskCreate": "NewActionRow - the generic action row (B264: its dedicated widget could not be reached and is gone)",
  "tool:TaskUpdate": "NewActionRow - the generic action row (B264: its dedicated widget could not be reached and is gone)",
  "tool:TaskList": "NewActionRow - the generic action row (B264: its dedicated widget could not be reached and is gone)",
  "tool:TaskGet": "NewActionRow - the generic action row (B264: its dedicated widget could not be reached and is gone)",
  "tool:TaskStop": "NewActionRow - \"stopped <type> · <command>\" (B271, lib/conversation-new scheduleTitle)",
  // s836 point 8: Claude Code's own wakeup schedule. Shapes measured across this machine's
  // transcripts (CC 2.1.270): input { delaySeconds, prompt, reason, noop } or { stop: true }.
  "tool:ScheduleWakeup": "NewActionRow - \"in <delay> · <reason>\" / \"stopped · N cancelled\" (B271, lib/conversation-new scheduleTitle)",
  // s836 point 8: a session-local agent catalogue call. Its result is the `listing` field below.
  "tool:ListAgents": "InlineToolChip - one line, inline (lib/inline-tools)",
  // s839 (CC 2.1.272): the recurring sibling of ScheduleWakeup. Measured input { cron, prompt };
  // the schedule in words arrives on `toolUseResult.humanSchedule` below.
  "tool:CronCreate": "NewActionRow - \"scheduled: <humanSchedule> · recurring|once\" (B271, lib/conversation-new scheduleTitle)",
  // s841 point 6 (CC_DRIFT on 2.1.272): CronCreate's sibling, measured as input { id } with no
  // structured result. Rendered as an inline chip - a cancelled schedule is a state change, and a
  // tool whose sibling is rendered cannot be the one that disappears.
  "tool:CronDelete": "NewActionRow - the generic action row",
  "tool:CronList": "NewActionRow - the generic action row",

  // --- tool-result fields a widget reads ---
  "toolUseResult.stdout": "Bash output",
  "toolUseResult.stderr": "Bash output",
  "toolUseResult.content": "the generic result body",
  "toolUseResult.file": "Read/Write row",
  "toolUseResult.filePath": "Edit row",
  "toolUseResult.type": "Edit row (create/update)",
  "toolUseResult.bashEditDiff": "BashEdits rows (T1746 item 13)",
  "toolUseResult.structuredPatch": "the Edit widget's applied patch (T1748)",
  "toolUseResult.originalFile": "the left side of the applied patch (T1748)",
  "toolUseResult.userModified": "the Edit row's 'user modified' badge (T1748)",
  "toolUseResult.timedOutAfterMs": "the Bash row's 'timed out -> background' note (T1748)",
  "toolUseResult.returnCodeInterpretation": "the Bash row's exit-code note (T1748)",
  "toolUseResult.agentId": "the Agent row's link to the worker transcript (T1748)",
  "toolUseResult.isAsync": "the Agent row's async/resumed chip (T1748)",
  "toolUseResult.resumedAgentId": "the Agent row's async/resumed chip (T1748)",
  "toolUseResult.outputFile": "the Agent row's output-file link (T1748)",
  "toolUseResult.backgroundTaskId": "the Bash/Agent background chip (T1748)",
  "toolUseResult.description": "the Agent row's title",
  "toolUseResult.result": "the generic result body",
  "toolUseResult.message": "the generic result body",
  "toolUseResult.answers": "the AskUserQuestion answer row",
  "toolUseResult.questions": "the AskUserQuestion card",
  "toolUseResult.matches": "Grep/Glob rows",
  "toolUseResult.query": "Grep/Glob/WebSearch rows",
  "toolUseResult.url": "WebFetch row",
  // --- s836 point 8: fields the generic result body already prints ---
  "toolUseResult.results": "the generic result body (search / list results)",
  "toolUseResult.listing": "the generic result body (ListAgents' catalogue)",
  "toolUseResult.allowedTools": "the generic result body (the agent's tool allowlist)",
  // --- B271: Claude Code's own schedule, back on the action row (B264 had dropped them) ---
  "toolUseResult.scheduledFor": "NewActionRow (B271, lib/conversation-new scheduleTitle): ScheduleWakeup's wake time, in the row's tooltip",
  "toolUseResult.clampedDelaySeconds": "NewActionRow (B271, lib/conversation-new scheduleTitle): the delay ScheduleWakeup will really use",
  "toolUseResult.wasClamped": "NewActionRow (B271, lib/conversation-new scheduleTitle): ScheduleWakeup's '(clamped from <asked>)'",
  "toolUseResult.stopped": "NewActionRow (B271, lib/conversation-new scheduleTitle): ScheduleWakeup's 'stopped'",
  "toolUseResult.cancelledWakeups": "NewActionRow (B271, lib/conversation-new scheduleTitle): ScheduleWakeup's 'stopped · N cancelled'",
  "toolUseResult.humanSchedule": "NewActionRow (B271, lib/conversation-new scheduleTitle): CronCreate's schedule in Claude Code's words",
  "toolUseResult.recurring": "NewActionRow (B271, lib/conversation-new scheduleTitle): CronCreate's '· recurring' / '· once'",
  "toolUseResult.task_id": "NewActionRow (B271, lib/conversation-new scheduleTitle): TaskStop's task id, in the row's tooltip",
  "toolUseResult.task_type": "NewActionRow (B271, lib/conversation-new scheduleTitle): TaskStop's 'stopped <task_type>'",
  "toolUseResult.command": "NewActionRow (B271, lib/conversation-new scheduleTitle): TaskStop's '· <command>'",
  // --- s839 (CC 2.1.272): the session resuming itself ---
  "origin:auto-continuation":
    "UserTextMessage 'auto-continued' strip (lib/user-turn-origin) - CC resumed the session " +
    "itself after a usage-limit reset",
};

/** shape -> the reason it is deliberately not rendered. */
export const KNOWN_DROPPED = {
  // --- s836 point 8: measured on CC 2.1.270, deliberately not rendered ---
  "toolUseResult.staleReadFileStateHint":
    "CC's internal hint that a file was re-read after an edit - plumbing for the model, not a " +
    "fact about the conversation",
  // s839: the same family, one field later - CC telling itself it re-read the file and carried on.
  "toolUseResult.staleRecovered":
    "CC's flag that it recovered from that stale read state by itself; the edit either applied or " +
    "errored, and the row already says which",
  "toolUseResult.durationSeconds":
    "how long a search took; the row already shows what it found, and a sub-second figure per " +
    "call is noise the operator did not ask for",
  "toolUseResult.searchCount":
    "how many searches a single call ran internally - an implementation detail of the tool",
  "toolUseResult.persistedOutputPath":
    "where CC spilled an oversized tool output; the row's 'full output in <file>' link already " +
    "carries it (see CollapsibleOutput)",
  "toolUseResult.persistedOutputSize":
    "the size of that spill file - the same link says it",
  // --- content-level drops ---
  "user:isMeta:image-dims-note":
    "CC's own [Image: original WxH, displayed at ...] note - a coordinate hint written for the " +
    "model, dropped by both render paths (T1751 item 6, s832; see src/lib/image-record.ts)",
  // --- records ---
  "record:atis-latch": "an empty latch marker ({atis:''}) — session plumbing, no payload",
  "record:bridge-session": "the web bridge's own session + owner ids; internal identifiers",
  "record:last-prompt": "a copy of the prompt the user row already carries",
  "record:file-history-snapshot": "CC's undo store, not conversation",
  "record:file-history-delta": "CC's undo store, not conversation",
  "record:summary": "CC's own session summary, shown in the resume list instead",
  "record:mode": "superseded by `permission-mode`, which is rendered",
  "record:frame-link": "internal linkage between transcript frames",
  "record:agent-name": "the agent label the sidebar already shows",
  // Found by the drift gate itself on its first run (T1748, s832): absent from the s832 transcript,
  // present in two others on the same CC version. A per-session cost + per-model token rollup
  // ({totalCostUSD, modelUsage:{...}}); the pane statusline and the usage panel own that surface,
  // and a cost line inside the conversation is not what the operator reads a transcript for.
  "record:cost-state": "a per-session cost rollup; the statusline and usage panel own that surface",
  "queue-operation:dequeue": "the queued message being SENT — its user row renders it",
  "queue-operation:remove": "a queued message withdrawn before sending; nothing was said",

  // --- system subtypes ---
  "system:hook_started": "the paired hook_response carries the outcome",
  "system:hook_response": "folded into the per-turn hook summary",
  "system:not_ready_warning": "emitted while a session is still coming up; nothing actionable",
  "system:task_started": "the Agent row already says a task started",
  "system:task_notification": "rendered from the user-role record instead (NewSubagentReportRow)",

  // --- attachments: prompt plumbing CC's own TUI does not render either ---
  "attachment:total_tokens_reminder": "a budget reminder aimed at the model",
  "attachment:batching_reminder_sent": "an instruction to the model about tool batching",
  "attachment:bash_output_audience_note": "an instruction to the model about its own output",
  "attachment:queued_command": "a DUPLICATE of the queue-operation enqueue record, which is rendered",
  "attachment:hook_additional_context": "context a hook injected for the model",
  "attachment:hook_success": "a hook that did what it was asked; the summary row covers failures",
  "attachment:skill_listing": "the skill catalogue injected into the prompt",
  "attachment:deferred_tools_delta": "tool-availability bookkeeping",
  "attachment:deferred_tools_record": "tool-availability bookkeeping",
  "attachment:task_reminder": "a reminder aimed at the model",
  "attachment:environment": "the environment block injected into the prompt",
  "attachment:remote_session_change": "remote-control bookkeeping",
  "attachment:auto_mode": "mode bookkeeping; the mode chip shows the state",
  "attachment:agent_listing_delta": "the agent catalogue injected into the prompt",
  "attachment:prompt_snapshot": "a copy of the prompt for CC's own replay",
  "attachment:date": "the date injected into the prompt",
  "attachment:date_change": "the date injected into the prompt",
  "attachment:command_permissions": "permission bookkeeping; the mode chip shows the state",
  "attachment:model": "the model injected into the prompt; the model chip shows it",
  "attachment:session_context": "session metadata injected into the prompt",
  "attachment:instructions": "the agent-definition text injected before a turn",
  "attachment:silent_turn_reminder": "an instruction to the model about how to answer",
  // s839 (CC 2.1.272): {scope:"partial", from:{messageId, thinkingIndex}} — CC dropping an older
  // thinking block from the PROMPT to save context. The transcript still carries that block, and
  // the launcher renders it from there, so the note is about the prompt, not the conversation.
  "attachment:thinking_stripped":
    "CC dropped an earlier thinking block from the prompt for context; the block itself is still " +
    "in the transcript and still rendered",

  // --- tools without a dedicated widget (GenericToolUI renders name + input + output) ---
  "tool:SendMessage": "generic widget: name, recipient and message are all visible",
  "tool:ToolSearch": "generic widget: the query and its results are visible",
  "tool:MCP": "generic widget",
  "tool:PowerShell": "generic widget",

  // --- tool-result fields that carry nothing the operator can act on ---
  "toolUseResult.interrupted": "the pane already shows an interrupted turn",
  "toolUseResult.isImage": "the content block's own type answers this",
  "toolUseResult.noOutputExpected": "an internal hint to CC's renderer",
  "toolUseResult.oldString": "the Edit widget renders this from the tool INPUT",
  "toolUseResult.newString": "the Edit widget renders this from the tool INPUT",
  "toolUseResult.replaceAll": "the Edit widget renders this from the tool INPUT",
  "toolUseResult.prompt": "the dispatch prompt; the Agent row shows its description",
  "toolUseResult.status": "duplicated by the row's own success/error state",
  "toolUseResult.success": "duplicated by the row's own success/error state",
  "toolUseResult.pin": "CC's internal handle for a resumed agent",
  "toolUseResult.bytes": "size, already in the output row's size label",
  "toolUseResult.code": "duplicated by the row's own success/error state",
  "toolUseResult.codeText": "duplicated by the row's own success/error state",
  "toolUseResult.durationMs": "per-tool timing; the turn footer carries the turn's duration",
  "toolUseResult.annotations": "WebFetch source annotations, already in the body",
  "toolUseResult.backgroundCwdHint": "a note to the model about its own cwd",
  "toolUseResult.canReadOutputFile": "a capability flag for the model",
  "toolUseResult.resolvedModel": "the model the subagent runs; the strip shows it from disk",
  "toolUseResult.commandName": "the slash command, already on the command row",
  "toolUseResult.total_deferred_tools": "tool-availability bookkeeping",
  // --- s839 (CC 2.1.272): CronCreate's remaining result fields ---
  "toolUseResult.id":
    "the cron job's internal handle, CC's argument to a later CronDelete; the row says WHEN the " +
    "job runs, which is the fact the operator reads (same verdict as `pin`)",
  "toolUseResult.durable":
    "whether the schedule survives past this session; every job measured is session-only and CC " +
    "says so in the result prose - a boolean the operator cannot act on",
};

/** Shapes present in neither list, newest-first by count. */
export function unclassified(counts) {
  const out = [];
  for (const [shape, count] of counts) {
    if (shape in RENDERED || shape in KNOWN_DROPPED) continue;
    out.push({ shape, count });
  }
  return out.sort((a, b) => b.count - a.count);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function main(argv) {
  const asJson = argv.includes("--json");
  const files = argv.filter((a) => !a.startsWith("--"));
  if (files.length === 0) {
    console.error("usage: transcript-shapes.mjs <transcript.jsonl> [...] [--json]");
    return 2;
  }
  const counts = new Map();
  let unparsable = 0;
  for (const file of files) {
    const one = collectShapes(readFileSync(file, "utf8"));
    unparsable += one.unparsable;
    for (const [shape, n] of one.counts) counts.set(shape, (counts.get(shape) ?? 0) + n);
  }
  const novel = unclassified(counts);
  if (asJson) {
    console.log(
      JSON.stringify(
        {
          files,
          shapes: counts.size,
          unparsable,
          unclassified: novel,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`${counts.size} distinct shapes across ${files.length} transcript(s); ${unparsable} unparsable line(s)`);
    if (novel.length === 0) {
      console.log("all classified (RENDERED or KNOWN_DROPPED)");
    } else {
      console.log(`\n${novel.length} UNCLASSIFIED shape(s) — each needs a verdict:`);
      for (const { shape, count } of novel) console.log(`  ${shape}  (${count})`);
    }
  }
  return novel.length === 0 ? 0 : 1;
}

// Run only as a CLI, never on import (the vitest suite imports the lists above).
if (process.argv[1] && process.argv[1].endsWith("transcript-shapes.mjs")) {
  process.exit(main(process.argv.slice(2)));
}
