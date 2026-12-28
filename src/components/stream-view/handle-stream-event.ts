// T1825: the stream-json event reducer of a pane, moved out of StreamView.tsx unchanged. The
// `user` record lives in handle-user-event.ts; `system` and `attachment` in handle-system-event.ts.

import { useTabsStore } from "@/stores/tabsStore";
import { titleIsForPane } from "@/lib/ai-title";
import { isKnownStreamEventType, type StreamJsonEvent } from "@/lib/stream-json";
import { auqMenuFromToolUse, auqToolUsePayloadError } from "@/lib/pty-auq";
import { toolUsesOf } from "@/lib/pty-auq/permission-witness";
import { getSessionCwd, noteSessionCwd } from "@/lib/session-cwd";
import { startsTurn, toolFromContent, toolResultFacts } from "@/lib/activity-line";
import { useActivityLineStore } from "@/stores/activityLineStore";
import { MID_TURN_LABEL, parseQueuedMessage, findDuplicateQueuedMessage } from "@/lib/queue-operation";
import {
  dequeueQueued,
  findQueuedBubble,
  insertAbsorbed,
  ledgerDequeue,
  ledgerEnqueue,
  ledgerRemove,
  parseQueueOp,
  releaseQueued,
  releaseQueuedReports,
} from "@/lib/mid-turn-queue";
import { onPopAll } from "./use-stop-draft";
import { useMessageDeliveryStore } from "@/stores/messageDeliveryStore";
import { resultOwedNow } from "@/lib/session-machine";
import { noteSendConfirmed, owedResult, paneTurnState, rearmed, turnEndScreen, turnSignal } from "./pane-machine";
import { noteReply, usePaneSignalStore } from "@/stores/paneSignalStore";
import { cacheTtlFromUsage } from "@/lib/pane-signal";
import { factsFromAssistantRecord, useSessionFactsStore } from "@/stores/sessionFactsStore";
import { turnFooterText, formatStamp, formatTurnDoneTime, ccDoneLine, subTurnEnd } from "@/lib/turn-duration";
import { readScreen } from "@/lib/pty-screen-registry";
import { dropFinishedActivity, forgetFinishedActivity } from "@/lib/pty-activity";
import type { RenderedMessage, RawContentBlock } from "@/lib/claude-session";
import { spinnerPhaseFromEvent } from "@/lib/spinner-phase";
import { noteUnknownBlockKind } from "@/lib/protocol-drift";
import type { StreamEventContext, TokenUsageSummary } from "./event-context";
import { handleUserEvent } from "./handle-user-event";
import { handleAttachmentEvent, handleSystemEvent } from "./handle-system-event";
import { upsertPartialMessage, finalizeAssistantMessage, placeBeforeLaterSends, recordTime } from "@/lib/message-reducers";
import { PRODUCT } from "@/lib/product";
import { claimPeerPartner, findPeerPartner, peerMessageKey } from "@/lib/cross-session-message";
import { LABELS, classifyUserTurn } from "@/lib/user-turn-origin";
import { isTaskNotificationText } from "@/lib/task-notification";
import { WAITING_FOR_BACKGROUND_RE } from "./use-turn-watchdog";
import { isLoginExpiredRecord, loginExpiredText, LOGIN_SUCCESS_RE } from "@/lib/cc-login";
import { apiErrorEndsTurn } from "@/lib/api-error-record";
import { useLoginStore } from "@/stores/loginStore";
import { formatTokensCompact } from "@/lib/statusline-bridge";

type UsageCounts = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
function extractUsage(evt: { usage?: UsageCounts; message?: { usage?: UsageCounts } } | null | undefined): TokenUsageSummary | null {
  const u = evt?.usage ?? evt?.message?.usage;
  if (!u) return null;
  return {
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
  };
}

/** B491: the user-record origins nobody typed that make Claude Code run a turn. */
const OPENS_TURN = new Set<string>(["notification", "peer", "plugin", "auto-continued"]);

/** B319: how long after the `result` the screen is read once more for Claude Code's done line. */
export const CC_DONE_LINE_LATE_MS = 400;

/** B319: the newest system row reading `from` now reads `to` (the footer takes CC's verb late). */
export function replaceLastSystemText(prev: RenderedMessage[], from: string, to: string): RenderedMessage[] {
  for (let i = prev.length - 1; i >= 0; i--) {
    const m = prev[i]!;
    const block = m.role === "system" ? m.contentBlocks[0] : undefined;
    if (!block || block.type !== "system" || block.text !== from) continue;
    const next = prev.slice();
    next[i] = { ...m, contentBlocks: [{ ...block, text: to }, ...m.contentBlocks.slice(1)] };
    return next;
  }
  return prev;
}

/**
 * B585 (7), QA5 C31 (CC 2.1.329): what Claude Code leaves in the conversation where a sub-turn ended
 * with background agents still pending - B491 drew nothing there, and the pane lost both of
 * Claude Code's lines: its own done line when it drew one for that sub-turn (`✻ Worked for 3s · done
 * 11:25`, matched on the sub-turn's span), else its waiting row (`✻ Waiting for 2 background agents
 * to finish`, in the screen's words, or built from the record's count). `drewDone` = the screen had
 * the done line (no late look needed).
 */
export function subTurnEndLine(
  lines: readonly string[] | null,
  spanMs: number | null,
  pending: number,
  now: number,
): { text: string; drewDone: boolean } {
  const done = lines && spanMs !== null ? ccDoneLine(lines, spanMs) : null;
  if (done) {
    const doneAt = formatTurnDoneTime(now);
    const text = turnFooterText({ verb: done.verb, ccMs: spanMs, startedAt: null, now, usageText: "", doneText: doneAt ? ` · done ${doneAt}` : "" });
    return { text: text + done.tail, drewDone: true };
  }
  // B585 review (3): the screen's words only when they name the record's count (an older waiting
  // row higher up, or one about shells, is not this wait)
  const row = lines?.slice().reverse().find((l) => WAITING_FOR_BACKGROUND_RE.test(l));
  const shown = row ? /Waiting for (\d+) background agents?\b/.exec(row) : null;
  const words = shown && Number(shown[1]) === pending ? row!.slice(row!.search(WAITING_FOR_BACKGROUND_RE)).trim() : null;
  return {
    text: `✻ ${words ?? `Waiting for ${pending} background ${pending === 1 ? "agent" : "agents"} to finish`}`,
    drewDone: false,
  };
}

export function handleStreamEvent(ctx: StreamEventContext, evt: StreamJsonEvent): void {
  const { tab, sessionId, setMessages, setSpinnerPhase, setTurnState, setPtyActivity, dispatchAuq, appendSystemMsg, partialBuffer, pendingSkillBodyRef, compactCardIdRef, turnStartedAtRef } = ctx;
  // T1746: every record carries the session's `cwd`, so a clicked file link resolves in the WORKTREE
  // the agent works in (lib/session-cwd.ts).
  noteSessionCwd(tab.tabId, (evt as { cwd?: unknown }).cwd);
  // B88: the prompt cache's TTL, from the cache write this call made (1 h or 5 min).
  if (evt.type === "assistant") {
    const ttl = cacheTtlFromUsage((evt as { message?: { usage?: unknown } }).message?.usage);
    if (ttl !== null) usePaneSignalStore.getState().noteCacheTtl(tab.tabId, ttl);
    // B93: the model and effort the record reports - the Report action's fallback.
    useSessionFactsStore.getState().note(tab.tabId, factsFromAssistantRecord(evt));
    // B102: Claude replied - a wait that follows is new until he looks at this pane.
    noteReply(tab.tabId);
    // B853: a reply record is Claude Code's sign that it has his message (a finalized record
    // returns below before its `assistant` turn signal) - not a late one of the turn before
    noteSendConfirmed(tab.tabId, recordTime((evt as { timestamp?: unknown }).timestamp));
  }

  // DEV-only event log (s382: in production it serialised JSON per token chunk).
  if (import.meta.env.DEV) {
    const loose = evt as { message_id?: string; message?: { id?: string; content?: unknown[] }; event?: { delta?: { type?: string } } };
    console.info("[handleEvent]", {
      type: evt.type,
      msgId: loose.message_id ?? loose.message?.id ?? null,
      contentBlocks: loose.message?.content?.length ?? null,
      eventDeltaType: loose.event?.delta?.type ?? null,
    });
  }

  // T603: the spinner phase, before any early return; only a real signal flips it (null = keep).
  const nextPhase = spinnerPhaseFromEvent(evt);
  if (nextPhase) setSpinnerPhase(nextPhase);

  // Token-level streaming: stream_event z text_delta accumulates w partialBuffer
  if (evt.type === "stream_event" && evt.event.delta?.type === "text_delta" && evt.event.delta.text) {
    const msgId = evt.message_id;
    const acc = (partialBuffer.current.get(msgId) ?? "") + evt.event.delta.text;
    partialBuffer.current.set(msgId, acc);
    setMessages((prev) => upsertPartialMessage(prev, msgId, acc));
    return;
  }

  // Finalized assistant message: replace partial buffer z canonical content
  if (evt.type === "assistant" && evt.message?.id) {
    const msgId = evt.message.id;
    // B517: a request refused because the Claude login ended marks the pane signed out; any other
    // reply means requests go through again.
    if (isLoginExpiredRecord(evt)) useLoginStore.getState().markSignedOut(tab.tabId, loginExpiredText(evt), recordTime((evt as { timestamp?: unknown }).timestamp) ?? Date.now());
    else if (!(evt as { isApiErrorMessage?: unknown }).isApiErrorMessage) useLoginStore.getState().clearSignedOut(tab.tabId);
    partialBuffer.current.delete(msgId);
    // T569: the skill-body capture keys off the Skill tool_use itself (a "Launching skill" result may
    // not arrive): the NEXT user-text event is the SKILL.md body. Other assistant events clear the
    // flag, so a stale pending never swallows a real message.
    const content = Array.isArray(evt.message.content) ? evt.message.content : [];
    const skillUse = content.find(
      (b: RawContentBlock | null) => b?.type === "tool_use" && b?.name === "Skill" && typeof b?.id === "string",
    ) as { id: string } | undefined;
    pendingSkillBodyRef.current = skillUse ? skillUse.id : null;
    // B437: the newest tool row is the pane's activity line (its sidebar row, its dock chip); the
    // store ignores a record that repeats the row it has.
    const toolRow = toolFromContent(content, getSessionCwd(tab.tabId), recordTime((evt as { timestamp?: unknown }).timestamp) ?? Date.now());
    if (toolRow) {
      // B491 review (2): a new tool may say the finished one's sentence again ("Run tests" twice)
      if (useActivityLineStore.getState().byTab[tab.tabId]?.tool?.id !== toolRow.id) setPtyActivity(forgetFinishedActivity);
      useActivityLineStore.getState().setTool(tab.tabId, toolRow);
    }

    // s792: AskUserQuestion from the TRANSCRIPT. MEASURED (CC 2.1.220): the buffer parser declined
    // silently and no answer UI appeared, yet the tool_use carries the whole question:
    //   {"name":"AskUserQuestion","input":{"questions":[{"question":"...","header":"...",
    //     "multiSelect":false,"options":[{"label":"...","description":"..."}]}]}}
    // The JSONL is a data contract, the TUI a rendering. The buffer parser stays FIRST when it works
    // (only it knows the caret row, which the key path needs); this is the fallback.
    const auqUse = content.find(
      (b: RawContentBlock | null) => b?.type === "tool_use" && b?.name === "AskUserQuestion",
    ) as { id?: string; input?: { questions?: unknown[] } } | undefined;
    const fromTranscript = auqUse ? auqMenuFromToolUse(auqUse.input) : null;
    // Console line kept deliberately: this branch is the second attempt at a detector that
    // failed SILENTLY the first time, and a console trace is the cheapest oracle there is.
    console.warn("[auq-probe] assistant finalized", {
      blocks: content.length,
      names: content.map((b: RawContentBlock | null) => b?.name).filter(Boolean),
      auqSeen: !!auqUse,
      built: !!fromTranscript,
    });
    if (auqUse && !fromTranscript) {
      // Logged on purpose (this path exists because a detector failed silently). T1755: an
      // unparseable payload is logged with its block id and a named reason.
      console.warn(
        `[auq-from-transcript] ${auqUse.id ?? "no-id"} NOT convertible (${auqToolUsePayloadError(auqUse.input) ?? "unknown"}): ${JSON.stringify(auqUse.input).slice(0, 300)}`,
      );
    }
    // B571: every tool call it opens - a permission card takes its content from the matching one.
    dispatchAuq({ kind: "assistant", auq: auqUse ?? null, uses: toolUsesOf(content) });

    setMessages((prev) =>
      finalizeAssistantMessage(prev, evt, (kind, raw) =>
        noteUnknownBlockKind(sessionId, "assistant", kind, raw),
      ),
    );
    // B601: Claude Code gave up on the request (its line reads "Resend your message to try again");
    // the turn is over even when no turn_duration record follows.
    if (apiErrorEndsTurn(evt)) {
      turnSignal(tab.tabId, { kind: "transcriptRecord", record: "promptRefused", now: Date.now() });
      setPtyActivity(null); dispatchAuq({ kind: "turn-start" });
      ctx.setStuckTurn(false);
    }
    return;
  }

  // T1748: a message he typed WHILE the agent worked: his bubble, tagged (said vs delivered).
  if ((evt as { type?: string }).type === "queue-operation") {
    // T1875: CC's queue lifecycle moves the tray: enqueue = CC has it (delivery evidence); remove =
    // it went into the running turn; dequeue = it became the next turn.
    const op = parseQueueOp(evt);
    if (op && sessionId) {
      if (op.op === "enqueue") {
        ledgerEnqueue(sessionId, op.text);
        useMessageDeliveryStore.getState().confirm(sessionId, op.text);
        noteSendConfirmed(tab.tabId); // B853: Claude Code has it
      } else if (op.op === "popAll") {
        onPopAll(sessionId, tab.tabId, op.text, setMessages); // B147 / B621: use-stop-draft.ts
        return;
      } else {
        const text = op.op === "remove" ? op.text : ledgerDequeue(sessionId);
        if (op.op === "remove") ledgerRemove(sessionId, op.text);
        if (op.op === "remove" && op.withdrawn) {
          // Claude Code dropped it without sending it: out of the tray, and the words go back into
          // the box, so nothing he wrote is lost.
          setMessages((prev) => {
            const idx = findQueuedBubble(prev, op.text);
            if (idx < 0) return prev;
            // B585 review (2): a dropped subagent report is not his to retype - it stays readable
            if (isTaskNotificationText(op.text)) return releaseQueued(prev, idx, false);
            return prev.filter((_, i) => i !== idx);
          });
          // Only HIS words go back (the launcher noted every send it made); a dropped task
          // notification is not his to retype.
          const flat = (s: string) => s.trim().replace(/\s+/g, " ");
          const sentByLauncher = Object.values(useMessageDeliveryStore.getState().byBubble).some(
            (e) => e.sessionId === sessionId && e.text === flat(op.text),
          );
          if (sentByLauncher) {
            window.dispatchEvent(
              new CustomEvent("lc-insert-prompt", { detail: { name: "queued", content: op.text, tabId: tab.tabId } }),
            );
          }
          return;
        }
        if (text !== null) {
          setMessages((prev) => {
            const idx = findQueuedBubble(prev, text);
            if (idx < 0) return op.op === "remove" ? insertAbsorbed(prev, text, recordTime((evt as { timestamp?: unknown }).timestamp) ?? Date.now()) : prev;
            // B573 (d): a dequeue is placed by its own user row, which Claude Code writes after the
            // finishing turn's last reply.
            return op.op === "remove" ? releaseQueued(prev, idx, true) : dequeueQueued(prev, idx);
          });
        }
        return;
      }
    }
    const queued = parseQueuedMessage(evt);
    if (queued) {
      setMessages((prev) => {
        // T1875: his queued bubble is already in the tray; the enqueue only confirms it.
        if (findQueuedBubble(prev, queued.text) >= 0) return prev;
        // B282 / B118: another agent's message (a cross-session wrapper or a subagent's envelope) -
        // not the maintainer's words, so its row is marked for the card (only marked rows draw one: text he typed
        // stays his). Its `peer` record may have drawn the card first: pair with it, once.
        if (peerMessageKey(queued.text) !== null) {
          const partner = findPeerPartner(prev, queued.text, "enqueue");
          if (partner >= 0) return claimPeerPartner(prev, partner);
          return [
            ...prev,
            {
              id: `peer-${queued.timestamp ?? Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              role: "user",
              contentBlocks: [{ type: "text", text: queued.text }],
              timestamp: queued.timestamp ?? Date.now(),
              finalized: true,
              originLabel: LABELS.peer,
              peerPair: { via: "enqueue", claimed: false },
            },
          ];
        }
        // s836 point 6: ONE element per mid-turn message; the composer's bubble and CC's enqueue are
        // one sentence.
        const recent = prev.slice(-8).flatMap((m, i) =>
          m.role === "user"
            ? m.contentBlocks
                .filter((b): b is { type: "text"; text: string } => b.type === "text")
                .map((b) => ({ text: b.text, timestamp: m.timestamp ?? 0, at: prev.length - 8 + i }))
            : [],
        );
        const dup = findDuplicateQueuedMessage(recent, {
          text: queued.text,
          timestamp: queued.timestamp ?? Date.now(),
        });
        if (dup >= 0) {
          // s837 point 25: the surviving bubble takes the copy's badge (typed mid-turn).
          const at = recent[dup]!.at;
          const existing = prev[at];
          if (!existing || existing.originLabel === MID_TURN_LABEL) return prev;
          const next = [...prev];
          next[at] = { ...existing, originLabel: MID_TURN_LABEL };
          return next;
        }
        // B585 (7), QA5 C31: a subagent's report queued while a turn runs went in where it was
        // ENQUEUED - above the reply that turn was still writing (both reports before the first
        // reply). It waits in Claude Code's queue like the maintainer's words: placed by its dequeue / remove /
        // own row (`lib/mid-turn-queue`), never in the tray.
        const notification = isTaskNotificationText(queued.text);
        return [
        ...prev,
        {
          id: `queued-${queued.timestamp ?? Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: "user",
          contentBlocks: [{ type: "text", text: queued.text }],
          timestamp: queued.timestamp ?? Date.now(),
          finalized: true,
          originLabel: MID_TURN_LABEL,
          ...(notification ? { midTurn: "queued" as const } : {}),
        },
        ];
      });
    }
    return;
  }

  // User echo (tool_result blocks update existing tool_use widgets)
  if (evt.type === "user") {
    // B517: Claude Code answers a /login that worked with "Login successful" (a local command row).
    {
      const raw = JSON.stringify((evt as { message?: { content?: unknown } }).message?.content ?? "");
      if (raw.includes("local-command-stdout") && LOGIN_SUCCESS_RE.test(raw)) useLoginStore.getState().clearSignedOut(tab.tabId);
    }
    // B437 review: a turn begun by any text - his, another agent's, a task notification, a /loop
    // tick - ends the previous turn's tool on the activity line ("thinking…" until this turn's own)
    if (startsTurn((evt as { message?: { content?: unknown } }).message?.content)) {
      const at = recordTime((evt as { timestamp?: unknown }).timestamp) ?? Date.now();
      useActivityLineStore.getState().setTurnStart(tab.tabId, at);
      // B491: a turn he did not send (a monitor event after the done line, f049) is a running turn
      // with its own clock - the header said "your turn · 0s" under Claude Code's spinner.
      // Only origins that run the model: a local command's or an injected record runs no turn.
      if (OPENS_TURN.has(classifyUserTurn(evt).kind)) turnSignal(tab.tabId, { kind: "turnOpened", at, now: Date.now() });
    }
    // B491: a tool whose result landed is no longer what the session is doing (the header named a
    // finished Bash while Claude Code thought).
    const results = toolResultFacts((evt as { message?: { content?: unknown } }).message?.content);
    if (results.length) {
      const newest = useActivityLineStore.getState().byTab[tab.tabId]?.tool;
      if (newest && results.some((r) => r.id === newest.id)) setPtyActivity(dropFinishedActivity);
      useActivityLineStore.getState().setToolDone(tab.tabId, results);
    }
    handleUserEvent(ctx, evt);
    return;
  }

  // T328: system events are internal, not message lines; they only update state.
  if (evt.type === "system") {
    handleSystemEvent(ctx, evt);
    return;
  }

  // s668: rate-limit telemetry (CC 2.1.206), consumed silently (the legacy StreamEvent union predates
  // it; isKnownStreamEventType owns it).
  if ((evt as { type?: string }).type === "rate_limit_event") {
    return;
  }

  // s790: the live permission mode (PaneStatusline listens); nothing to draw.
  if ((evt as { type?: string }).type === "permission-mode") {
    return;
  }

  // s825 N5-a: CC's session title renames the pane, unless the operator renamed it. B346: the
  // event carries a /rename too (forwarded in this shape, and a rename outranks later generated titles).
  if ((evt as { type?: string }).type === "ai-title") {
    const t = (evt as unknown as { aiTitle?: unknown }).aiTitle;
    // B708: another session's title (a background session's transcript in the same folder) is not this pane's
    if (!titleIsForPane((evt as unknown as { sessionId?: unknown }).sessionId, tab.session?.session_id)) return;
    if (typeof t === "string") useTabsStore.getState().applyAiTitle(tab.tabId, t);
    return;
  }

  // s790: the attachment types the Rust filter forwards; the rest of that channel never arrives.
  if ((evt as { type?: string }).type === "attachment") {
    handleAttachmentEvent(ctx, evt);
    return;
  }

  if (evt.type === "result") {
    // Turn finished: clear inProgress + the "Baked for Xm Xs" footer (startedAt from a REF, T328).
    // T1746: a turn whose start is unknown (a resume, a turn begun before mount) reports no
    // duration (`elapsedFmt` null), never "for 0s".
    // B317 review M1: the result of a turn Claude Code's screen already ended. The next turn may
    // be running (a tray drain): this writes the finished turn's done line and nothing else - not
    // the running turn's state, spinner, start or end.
    const usage = extractUsage(evt);
    // B491 (frame run of 2.1.319): a sub-turn ended while Claude Code still waits for background
    // agents (its screen: `✻ Waiting for 2 background agents to finish`, the spinner running). The
    // turn goes on: no done line (each sub-turn drew its own "Forged for 41s · done"), no turn end
    // (the header read "subagent 0:00 · you can write"). The last sub-turn's record carries none
    // pending and the whole turn's duration: that one writes the one done line.
    // Review: its own pane state, "waiting for N subagents" (the turn owner's waitingAgents signal:
    // activity after the last end, no turn end - a sub-turn's end is not the turn's end).
    const pending = subTurnEnd(evt);
    if (pending > 0 && !resultOwedNow(paneTurnState(tab.tabId), Date.now())) {
      partialBuffer.current.clear();
      if (usage) setTurnState((p) => ({ ...p, lastUsage: usage }));
      turnSignal(tab.tabId, { kind: "waitingAgents", n: pending, now: Date.now() });
      dispatchAuq({ kind: "turn-result" });
      // B585 (7): the line Claude Code leaves there (its done line, else its waiting row), once per
      // stretch of the conversation; a done line drawn just after the record replaces the waiting row.
      const rawSubMs = (evt as { duration_ms?: unknown }).duration_ms;
      const subMs = typeof rawSubMs === "number" ? rawSubMs : null;
      const subScreen = sessionId ? readScreen(sessionId) : null;
      const sub = subTurnEndLine(subScreen?.lines ?? null, subMs, pending, Date.now());
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        const lastBlock = last?.role === "system" ? last.contentBlocks[0] : undefined;
        if (lastBlock?.type === "system" && lastBlock.text === sub.text) return prev;
        return [...prev, { id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, role: "system", contentBlocks: [{ type: "system", text: sub.text }], timestamp: Date.now(), finalized: true }];
      });
      if (!sub.drewDone && subScreen && sessionId && subMs !== null && subMs >= 1000) {
        setTimeout(() => {
          const late = readScreen(sessionId);
          const lateLine = late ? subTurnEndLine(late.lines, subMs, pending, Date.now()) : null;
          if (lateLine?.drewDone) setMessages((prev) => replaceLastSystemText(prev, sub.text, lateLine.text));
        }, CC_DONE_LINE_LATE_MS);
      }
      return;
    }
    // the turn owner ends the turn, or (B317 M1) takes down the result a screen-ended turn owed
    const turnStart = turnStartedAtRef.current;
    const screen = sessionId ? readScreen(sessionId) : null;
    const resultStep = turnSignal(tab.tabId, { kind: "transcriptRecord", record: "result", now: Date.now(), screen: turnEndScreen(screen?.lines) });
    const owed = owedResult(resultStep);
    const startedAt = owed ? null : turnStart;
    const usageText = usage && (usage.inputTokens || usage.outputTokens)
      ? ` · ↑${formatTokensCompact(usage.inputTokens)} ↓${formatTokensCompact(usage.outputTokens)}`
      : "";
    // s839: CC's footer is `✻ Brewed for 24s · done 5:46 PM`; the done time is kept.
    const now = Date.now();
    // B927: the record's own time, so a record read late never claims the turn ended just now
    const doneTs = recordTime((evt as { timestamp?: unknown }).timestamp);
    const doneAt = formatStamp(doneTs ?? now, now);
    const doneText = doneAt ? ` · done ${doneAt}` : "";
    // B250 A15 / B17: Claude Code's own duration when the record carries it (the wall clock also
    // counted a permission card's wait); no verb without a duration, no "for 0s".
    const rawCcMs = (evt as { duration_ms?: unknown }).duration_ms;
    const ccMs = typeof rawCcMs === "number" ? rawCcMs : null;
    const footerBase = (verb: string) => turnFooterText({ verb, ccMs, startedAt, now, usageText, doneText });
    // B319: the verb Claude Code drew on its own done line (the duration's record carries none);
    // our own past-tense pick only when no pane holds the session's screen or the line is not there.
    const spanMs = ccMs ?? (typeof startedAt === "number" ? now - startedAt : null);
    const ccLine = screen && spanMs !== null ? ccDoneLine(screen.lines, spanMs) : null;
    const ccVerb = ccLine?.verb ?? null;
    const verbs = ["Baked", "Brewed", "Cooked", "Crafted", "Forged", "Stewed", "Whisked", "Zested"];
    const ownVerb = verbs[Math.floor(Math.random() * verbs.length)]!;
    // B491 (finding 6): CC's tail (`· 1 shell, 1 monitor still running`) stays on the line.
    const footer = (verb: string, tail = ccLine?.tail ?? "") => footerBase(verb) + tail;
    const text = footer(ccVerb ?? ownVerb);
    // B526: the hooks that ran at the turn's end ride on its done line ("· 2 hooks", folded).
    const turnHooks = ctx.turnHooksRef?.current.hooks ?? null;
    if (ctx.turnHooksRef) ctx.turnHooksRef.current = { outputs: [], hooks: null };
    const doneBlock = turnHooks && turnHooks.hooks.length > 0
      ? { type: "system" as const, text, hooks: turnHooks }
      : { type: "system" as const, text };
    // B352: the done line of a turn that ended before his next send goes above that send's bubble.
    const doneMsg = {
      id: `sys-${now}-${Math.random().toString(36).slice(2, 6)}`,
      role: "system" as const,
      contentBlocks: [doneBlock],
      timestamp: doneTs ?? now,
      finalized: true,
    };
    if (doneTs !== null) {
      setMessages((prev) => placeBeforeLaterSends(prev, doneMsg, doneTs));
    } else if (doneBlock.hooks) {
      setMessages((prev) => [...prev, doneMsg]);
    } else {
      appendSystemMsg(text);
    }
    // B319: the done line can be drawn just after the record lands: one late look, and the footer
    // takes CC's verb in place. A pane closed meanwhile has unregistered its reader, so the late
    // look finds no screen and changes nothing (no timer handle to clear).
    if (!ccVerb && screen && sessionId && spanMs !== null && spanMs >= 1000) {
      setTimeout(() => {
        const lateScreen = readScreen(sessionId);
        const late = lateScreen ? ccDoneLine(lateScreen.lines, spanMs) : null;
        if (!late || (late.verb === ownVerb && !late.tail)) return;
        const lateText = footer(late.verb, late.tail);
        setMessages((prev) => replaceLastSystemText(prev, text, lateText));
      }, CC_DONE_LINE_LATE_MS);
    }
    // B585 review (2): the real turn end - a report still queued goes in after the done line
    setMessages(releaseQueuedReports);
    // the footer's tokens stay current
    setTurnState((p) => ({ ...p, lastUsage: usage }));
    if (owed) return; // nothing else of the running turn moves
    // Sweep this turn's partial-delta accumulators: an interrupted message would leak its text in
    // the ref for good. `result` is terminal for the turn.
    partialBuffer.current.clear();
    // B854: a turn Claude Code took from its own queue runs under its spinner row: the row stays
    if (!rearmed(resultStep)) setPtyActivity(null);
    // s792: do NOT clear a PENDING question here. On PTY the `result` is synthesised from CC's
    // `turn_duration`, which CC emits when the turn PAUSES on an AskUserQuestion. A question clears
    // when ANSWERED (its tool_result) or a new turn starts.
    dispatchAuq({ kind: "turn-result" });
    return;
  }
  if (evt.type === "stream_event" || evt.type === "assistant") {
    // s839: a new turn closes the post-compact card.
    compactCardIdRef.current = null;
    // B526: the end hooks come after the turn's last assistant record; any still waiting belong to
    // a turn whose done line never came (a pause on a question), not to this one.
    if (ctx.turnHooksRef && (ctx.turnHooksRef.current.hooks || ctx.turnHooksRef.current.outputs.length)) {
      ctx.turnHooksRef.current = { outputs: [], hooks: null };
    }
    // T302b session 123: activity for busy/ready/idle; the first sign of it opens the turn - B317:
    // not a record Claude Code writes after its screen ended the turn (its closing reply lands
    // seconds after the done line). The turn owner decides both.
    turnSignal(tab.tabId, { kind: "transcriptRecord", record: "assistant", now: Date.now() });
    // continue z normal handling — fall through (no return)
  }

  // T607: valid JSON with a top-level `type` no branch handles = protocol drift: surfaced loudly and
  // logged raw, never dropped silently.
  if (!isKnownStreamEventType(evt.type)) {
    const unknownType = (evt as { type?: string }).type ?? "(none)";
    console.warn("[handleEvent] unknown stream event type — protocol drift?", unknownType, evt);
    appendSystemMsg(
      `⚠ Unknown event type: "${unknownType}" — ${PRODUCT} doesn't handle it (possible Claude Code protocol change). Content skipped; report this if it keeps happening.`,
    );
    // T607: marked as a protocol anomaly in the raw inspector.
    return;
  }
}
