// Pure stream-json → RenderedMessage[] reducers (extracted from StreamView, unit-tested). Per-block
// assistant events share one msgId: `mergeBlocks` merges them (replacing lost 21 of 22 tool_use
// blocks once).

import { classifyApiError } from "@/lib/api-error-record";
import type { RenderedMessage, RenderedBlock, ToolResultData, RawContentBlock } from "@/lib/claude-session";
import type { TranscriptMessage } from "@/lib/tauri";
import { classifyUserTurn, LABELS } from "@/lib/user-turn-origin";
import { parsePastedContent, stripPastedContentTags } from "@/lib/paste-snippet";
import { isNarrationSignature } from "@/lib/thinking-narration";
import { dedupeImages, isImageDimsNote, parseImageRefLine, type ImageRef } from "@/lib/image-record";
import { PRODUCT } from "@/lib/product";
import { replayedAuqMeta } from "@/lib/auq-history";
import { historyTurnFooterText } from "@/lib/turn-duration";
import { RECAP_TITLE } from "@/lib/recap";
import { messageText } from "@/lib/mid-turn-queue";

// T757: these run on the live-stream hot path (per token delta), so the diagnostic logging is
// DEV-only; real protocol-drift warnings (unknown block / event types) stay unconditional.
const DEV = import.meta.env.DEV;

/** B69: `thinkingDurationMs` on the record carrying the thinking block (CC 2.1.287+, MEASURED on
 *  2.1.291). Anything but a positive number = unknown; the fold says "Thought" with no time. */
function thinkingDuration(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
}

function thinkingBlock(thinking: string, durationMs: number | undefined): RenderedBlock {
  return durationMs === undefined ? { type: "thinking", thinking } : { type: "thinking", thinking, durationMs };
}

export function upsertPartialMessage(
  prev: RenderedMessage[],
  msgId: string,
  accumulatedText: string,
): RenderedMessage[] {
  const existing = prev.find((m) => m.id === msgId);
  if (existing) {
    if (DEV) {
      const existingToolCount = existing.contentBlocks.filter((b) => b.type === "tool_use").length;
      console.warn("[upsertPartialMessage] REPLACING contentBlocks for existing msg", {
        msgId,
        existingBlocks: existing.contentBlocks.length,
        existingTools: existingToolCount,
        existingFinalized: existing.finalized,
        newAccumulatedTextLen: accumulatedText.length,
        WARN_DATA_LOSS: existingToolCount > 0 ? "YES — tool_use blocks will be lost!" : "no",
      });
    }
    return prev.map((m) => m.id === msgId
      ? { ...m, contentBlocks: [{ type: "text", text: accumulatedText }] }
      : m
    );
  }
  if (DEV) console.info("[upsertPartialMessage] NEW msg", { msgId, textLen: accumulatedText.length });
  return [...prev, {
    id: msgId,
    role: "assistant",
    contentBlocks: [{ type: "text", text: accumulatedText }],
    timestamp: Date.now(),
    finalized: false,
  }];
}

/** Stream-json emits one assistant event per content block, all sharing the turn's msgId: MERGE the
 *  incoming blocks into the existing ones with per-block dedup (replacing them lost 21 of 22
 *  tool_use blocks). */
export function mergeBlocks(existing: RenderedBlock[], incoming: RenderedBlock[]): RenderedBlock[] {
  const result = [...existing];
  for (const newBlock of incoming) {
    if (newBlock.type === "tool_use") {
      // Dedup tool_use by toolUseId -- the same id may appear in update events with newer
      // input data or initial → final transitions. Replace preserving array position.
      const idx = result.findIndex(
        (b) => b.type === "tool_use" && b.toolUseId === newBlock.toolUseId,
      );
      if (idx >= 0) {
        // Preserve any result that was already attached to existing block
        const existingResult = (result[idx] as Extract<RenderedBlock, { type: "tool_use" }>).result;
        result[idx] = existingResult ? { ...newBlock, result: existingResult } : newBlock;
      } else {
        result.push(newBlock);
      }
    } else if (newBlock.type === "text") {
      // Streaming text growth: if previous block at end is same type AND new text
      // starts with the previous text → REPLACE (incremental update). Else APPEND.
      const last = result[result.length - 1];
      if (last && last.type === "text" && newBlock.text.startsWith(last.text)) {
        result[result.length - 1] = newBlock;
      } else {
        result.push(newBlock);
      }
    } else if (newBlock.type === "thinking") {
      const last = result[result.length - 1];
      if (last && last.type === "thinking" && newBlock.thinking.startsWith(last.thinking)) {
        result[result.length - 1] = newBlock;
      } else {
        result.push(newBlock);
      }
    } else {
      // system or unknown — append defensively
      result.push(newBlock);
    }
  }
  return result;
}

export function finalizeAssistantMessage(
  prev: RenderedMessage[],
  evt: { type: "assistant"; message: { id: string; content: RawContentBlock[] }; thinkingDurationMs?: unknown },
  /** T1645: called for a block kind we cannot render, so the caller (it knows the session) can put
   *  it in the raw-protocol inspector. Keeps this reducer pure. */
  onUnknownBlock?: (kind: string, raw: unknown) => void,
): RenderedMessage[] {
  const msgId = evt.message.id;
  const durationMs = thinkingDuration(evt.thinkingDurationMs);
  // B622: what a request Claude Code gave up on lets him do (Retry, the reset) - from the record
  const apiError = classifyApiError(evt);
  const blocks: RenderedBlock[] = evt.message.content.map((b): RenderedBlock => {
    if (b.type === "text") return { type: "text", text: b.text as string };
    // B516 (reports 2026-11-16, Claude Code 2.1.326): the advisor is a server tool. Claude asking it
    // is a `server_tool_use` named "advisor"; its answer an `advisor_tool_result`, sent to Claude
    // only (an `advisor_redacted_result`, encrypted) - Claude Code shows no text of it either.
    // Any other server tool stays a reported drift (below) until it is measured.
    if (b.type === "server_tool_use" && b.name === "advisor") return { type: "system", text: "Asked the advisor" };
    if (b.type === "advisor_tool_result") {
      const answer = (b.content as { text?: unknown } | undefined)?.text;
      const text = typeof answer === "string" ? answer.trim() : "";
      return text
        ? { type: "system", text: `The advisor: ${text}` }
        : { type: "system", text: "The advisor answered Claude (the answer goes to Claude only)" };
    }
    if (b.type === "tool_use") return { type: "tool_use", toolUseId: b.id as string, toolName: b.name as string, input: b.input as Record<string, unknown> };
    // T1797: an Opus 5.5 progress note arrives as a thinking block; it is a message, not a fold.
    if (b.type === "thinking") {
      return isNarrationSignature(b.signature as string | undefined)
        ? { type: "text", text: b.thinking as string }
        : thinkingBlock(b.thinking as string, durationMs);
    }
    // T607: an unknown content-block type (a future CC block, e.g. server_tool_use) is labelled,
    // kept inspectable and logged, never a bare JSON blob or a silent drop.
    console.warn("[finalizeAssistantMessage] unknown content block type — protocol drift?", b?.type, b);
    onUnknownBlock?.(String(b?.type ?? "?"), b);
    return {
      type: "text",
      text: `⚠ Unknown block type "${b?.type ?? "?"}" — ${PRODUCT} can't render it (possible Claude Code protocol change). Raw content:\n\n\`\`\`json\n${JSON.stringify(b, null, 2)}\n\`\`\``,
    };
  });
  const blockCounts = {
    text: blocks.filter((b) => b.type === "text").length,
    tool_use: blocks.filter((b) => b.type === "tool_use").length,
    thinking: blocks.filter((b) => b.type === "thinking").length,
    total: blocks.length,
  };
  const cleaned = prev.filter((m) =>
    m.role !== "assistant" || m.finalized || m.id === msgId
  );
  const existing = cleaned.find((m) => m.id === msgId);
  if (existing) {
    const merged = mergeBlocks(existing.contentBlocks, blocks);
    if (DEV) {
      const droppedCount = prev.filter((m) => m.role === "assistant" && !m.finalized && m.id !== msgId).length;
      console.info("[finalizeAssistantMessage] MERGE", {
        msgId,
        incomingBlocks: blockCounts,
        existingBlocks: existing.contentBlocks.length,
        mergedBlocks: merged.length,
        prevTotalMessages: prev.length,
        droppedUnfinalizedAssistants: droppedCount,
      });
    }
    return cleaned.map((m) =>
      m.id === msgId ? { ...m, contentBlocks: merged, finalized: true, ...(apiError ? { apiError } : {}) } : m
    );
  }
  if (DEV) {
    const droppedCount = prev.filter((m) => m.role === "assistant" && !m.finalized && m.id !== msgId).length;
    console.info("[finalizeAssistantMessage] NEW", {
      msgId,
      incomingBlocks: blockCounts,
      prevTotalMessages: prev.length,
      droppedUnfinalizedAssistants: droppedCount,
    });
  }
  // B352: a closing reply Claude Code wrote BEFORE a message he sent by hand (its record lands
  // 2-5 s after the done line on screen) goes above his bubble, not below it.
  const ts = recordTime((evt as { timestamp?: unknown }).timestamp);
  return placeBeforeLaterSends(
    cleaned,
    { id: msgId, role: "assistant", contentBlocks: blocks, timestamp: ts ?? Date.now(), finalized: true, ...(apiError ? { apiError } : {}) },
    ts,
  );
}

/** B352: a transcript record's ISO `timestamp` as epoch ms, or null. */
export function recordTime(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * B352 (from the B317 review): rows are placed in arrival order, so a record Claude Code wrote
 * before he sent a message - the previous turn's closing reply or done line, landing seconds after
 * the screen ended the turn - fell below his new bubble. A row whose record time `ts` is earlier
 * than the trailing bubbles he sent from the launcher (`user-local-*`, stamped at the send) goes
 * above them; without a time, or with nothing of his after it, it is appended as before.
 */
export function placeBeforeLaterSends(prev: RenderedMessage[], row: RenderedMessage, ts: number | null): RenderedMessage[] {
  let at = prev.length;
  if (ts !== null) {
    while (at > 0) {
      const m = prev[at - 1]!;
      if (m.role !== "user" || !m.id.startsWith("user-local-") || m.timestamp <= ts) break;
      at--;
    }
  }
  return at === prev.length ? [...prev, row] : [...prev.slice(0, at), row, ...prev.slice(at)];
}

export function attachToolResult(
  prev: RenderedMessage[],
  toolUseId: string,
  result: ToolResultData,
): RenderedMessage[] {
  // tool_use ids are unique, so at most one block matches: rebuild only that message and return the
  // rest by their ORIGINAL reference (React.memo-stable), stopping at the match.
  let matched = false;
  const next = prev.map((m) => {
    if (matched) return m;
    let blockMatched = false;
    const contentBlocks = m.contentBlocks.map((b) => {
      if (!blockMatched && b.type === "tool_use" && b.toolUseId === toolUseId) {
        blockMatched = true;
        return { ...b, result };
      }
      return b;
    });
    if (blockMatched) {
      matched = true;
      return { ...m, contentBlocks };
    }
    return m;
  });
  if (DEV) console.info("[attachToolResult]", { toolUseId, matched, isError: result.isError });
  return next;
}

/** T569: attach the injected SKILL.md body to its Skill tool_use block (a chip + on-demand preview). */
export function attachSkillBody(prev: RenderedMessage[], toolUseId: string, body: string): RenderedMessage[] {
  // As attachToolResult: rebuild only the matched message; the rest keep their reference (s545).
  let matched = false;
  return prev.map((m) => {
    if (matched) return m;
    let blockMatched = false;
    const contentBlocks = m.contentBlocks.map((b) => {
      if (!blockMatched && b.type === "tool_use" && b.toolUseId === toolUseId) {
        blockMatched = true;
        return { ...b, skillBody: body };
      }
      return b;
    });
    if (blockMatched) {
      matched = true;
      return { ...m, contentBlocks };
    }
    return m;
  });
}

/** T350: a historic transcript (JSONL) -> the RenderedMessage[] a live session uses:
 *   text → text, thinking → thinking, tool_use → tool_use (input + tool_name),
 *   tool_result → attached to the prior tool_use (content + is_error).
 * A user message holding ONLY a tool_result (CC's protocol, not a prompt) is skipped; mixed is kept. */
export function transcriptToRenderedMessages(transcript: TranscriptMessage[]): RenderedMessage[] {
  // Map from tool_use_id → a reference to the RenderedBlock, to attach the tool_result post-hoc.
  const toolUseRefs = new Map<string, { type: "tool_use"; toolUseId: string; toolName: string; input: Record<string, unknown>; result?: { content: string | unknown[]; isError: boolean } }>();
  const out: RenderedMessage[] = [];
  // B493 (15): the done line of the turn the previous message closed, pushed at the top of the next
  // iteration (and after the loop), so a message skipped below still gets its turn's line.
  let pendingFooter: RenderedMessage[] = [];

  for (let idx = 0; idx < transcript.length; idx++) {
    if (pendingFooter.length) {
      out.push(...pendingFooter);
      pendingFooter = [];
    }
    const msg = transcript[idx]!;
    const ts = msg.timestamp ? Date.parse(msg.timestamp) : Date.now();
    pendingFooter = [historyWaitRow(msg, idx), historyFooter(msg, idx)].filter((m): m is RenderedMessage => m !== null);
    const role: RenderedMessage["role"] =
      msg.role === "user"
        ? "user"
        : msg.role === "assistant"
          ? "assistant"
          : "system";
    const renderedBlocks: RenderedBlock[] = [];
    let hasNonToolResult = false;

    for (const blk of msg.blocks) {
      if (blk.kind === "text" && blk.text) {
        // T1746: on replay an attached screenshot arrives as `[Image: source: <path>]` and is
        // converted like the live path does. T1751: CC's `[Image: original WxH, displayed at ...]`
        // note is for the model, dropped on both paths (scripts/transcript-shapes.mjs).
        if (isImageDimsNote(blk.text)) {
          continue;
        }
        // T1779: no raw `<pasted_content>` tag on replay either (the live half is in StreamView).
        const wrapped = parsePastedContent(blk.text);
        if (wrapped.pastes.length > 0) {
          // B85: a paste never folds - the body is his message at any length.
          const body = [withoutImageMarkers(wrapped.rest), ...wrapped.pastes].filter(Boolean).join("\n").trim();
          if (body) renderedBlocks.push({ type: "text", text: body });
          hasNonToolResult = true;
          continue;
        }
        const imageRef = parseImageRefLine(blk.text);
        if (imageRef) {
          renderedBlocks.push({
            type: "image",
            dataUrl: imageRef.dataUrl,
            path: imageRef.path,
            caption: imageRef.caption,
          });
        } else if (role === "system" && msg.subtype === "away_summary") {
          // B493 (19): Claude Code's `※ recap:` line, with its label (as live).
          renderedBlocks.push({ type: "system", text: blk.text, title: RECAP_TITLE });
        } else {
          renderedBlocks.push({ type: "text", text: blk.text });
        }
        hasNonToolResult = true;
      } else if (blk.kind === "image" && blk.text) {
        // T1790: the replay's picture - the Rust reader carries the inline bytes as a data URL. No
        // `dedupeImages` here: this is the only door on the replay path.
        renderedBlocks.push({ type: "image", dataUrl: blk.text, path: null, caption: "" });
        hasNonToolResult = true;
      } else if (blk.kind === "thinking" && blk.text) {
        // T1797: as live - a progress note is a message, reasoning folds.
        renderedBlocks.push(
          isNarrationSignature(blk.signature)
            ? { type: "text", text: blk.text }
            : thinkingBlock(blk.text, replayedThinkingMs(transcript, idx, ts, msg.thinking_duration_ms)),
        );
        hasNonToolResult = true;
      } else if (blk.kind === "tool_use" && blk.tool_use_id && blk.tool_name) {
        const input = (blk.tool_input as Record<string, unknown>) ?? {};
        const ref = {
          type: "tool_use" as const,
          toolUseId: blk.tool_use_id,
          toolName: blk.tool_name,
          input,
        };
        renderedBlocks.push(ref);
        toolUseRefs.set(blk.tool_use_id, ref);
        hasNonToolResult = true;
      } else if (blk.kind === "tool_result" && blk.tool_use_id) {
        // Attach to the prior tool_use if it exists. The tool widget shows the result
        // inline (Bash stdout, Read content, Edit diff, etc.) -- the same flow as live.
        const ref = toolUseRefs.get(blk.tool_use_id);
        if (ref) {
          const content = blk.tool_result_content ?? "";
          // B493 (13): the answers of a question card, as the live path carries them in `meta`.
          const meta = ref.toolName === "AskUserQuestion" ? replayedAuqMeta(ref.input, msg.tool_answers, content, msg.tool_annotations) : undefined;
          ref.result = {
            content,
            isError: blk.is_error ?? false,
            ...(meta ? { meta } : {}),
            ...(msg.timestamp ? { atMs: ts } : {}),
          };
        }
      } else if (blk.kind === "tool_result_image" && blk.tool_use_id && blk.text) {
        // T1904: an image part of that result (an MCP screenshot), sent by the Rust reader as a data
        // URL after it, folded back into the part array the live stream carries (`ToolResultImages`).
        const ref = toolUseRefs.get(blk.tool_use_id);
        const m = /^data:([^;,]+);base64,(.*)$/s.exec(blk.text);
        if (ref?.result && m) {
          const prev = ref.result.content;
          const parts = Array.isArray(prev) ? prev : prev ? [{ type: "text", text: prev }] : [];
          ref.result = {
            ...ref.result,
            content: [...parts, { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } }],
          };
        }
      }
    }

    // Skip user messages with no non-tool-result content (claude-code internal protocol --
    // tool_result lines are displayed by the widgets attached to the prior tool_use).
    if (role === "user" && !hasNonToolResult) {
      continue;
    }
    if (renderedBlocks.length === 0) {
      continue;
    }
    // s811: label non-human user turns like the live path (classifyUserTurn), from the outer-line
    // markers. Unlike live, an UNMARKED turn is human: transcripts from CC versions before the
    // markers would otherwise mislabel the operator's whole history.
    const originLabel =
      role === "user"
        ? classifyUserTurn({
            isMeta: msg.is_meta === true ? true : undefined,
            origin: msg.origin_kind ? { kind: msg.origin_kind } : { kind: "human" },
            // B282: a `peer` record is told apart by its text (a cross-session wrapper or an agent-message envelope).
            message: { content: renderedBlocks.filter((b) => b.type === "text") },
          }).label
        : undefined;
    out.push({
      id: `history-${idx}-${ts}`,
      role,
      contentBlocks: renderedBlocks,
      timestamp: Number.isNaN(ts) ? Date.now() : ts,
      finalized: true,
      ...(originLabel ? { originLabel } : {}),
      ...(msg.mid_turn ? { midTurn: "inserted" as const } : {}), // B833: as live, with its note
    });
  }

  out.push(...pendingFooter);
  // T350: merge consecutive same-role messages, as live merges per message.id: CC may write one
  // assistant turn across several lines. Within a 5 min window, so turn boundaries stay.
  return mergeConsecutiveSameRole(out);
}

/** B585 review (4): the replayed waiting row of a sub-turn that ended with background agents
 *  pending - the live pane's line when Claude Code's screen showed no done line (a replay has no
 *  screen, so the record's count is the words). Null when none. */
function historyWaitRow(msg: TranscriptMessage, idx: number): RenderedMessage | null {
  const n = msg.turn_waiting_agents;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return null;
  const at = msg.timestamp ? Date.parse(msg.timestamp) : NaN;
  return {
    id: `history-wait-${idx}`,
    role: "system",
    contentBlocks: [{ type: "system", text: `✻ Waiting for ${n} background ${n === 1 ? "agent" : "agents"} to finish` }],
    timestamp: Number.isNaN(at) ? 0 : at,
    finalized: true,
  };
}

/** B493 (15): the replayed done line for a message that closed a turn, or null. */
function historyFooter(msg: TranscriptMessage, idx: number): RenderedMessage | null {
  const ms = msg.turn_duration_ms;
  // B493 review: a record with no time of its own ends where the message it closes was written.
  const at = msg.turn_ended_at ?? msg.timestamp;
  const endedAt = at ? Date.parse(at) : NaN;
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0 || Number.isNaN(endedAt)) return null;
  return {
    id: `history-done-${idx}-${endedAt}`,
    role: "system",
    contentBlocks: [{ type: "system", text: historyTurnFooterText(ms, endedAt) }],
    timestamp: endedAt,
    finalized: true,
  };
}

/**
 * B493 (17): a replayed thinking fold's time. Claude Code's own history prints the span from the
 * record before it (the prompt or the tool result the model answered) to the thinking record - 44 s
 * where the record's `thinkingDurationMs` said 2.2 s (MEASURED, 2.1.319, summarized thinking). The
 * field is a floor: a span under it is not a span. With no record before it (the history's cut) or
 * no times, the field itself; with no field, nothing (B69: that Claude Code printed no time).
 */
function replayedThinkingMs(
  transcript: TranscriptMessage[],
  idx: number,
  ts: number,
  fieldMs: number | undefined,
): number | undefined {
  // A record without the field is from a Claude Code that printed no time (B69): none here either.
  const floor = thinkingDuration(fieldMs);
  if (floor === undefined) return undefined;
  // B493 review: no span to measure (no time on this record, none on the one before, or the first
  // record of the tail window) - the record's own figure, as before B493.
  const own = transcript[idx]?.timestamp ? ts : NaN;
  const prev = idx > 0 ? transcript[idx - 1] : undefined;
  const prevTs = prev?.timestamp ? Date.parse(prev.timestamp) : NaN;
  if (Number.isNaN(prevTs) || Number.isNaN(own)) return floor;
  // Whole seconds, cut as Claude Code cuts them (44.8 s prints "44s"; the fold would round to 45).
  return thinkingDuration(Math.floor(Math.max(ts - prevTs, floor) / 1000) * 1000);
}

/**
 * T1368 F3: live-stream eviction. `messages[]` holds full tool outputs and grew without bound
 * (Virtuoso virtualises the DOM, not the heap). Returns the split once `cap + slack` is crossed
 * (hysteresis), else null; evicted messages go to the resume path's "older" buffer ("Show older").
 * A tool_result for an evicted message would not attach, which needs a 300+ message turn.
 */
export function splitLiveOverflow(
  messages: RenderedMessage[],
  cap: number,
  slack: number,
): { overflow: RenderedMessage[]; recent: RenderedMessage[] } | null {
  if (messages.length <= cap + slack) return null;
  return {
    overflow: messages.slice(0, messages.length - cap),
    recent: messages.slice(-cap),
  };
}

function hasText(m: RenderedMessage): boolean {
  return m.contentBlocks.some((b) => b.type === "text");
}

export function mergeConsecutiveSameRole(messages: RenderedMessage[]): RenderedMessage[] {
  const merged: RenderedMessage[] = [];
  const FIVE_MIN_MS = 5 * 60 * 1000;
  // D-223: the 5-min window is measured from the previously APPENDED message (the group shows the
  // first one's time); from the first, a 30-min turn rendered as 6 messages.
  let lastAppendedTs = Number.NEGATIVE_INFINITY;
  for (const msg of messages) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.role === msg.role &&
      // s811: never merge turns of different ORIGIN (a task-notification in his own voice).
      (last.originLabel ?? null) === (msg.originLabel ?? null) &&
      // B282: each peer message (cross-session or a subagent's) is its own card (a user row draws its first text block).
      msg.originLabel !== LABELS.peer &&
      // B493: a system row draws its first block only (MessageDispatch): a turn's done line and the
      // recap after it stay two rows.
      msg.role !== "system" &&
      // B324 review: a user row draws its first text block only, so two user rows that both carry
      // words are never joined (an interrupt row swallowed his next prompt on resume; live never
      // merged them - it merges by message id).
      !(msg.role === "user" && hasText(last) && hasText(msg)) &&
      Math.abs(msg.timestamp - lastAppendedTs) <= FIVE_MIN_MS
    ) {
      // Merge blocks — `last` is OUR copy (pushed below), safe to mutate.
      last.contentBlocks = [...last.contentBlocks, ...msg.contentBlocks];
      lastAppendedTs = msg.timestamp;
      continue;
    }
    // s382: push a shallow COPY; mutating the caller's object hid the change from memo / selectors.
    merged.push({ ...msg, contentBlocks: [...msg.contentBlocks] });
    lastAppendedTs = msg.timestamp;
  }
  return merged;
}

/**
 * T1790: WHICH painted bubble this transcript row belongs to (an index), or -1. Guessing "the last
 * user message" put A's pictures on B when A's row arrived after B was sent.
 *
 * Claude Code echoes no client-side id (MEASURED: `promptId` is CC's own UUID on 3083 of 3085 rows,
 * and on the PTY there is no field to carry one). Rejected: a zero-width marker (it would enter the
 * model's prompt and the transcript for good) and send order (hook-injected turns interleave). So
 * the id is the composer's own (`user-local-<echoId>`) and a bubble absorbs exactly one row; text
 * equality stays the pairing signal (a resumed session's bubbles have no ids).
 */
export function findLocalUserEcho(
  prev: RenderedMessage[],
  text: string,
  lookBack = 6,
  attachmentPaths: string[] = [],
): number {
  const from = Math.max(0, prev.length - lookBack);
  for (let i = from; i < prev.length; i++) {
    const m = prev[i]!;
    if (m.role !== "user" || !ALREADY_PAINTED_ID.test(m.id)) continue;
    // One send, one row. A bubble that has already taken its row cannot take another's — this is
    // what makes two identical sends two separate messages instead of one absorbing both.
    if (m.echoClaimed) continue;
    // B77: the bubble remembers its attached paths: a `.rar`, a folder or a path with a space
    // (unknown to `ATTACHMENT_PATH`) stayed in the text and the message rendered twice.
    const paths = m.attachmentPaths ? [...attachmentPaths, ...m.attachmentPaths] : attachmentPaths;
    const needle = normalizeUserEchoText(text, paths);
    const hit = needle
      ? m.contentBlocks.some((b) => b.type === "text" && normalizeUserEchoText(b.text, paths) === needle)
      : // T1774: a picture sent with NO words: both sides normalise to nothing,
        // so a wordless user record in the window facing a bubble with pictures IS its record.
        // B77: likewise a non-picture file (its remembered paths, no words).
        m.contentBlocks.some((b) => b.type === "image") ||
        (!!m.attachmentPaths?.length &&
          m.contentBlocks.every((b) => b.type !== "text" || !normalizeUserEchoText(b.text, paths)));
    // The OLDEST unclaimed match wins: rows arrive in the order the messages were sent.
    if (hit) return i;
  }
  return -1;
}

/**
 * B57: a typed slash command and CC's invocation row for it. CC resolves a short name to the
 * plugin's (`/setup` -> `<command-name>/<plugin>:setup</command-name>`). Returns the index of the
 * painted bubble the row belongs to (name = the row's, or its part after `:`; arguments match), or -1.
 */
export function findSlashCommandEcho(prev: RenderedMessage[], name: string, args: string, lookBack = 6): number {
  const short = name.includes(":") ? `/${name.slice(name.indexOf(":") + 1)}` : name;
  const wantArgs = args.replace(/\s+/g, " ").trim();
  for (let i = Math.max(0, prev.length - lookBack); i < prev.length; i++) {
    const m = prev[i]!;
    if (m.role !== "user" || !ALREADY_PAINTED_ID.test(m.id) || m.echoClaimed) continue;
    const texts = m.contentBlocks.filter((b) => b.type === "text");
    if (texts.length !== 1 || texts[0]!.type !== "text") continue;
    const typed = /^(\/\S+)\s*([\s\S]*)$/.exec(texts[0]!.text.trim());
    if (!typed) continue;
    if (typed[1] !== name && typed[1] !== short) continue;
    if (typed[2]!.replace(/\s+/g, " ").trim() !== wantArgs) continue;
    return i;
  }
  return -1;
}

/**
 * B583: two or more painted bubbles in a row that ONE transcript row carries together - prompts
 * typed while Claude worked that Claude Code took as one turn (two `dequeue` records, one user row
 * with both texts). The row is exactly their words, in order, whitespace collapsed (the joiner is
 * Claude Code's: a newline, a blank line or a space all read as one space; words are never glued,
 * so "no" + "thing" is not a row "nothing"). Returns their indices (oldest first), or [] - then the
 * row is not theirs and draws as usual. A single bubble is `findLocalUserEcho`'s.
 */
export function findCombinedUserEcho(prev: RenderedMessage[], text: string, lookBack = 6): number[] {
  const from = Math.max(0, prev.length - lookBack);
  const candidate = (m: RenderedMessage) =>
    m.role === "user" && ALREADY_PAINTED_ID.test(m.id) && !m.echoClaimed && m.midTurn !== "queued";
  for (let s = from; s < prev.length; s++) {
    if (!candidate(prev[s]!)) continue;
    const paths = prev.slice(s).flatMap((m) => (m.role === "user" ? (m.attachmentPaths ?? []) : []));
    const row = normalizeUserEchoText(text, paths);
    if (!row) return [];
    const picked: number[] = [];
    let acc = "";
    for (let i = s; i < prev.length; i++) {
      const m = prev[i]!;
      if (m.role !== "user") continue;
      if (!candidate(m)) break;
      const words = normalizeUserEchoText(messageText(m), m.attachmentPaths);
      if (!words) break;
      acc = acc ? `${acc} ${words}` : words;
      picked.push(i);
      if (acc === row) return picked.length >= 2 ? picked : [];
      if (!row.startsWith(`${acc} `)) break;
    }
  }
  return [];
}

/** Mark the bubble at `idx` as having absorbed its transcript row. Returns a new array. */
export function claimLocalUserEcho(prev: RenderedMessage[], idx: number): RenderedMessage[] {
  if (idx < 0 || idx >= prev.length || prev[idx]!.echoClaimed) return prev;
  const next = [...prev];
  next[idx] = { ...prev[idx]!, echoClaimed: true };
  return next;
}

/**
 * Ids of bubbles already painted for the operator's own words: `user-local-` (the composer, s827)
 * and `queued-` (a `queue-operation` enqueue, T1748). s835 MEASURED: CC writes a mid-turn message
 * TWICE (the enqueue, then a `user` row with the same text), so both are matched.
 */
const ALREADY_PAINTED_ID = /^(user-local-|queued-)/;

/**
 * T1774: has the launcher drawn this message's pictures itself? CC echoes the picture through its
 * OWN door (inline base64 or its cache path), so `imageKey` cannot pair them: a wordless image
 * record right behind a bubble painted with pictures is that bubble's record.
 */
export function hasPaintedImagesInWindow(prev: RenderedMessage[], lookBack = 6): boolean {
  return prev.slice(-lookBack).some(
    (m) =>
      m.role === "user" &&
      ALREADY_PAINTED_ID.test(m.id) &&
      m.contentBlocks.some((b) => b.type === "image"),
  );
}

/** An absolute path to a file the composer attached (the local echo has it, the transcript not):
 *  Unix (`/…`, `~/…`) and Windows (`C:\…`), with the extensions a paste or drop produces. */
const ATTACHMENT_PATH =
  /^(?:\/|~\/|[A-Za-z]:[\\/])\S*\.(?:png|jpe?g|gif|webp|bmp|svg|heic|pdf|txt|md|json|csv|log)$/i;

/** Claude Code's own name for an attached image, written where the path used to be. */
const IMAGE_MARKER = /\[Image #\d+\]/g;

/** T1874: the words around a `<pasted_content>` block minus CC's `[Image #N]` markers (transport). */
export function withoutImageMarkers(text: string): string {
  return text.replace(IMAGE_MARKER, "").trim();
}

/**
 * s835: make the composer's bubble and the transcript's row comparable. MEASURED for one message
 * with a pasted image:
 *   local echo  : "<typed text>\n/var/folders/…/T/claude-launcher-images/clipboard-1789….png"
 *   transcript  : "[Image #2]<typed text>"
 * Both are reduced to what he typed: attachment-path lines dropped, `[Image #N]` removed,
 * whitespace collapsed. s836 point 2: the path is removed from the ECHO only, and only paths the
 * composer attached, so a typed path stays.
 */
export function stripAttachmentPaths(text: string, attachmentPaths: string[]): string {
  const known = attachmentPaths.map((p) => p.trim()).filter(Boolean);
  if (known.length === 0) return text;
  // B45: longest first, and as whole strings - a path with a space in it is one attachment.
  const byLength = [...new Set(known)].sort((a, b) => b.length - a.length);
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return line;
      let rest = line;
      for (const p of byLength) rest = rest.split(p).join(" ");
      if (rest === line) return line;
      const tokens = rest.trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) return null; // a line of nothing but attachments
      return tokens.join(" ");
    })
    .filter((line): line is string => line !== null)
    .join("\n")
    .trim();
}

export function normalizeUserEchoText(text: string, attachmentPaths: string[] = []): string {
  const known = new Set(attachmentPaths.map((p) => p.trim()).filter(Boolean));
  // T1779: CC wraps a long input in `<pasted_content id="…">…</pasted_content id="…">`. Every
  // CC-side rewrite of the maintainer's words belongs in THIS function, each with a fixture.
  text = stripPastedContentTags(text);
  // B658 (his screenshot 2026-11-26, Claude Code 2.1.332): a multi-line message TYPED into the
  // terminal (no paste markers reach it, `pty::submit_is_typed`) gets each newline as `\` + Enter,
  // and Claude Code keeps the `\` in its record ("words?\\\n\\\nC:\\…png"), so his bubble and its
  // row never matched and both were drawn. A `\` that ends a line is the transport's, not his.
  text = text.replace(/\\(?=\r?\n|$)/g, "");
  // B45: an attached path is removed WHOLE first (a folder has no extension; a path may hold a space).
  for (const p of [...known].sort((a, b) => b.length - a.length)) text = text.split(p).join(" ");
  const isAttachmentLine = (line: string): boolean => {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    return tokens.every((t) => known.has(t) || ATTACHMENT_PATH.test(t));
  };
  return text
    .split(/\r?\n/)
    .filter((line) => !isAttachmentLine(line))
    .join("\n")
    .replace(IMAGE_MARKER, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * s836 point O: append the optimistic bubble for a message just sent, ONCE: the message carries its
 * id from the composer through the queue, so a redelivery finds its bubble and leaves it in place.
 * T1774: the bubble carries the composer's PICTURES too (when CC reads a path as words it writes no
 * image block, and the screenshot vanished).
 */
export function appendLocalUserEcho(
  prev: RenderedMessage[],
  msg: {
    id: string;
    text: string;
    timestamp: number;
    images?: ImageRef[];
    midTurn?: "queued";
    attachmentPaths?: string[];
  },
): RenderedMessage[] {
  if (prev.some((m) => m.id === msg.id)) return prev;
  const images = dedupeImages(msg.images ?? []);
  // A wordless send (a screenshot on its own) gets no empty text bubble above its thumbnail.
  const textBlocks: RenderedBlock[] =
    msg.text || images.length === 0 ? [{ type: "text", text: msg.text }] : [];
  return [
    ...prev,
    {
      id: msg.id,
      role: "user",
      contentBlocks: [
        ...textBlocks,
        ...images.map((img) => ({
          type: "image" as const,
          dataUrl: img.dataUrl,
          path: img.path,
          caption: img.caption,
        })),
      ],
      timestamp: msg.timestamp,
      finalized: true,
      // T1875: sent mid-turn, it waits in Claude Code's queue (the tray), not in the conversation.
      ...(msg.midTurn ? { midTurn: msg.midTurn } : {}),
      ...(msg.attachmentPaths && msg.attachmentPaths.length > 0 ? { attachmentPaths: msg.attachmentPaths } : {}),
    },
  ];
}
