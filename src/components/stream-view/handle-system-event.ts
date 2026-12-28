// T1825: the `system` and `attachment` records of the stream-json reducer, moved out of
// StreamView.tsx unchanged. See handle-stream-event.ts for the dispatch.

import { noteConversationFollowed } from "@/lib/ai-title";
import { remoteControlLink, useRemoteControlStore } from "@/lib/remote-control";
import { RECAP_TITLE } from "@/lib/recap";
import { parseLocalCommandName, parseLocalCommandStdout } from "@/lib/slash-token";
import { isSilentSystemSubtype, type StreamJsonEvent } from "@/lib/stream-json";
import { hookSummary } from "@/lib/tool-result-extras";
import { stopHookOutput, turnHooksFromSummary } from "@/lib/turn-hooks";
import { compactCardFromBoundary, compactFileRow, isCompactedStdout } from "@/lib/compact-card";
import { openCompactCard, updateCompactCard, type StreamEventContext } from "./event-context";
import { useMessageDeliveryStore } from "@/stores/messageDeliveryStore";
import { ptyClearInputLine } from "@/lib/pty-auto-write";
import { NOT_READY_NOTICE } from "@/lib/startup-notice";
import { conversationClearedNotice, takeLocalClear, conversationBranchedNotice } from "@/lib/conversation-cleared";
import { appendPluginNotice, parsePluginNotice } from "@/lib/plugin-notice";
import { appendSlowHook, appendStartHook, hookName } from "@/lib/start-hooks";
import { rearmed, turnEndScreen, turnSignal } from "./pane-machine";
import { readScreen } from "@/lib/pty-screen-registry";

/** B305 (owner report 2026-10-16 18:19, "what is this?"): Claude Code's informational notices
 * (e.g. "This computer was enrolled as a trusted device") read as the launcher's own words, so
 * each one names where it comes from. */
export const CC_NOTICE_PREFIX = "ℹ Claude Code: ";

/** B24: Claude Code's record of a prompt a UserPromptSubmit hook refused. Both markers must agree. */
export function isPromptBlockedByHook(evt: { preventContinuation?: unknown; content?: unknown }): boolean {
  return (
    evt.preventContinuation === true &&
    typeof evt.content === "string" &&
    evt.content.startsWith("UserPromptSubmit operation blocked by hook")
  );
}

/** B48: the command word of Claude Code's `Unknown command: /<word>` record (measured on 2.1.287:
 *  system/informational, level warning), or null for any other content. */
export function parseUnknownCommand(content: unknown): string | null {
  if (typeof content !== "string") return null;
  const m = /^Unknown command: \/(\S+)$/.exec(content.trim());
  return m ? m[1] : null;
}

/** A message Claude Code did nothing with goes back to the pane's box, and its own input line, where it
 *  may have put the text too, is emptied: left there it holds the next message back. */
function giveWordsBack(tabId: string, sessionId: string, texts: string[], why: "hook-blocked" | "unknown-command"): void {
  void ptyClearInputLine(sessionId, `${why}-to-input`, texts.join("\n\n")).catch((err) =>
    console.warn(`[${why}] clearing Claude Code's input line failed`, err),
  );
  window.dispatchEvent(new CustomEvent("lc-insert-prompt", { detail: { name: why, content: texts[0], tabId } }));
}

/** B49: what the pane says when Claude Code continues the conversation under a new session id. */
export function sessionContinuedNotice(newId: string): string {
  return (
    `↪ Claude Code moved this conversation to its background as session ${newId.slice(0, 8)} ` +
    "(← on an empty prompt does that). The pane follows it. If Raw terminal shows Claude Code's list of " +
    "agents, press Esc there to return to the conversation before you write here - a message typed into " +
    "that list starts a new background session."
  );
}

type SystemStreamEvent = Extract<StreamJsonEvent, { type: "system" }>;

/** The fields the system records' subtypes carry, read loosely (Claude Code adds subtypes and fields). */
interface LooseSystemEvent {
  subtype?: string;
  model?: string;
  version?: unknown;
  cwd?: string;
  tools?: unknown[];
  mcp_servers?: unknown[];
  plugins?: unknown[];
  description?: string;
  task_type?: string;
  status?: unknown;
  summary?: string;
  outcome?: string;
  exit_code?: unknown;
  hook_name?: string;
  hook_event?: string;
  stderr?: unknown;
  content?: unknown;
  originalModel?: string;
  fallbackModel?: string;
  persistedAsDefault?: boolean;
  error?: { message?: unknown };
  message?: unknown;
  retryAttempt?: unknown;
  maxRetries?: unknown;
  continued_in?: unknown;
  was?: unknown;
  now?: unknown;
  name?: string;
}

export function handleSystemEvent(ctx: StreamEventContext, evt: SystemStreamEvent): void {
  const { tab, sessionId, setInitInfo, setPtyActivity, setStuckTurn, dispatchAuq, appendSystemMsg } = ctx;
  const anyEvt = evt as LooseSystemEvent;
  const subtype = anyEvt.subtype ?? "unknown";
  if (subtype === "init") {
    setInitInfo({
      model: anyEvt.model ?? "?",
      version: typeof anyEvt.version === "string" ? anyEvt.version : undefined,
      cwd: anyEvt.cwd ?? tab.session?.working_dir ?? "?",
      toolsCount: (anyEvt.tools ?? []).length,
      mcpServersCount: (anyEvt.mcp_servers ?? []).length,
      pluginsCount: (anyEvt.plugins ?? []).length,
      ready: true,
    });
  }
  // s668 (T483 gate resolved empirically — envelope captured on a live 2.1.206 run):
  // hook lifecycle = system/hook_started + system/hook_response {hook_event, hook_name,
  // output, exit_code, outcome}; background tasks = system/task_started {description} +
  // system/task_notification {status, summary}. STREAM-ONLY — these never reach the
  // transcript JSONL, so the PTY (tail) transport cannot see them; this rendering serves
  // the -p transport. Successful hooks stay silent (noise); failures surface loudly.
  if (subtype === "task_started") {
    appendSystemMsg(`⏳ Background task started: ${anyEvt.description ?? anyEvt.task_type ?? "task"}`);
    return;
  }
  if (subtype === "task_notification") {
    appendSystemMsg(`⏱ Background task ${anyEvt.status ?? "update"}: ${anyEvt.summary ?? ""}`);
    return;
  }
  if (subtype === "hook_response") {
    const failed = anyEvt.outcome !== "success" || (typeof anyEvt.exit_code === "number" && anyEvt.exit_code !== 0);
    if (failed) {
      appendSystemMsg(
        `⚠ Hook ${anyEvt.hook_name ?? anyEvt.hook_event ?? ""} failed (exit ${anyEvt.exit_code ?? "?"})` +
          (anyEvt.stderr ? `: ${String(anyEvt.stderr).slice(0, 200)}` : ""),
      );
    }
    return;
  }
  // s698 #16 (user-caught, real repro): a LOCAL slash command (/context, /cost, …) runs
  // inside the TUI — no API turn, no `result` event — so the optimistic spinner span
  // NEVER ended and every next message got queued behind a turn that did not exist
  // ("Shenaniganing… 1m15s" + queue(1)). The transcript records it as
  // system/local_command; that entry IS the turn-release signal. Output stays TUI-only,
  // so the rich view renders an honest pointer to the terminal preview.
  if (subtype === "local_command") {
    const content = String(anyEvt.content ?? "");
    // B250 B14 (QA run C39): Claude Code's record of a local command is the delivery evidence of the
    // `/context` bubble, which otherwise read "unknown - written, not confirmed" next to its output.
    if (sessionId) useMessageDeliveryStore.getState().confirm(sessionId, content);
    // s698 #16b: CC writes TWO local_command entries — the invocation (<command-name>) and
    // its OUTPUT (<local-command-stdout>, ANSI-coded). Render the real output in the rich
    // view; the invocation entry renders a compact header line. Both release the turn.
    const stdout = parseLocalCommandStdout(content);
    // B250 B13: the terminal's `Compacted (ctrl+o to see full summary)` folds into the open compact
    // card (it says the same and shows the summary; ctrl+o does nothing here).
    if (stdout && isCompactedStdout(stdout) && ctx.compactCardIdRef.current) {
      // nothing to draw; the teardown below still runs
    } else if (stdout) {
      appendSystemMsg(stdout);
    } else {
      const name = parseLocalCommandName(content);
      // B250 B15: the block is titled by its command, without the jargon ("local TUI command").
      if (name) appendSystemMsg(`▸ ${name.startsWith("/") ? name : `/${name}`}`);
      // Neither name nor stdout (empty output) → silent; the teardown below still runs.
    }
    const step = turnSignal(tab.tabId, { kind: "transcriptRecord", record: "localCommand", now: Date.now(), screen: turnEndScreen(sessionId ? readScreen(sessionId)?.lines : null) });
    // B854: a turn still running on screen keeps its spinner row
    if (!rearmed(step)) setPtyActivity(null);
    dispatchAuq({ kind: "turn-start" });
    setStuckTurn(false);
    return;
  }
  // s827 (measured live on CC 2.1.263): `/compact` writes NO `local_command` record — its only
  // transcript trace is `system/compact_boundary`. Without this arm the pane kept spinning
  // ("Compacting conversation… 2m 15s") long after CC had printed "Compacted", and every next
  // message queued behind a turn that had already ended — the same defect s698 #16 fixed for
  // `/context`, recurring for the one command that has its own event.
  if (subtype === "compact_boundary") {
    // s839 obs 15b: the terminal prints a BLOCK here — the Compacted line, the files CC re-read
    // to rebuild context, and a pointer to the summary. The card opens now and the records that
    // follow (the summary, the re-read files) fill it in.
    const card = compactCardFromBoundary(evt);
    openCompactCard(ctx, card);
    // B181: only a compaction he asked for (`/compact`, or a trigger CC did not name) is his turn
    // ending. An idle one (2.1.299: a 200K+ conversation left ~54 min) happened while he was away,
    // and an automatic one sits inside a turn whose own end follows; announcing either rang the
    // finished sound and lit "needs you" for nothing (the turn owner ends those quietly).
    turnSignal(tab.tabId, { kind: "transcriptRecord", record: "compactBoundary", trigger: card.trigger, now: Date.now() });
    setPtyActivity(null); dispatchAuq({ kind: "turn-start" });
    setStuckTurn(false);
    return;
  }
  // ── s790: the drop-arm, inverted ────────────────────────────────────────────────────
  // What was here: a `return` with a comment naming api_retry / hook_started /
  // thinking_tokens / plugin_install as "internal-only". Measured over 531 transcripts and
  // 569 697 lines: NONE of those four occurs even once. The list was written against
  // subtypes that do not exist, and the arm silently swallowed the ones that do — including
  // both events that report the model being swapped mid-session, and every level:"error"
  // API failure.

  // The model changed under the session. Sample from the corpus: "Switched to Opus 4.8
  // (1M context) for this session · Fable 5 requires usage credits". Without this the
  // statusline keeps reporting the model the user PICKED while the session runs another —
  // the same "screen disagrees with the terminal" class fixed elsewhere in s790.
  // (PaneStatusline listens to the same stream and updates the chip itself.)
  if (subtype === "model_consent_fallback" || subtype === "model_refusal_fallback") {
    const from = anyEvt.originalModel ?? "?";
    const to = anyEvt.fallbackModel ?? "?";
    const why = anyEvt.content ? ` — ${String(anyEvt.content).slice(0, 200)}` : "";
    const sticky = anyEvt.persistedAsDefault ? " (kept as the default)" : "";
    appendSystemMsg(`⚠ Model switched: ${from} → ${to}${sticky}${why}`);
    return;
  }

  // level:"error" — 23 in the corpus, rendered as nothing until now.
  if (subtype === "api_error") {
    const status = anyEvt.status ?? "?";
    const msg = anyEvt.error?.message ?? anyEvt.message ?? "";
    const attempt =
      typeof anyEvt.retryAttempt === "number"
        ? ` (retry ${anyEvt.retryAttempt}/${anyEvt.maxRetries ?? "?"})`
        : "";
    appendSystemMsg(`✗ API error ${status}${attempt}${msg ? `: ${String(msg).slice(0, 300)}` : ""}`);
    return;
  }

  // B24 (owner report 2026-09-29): a UserPromptSubmit hook refused the prompt. Claude Code writes
  // ONE record (measured on 2.1.284: system/informational, level "warning", preventContinuation
  // true, content "UserPromptSubmit operation blocked by hook: <hook> ... Original prompt: ...")
  // and returns to its prompt; the message never enters the transcript. The pane had kept spinning
  // with the bubble "unknown", and the hook's reason was cut at 300 characters. Now: the turn ends
  // here, the bubble says it was blocked, and the reason is shown whole.
  if (subtype === "informational" && isPromptBlockedByHook(anyEvt)) {
    appendSystemMsg(`⛔ Not sent - a hook blocked this message:
${String(anyEvt.content)}`);
    const refused = sessionId ? useMessageDeliveryStore.getState().markBlocked(sessionId) : [];
    turnSignal(tab.tabId, { kind: "transcriptRecord", record: "promptRefused", now: Date.now() });
    setPtyActivity(null); dispatchAuq({ kind: "turn-start" });
    setStuckTurn(false);
    // 2.1.358 puts the refused text back in its own input line, and the next message waited behind it.
    if (sessionId && refused.length) giveWordsBack(tab.tabId, sessionId, refused, "hook-blocked");
    return;
  }

  // B48 (owner report 2026-10-02 14:18): a message that began with `/` by accident. Claude Code read
  // the first word as a command it does not have, wrote `Unknown command: /<word>` (+ "Args from
  // unknown skill: ..."), put the text back in ITS input line and did nothing else. The pane kept
  // a spinner and the long-turn warning. Owner: behave as Claude Code does - the rows stay, no turn
  // runs, the text goes back to the input box (the launcher's, so Claude Code's line is cleared).
  const unknownCommand = subtype === "informational" ? parseUnknownCommand(anyEvt.content) : null;
  if (unknownCommand && sessionId) {
    appendSystemMsg(`${CC_NOTICE_PREFIX}${String(anyEvt.content)}`);
    const texts = useMessageDeliveryStore.getState().markUnknownCommand(sessionId, unknownCommand);
    if (texts.length) {
      turnSignal(tab.tabId, { kind: "transcriptRecord", record: "promptRefused", now: Date.now() });
      setPtyActivity(null);
      setStuckTurn(false);
      giveWordsBack(tab.tabId, sessionId, texts, "unknown-command");
    }
    return;
  }

  // B486 (owner 2026-11-08; the maintainer's pick: as recommended): a PLUGIN's notice ("<name>: last end ...",
  // the open list, "or tell me what you want") read as Claude Code's own under the "ℹ Claude Code:"
  // sign. Consecutive notices of one plugin are one card signed by it, each line kept whole.
  const pluginNotice = subtype === "informational" ? parsePluginNotice(anyEvt) : null;
  if (pluginNotice) {
    ctx.setMessages((prev) => appendPluginNotice(prev, pluginNotice.name, pluginNotice.line));
    return;
  }

  // level:"warning" — e.g. "Backgrounding after the current tool finishes…"
  if (subtype === "informational") {
    const full = String(anyEvt.content ?? anyEvt.message ?? "");
    // B364: a long notice was cut mid-sentence with nothing to say so ("... in the"); the cut falls
    // between words and is marked.
    const text = full.length > 300 ? `${full.slice(0, 299).replace(/\s+\S*$/, "")}…` : full;
    if (text) appendSystemMsg(`${CC_NOTICE_PREFIX}${text}`);
    return;
  }

  // T1748 (s832): a turn's hook outcomes. CC writes one summary per turn (50 in the s832
  // session) and 50 of them said "1 hook, 47 ms, no errors" — so a row per turn would be 50
  // lines of "nothing happened". A summary is drawn only when it HAS something to say: a hook
  // error, a prevented continuation, or hook output. That is the deviation from the card's
  // "per-turn row", and its reason.
  if (subtype === "stop_hook_summary") {
    // B526 (owner 2026-11-18, the maintainer's pick H2): the turn's hooks go onto its done line ("· 2 hooks",
    // folded, each hook with its answer); only an error or a stopped turn keeps a row of its own.
    const pending = ctx.turnHooksRef;
    if (pending) {
      pending.current = { outputs: [], hooks: turnHooksFromSummary(anyEvt, pending.current.outputs) };
    }
    const summary = hookSummary(anyEvt);
    if (summary && (!pending || summary.errors.length > 0 || summary.preventedContinuation)) {
      const parts: string[] = [];
      if (summary.errors.length) {
        parts.push(
          `${summary.errors.length} hook ${summary.errors.length === 1 ? "error" : "errors"}: ` +
            summary.errors.join(" · ").slice(0, 300),
        );
      }
      if (summary.preventedContinuation) parts.push("a hook stopped the turn");
      if (summary.hasOutput && !summary.errors.length && !pending) parts.push("a hook produced output");
      appendSystemMsg(`${summary.errors.length ? "✗" : "⎯"} Hooks (${summary.hookCount}): ${parts.join(" — ")}`);
    }
    return;
  }

  // T1748 (s832): CC's own recap of what happened while the operator was away, and the row
  // that says his agents were killed. Both were silently dropped; both are things he asked
  // about by name.
  if (subtype === "away_summary") {
    const text = String(anyEvt.content ?? "").slice(0, 600);
    // B493 (19): one recap row, labelled, on this path and in a replayed history.
    if (text) appendSystemMsg(text, RECAP_TITLE);
    return;
  }
  // B529 (a): Claude Code's Remote Control line ("/remote-control is active · Continue here, on your
  // phone, or at <url>"; 134 in two weeks of his transcripts) was dropped as protocol drift. Drawn as
  // Claude Code's own notice; the same line again (a re-attach) is not repeated.
  if (subtype === "bridge_status") {
    const text = String(anyEvt.content ?? "").trim().slice(0, 300);
    if (!text) return;
    // B545 (the maintainer's pick C, 2026-11-19): "Remote Control is on" is the session's state, not an event:
    // its link goes to the header's "remote" mark (a click shows it, Open / Copy) and the
    // conversation draws nothing. Any other Remote Control line (a disconnect) still draws, and a
    // disconnect drops the link.
    const link = remoteControlLink(text);
    if (sessionId) useRemoteControlStore.getState().setLink(sessionId, link);
    if (link) return;
    ctx.setMessages((prev) => {
      const row = `${CC_NOTICE_PREFIX}${text}`;
      const last = [...prev].reverse().find((m) => m.role === "system" && m.contentBlocks[0]?.type === "system");
      const b = last?.contentBlocks[0];
      if (b && b.type === "system" && b.text === row) return prev;
      return [
        ...prev,
        { id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, role: "system", contentBlocks: [{ type: "system", text: row }], timestamp: Date.now(), finalized: true },
      ];
    });
    return;
  }
  if (subtype === "agents_killed") {
    appendSystemMsg("⎯ Subagents stopped");
    return;
  }

  // R04 (pre-release review 2026-09-29): the launcher's own warning (sessions.rs) that no transcript
  // exists 30 s after spawn. On a fresh install that means Claude Code is parked on a first-run
  // screen - sign-in, theme, folder trust - which the pane does not draw, so the session looked
  // healthy and ignored everything typed. It is said now, with the way to answer it.
  // B250 M1: the text names the new-MCP-server screen and points at a start-up card first; the pane
  // leaves the row out while such a card is on screen (`withoutNotReadyNotice`).
  if (subtype === "not_ready_warning") {
    appendSystemMsg(NOT_READY_NOTICE);
    return;
  }

  // B49: the launcher's own notice (sessions.rs) that Claude Code continued this conversation under a
  // new session id - on 2.1.287 `←` on an empty prompt moves it to Claude Code's background. The
  // tail already follows the new transcript; the operator has to know why the screen changed.
  if (subtype === "session_continued") {
    if (sessionId) noteConversationFollowed(sessionId, String(anyEvt.continued_in ?? "")); // B755
    appendSystemMsg(sessionContinuedNotice(String(anyEvt.continued_in ?? "")));
    return;
  }

  // B483: `/clear` (a plugin's, or one typed in Raw terminal) started a new conversation; the tail
  // follows it. The pane clears as Claude Code's screen does - unless the composer's own `/clear`
  // just did that and said so.
  // B736: `/branch` - the tail continues in the branch (the copied history skipped); nothing is cleared.
  if (subtype === "session_branched") {
    if (sessionId) noteConversationFollowed(sessionId, String(anyEvt.now ?? "")); // B755
    appendSystemMsg(conversationBranchedNotice(String(anyEvt.was ?? ""), String(anyEvt.now ?? "")));
    return;
  }
  if (subtype === "session_cleared") {
    if (sessionId) noteConversationFollowed(sessionId, String(anyEvt.now ?? "")); // B755
    if (sessionId && takeLocalClear(sessionId)) return;
    window.dispatchEvent(new CustomEvent("lc-clear-view", { detail: { sessionId } }));
    appendSystemMsg(conversationClearedNotice(String(anyEvt.was ?? ""), String(anyEvt.now ?? "")));
    return;
  }

  // a cron / /loop wakeup fired — the operator should see why a session woke up.
  if (subtype === "scheduled_task_fire") {
    appendSystemMsg(`⏰ Scheduled task fired${anyEvt.name ? `: ${anyEvt.name}` : ""}`);
    return;
  }

  // Deliberately NOT rendered, each for a stated reason (the list + its reasons live in
  // stream-json.ts since s825 F4). Being on it is a decision; being absent from it is an alarm.
  if (!isSilentSystemSubtype(subtype)) {
    console.warn("[handleEvent] unhandled system subtype — protocol drift?", subtype, evt);
  }
}

/** B376: a hook's reason. A Stop block nests it one level down ({blockingError: {blockingError: "<text>",
 *  command}}, measured 2026-10-23), so String() of the field drew "[object Object]". */
export function hookReason(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const k of ["blockingError", "reason", "error", "message"]) if (typeof o[k] === "string") return o[k] as string;
  }
  return "";
}

export function handleAttachmentEvent(ctx: StreamEventContext, evt: StreamJsonEvent): void {
  const { appendSystemMsg } = ctx;
  const att = (evt as unknown as { attachment?: Record<string, unknown> }).attachment ?? {};
  const kind = String(att.type ?? "");
  if (kind === "hook_blocking_error" || kind === "hook_non_blocking_error") {
    // A tool call a hook REFUSED. The terminal shows this; the launcher showed nothing.
    // 2 198 + 216 occurrences in the corpus.
    const blocking = kind === "hook_blocking_error";
    const hook = String(att.hookName ?? att.hookEvent ?? "hook");
    const why = hookReason(att.blockingError ?? att.error).slice(0, 300);
    // B376: a Stop hook's block keeps the turn going; there is no tool call it refused.
    const stops = /^(Subagent)?Stop$/.test(String(att.hookEvent ?? att.hookName ?? ""));
    const verb = !blocking ? "reported an error" : stops ? "hook kept the turn going" : "blocked this tool call";
    appendSystemMsg(`${blocking ? "⛔" : "⚠"} ${hook} ${verb}${why ? `: ${why}` : ""}`);
    return;
  }
  // B529 (b): a hook that did not finish (Claude Code stopped it at its timeout, or it was cancelled),
  // and a hook that DENIED a permission request. Both were dropped; the first can leave a prompt
  // without what the hook should have added, the second explains a tool call that never ran.
  if (kind === "hook_cancelled") {
    const hook = String(att.hookName ?? att.hookEvent ?? "hook");
    // B929: a start runs many hooks at once, and a busy machine stops several: one row for them all
    if (att.timedOut === true && att.hookEvent === "SessionStart") {
      const command = String(att.command ?? "");
      const limitMs = typeof att.timeoutMs === "number" ? att.timeoutMs : null;
      ctx.setMessages((prev) => appendSlowHook(prev, { name: hookName(command, hook), command, limitMs }));
      return;
    }
    const ms = typeof att.durationMs === "number" ? att.durationMs : null;
    const secs = ms !== null ? ` after ${(ms / 1000).toFixed(1)} s` : "";
    appendSystemMsg(att.timedOut === true ? `⚠ ${hook} hook timed out${secs} and was stopped` : `⚠ ${hook} hook was cancelled${secs}`);
    return;
  }
  if (kind === "hook_permission_decision") {
    if (att.decision === "deny") appendSystemMsg(`⛔ A ${String(att.hookEvent ?? "permission")} hook denied this tool call`);
    return;
  }
  if (kind === "hook_system_message") {
    // s829 — a message a HOOK wrote FOR THE OPERATOR (measured shape: {content, hookName,
    // hookEvent, toolUseID}). CC's terminal prints it; the launcher dropped the whole subtype.
    const text = String(att.content ?? "").slice(0, 300);
    const hook = String(att.hookName ?? "hook");
    if (text) appendSystemMsg(`🪝 ${hook}: ${text}`);
    return;
  }
  // B487 (owner 2026-11-08; the maintainer's pick: as recommended): the text a SessionStart hook added to the
  // model's context (Rust forwards only these, slim). One quiet folded row per start says so.
  // B526: an end-of-turn hook's answer waits for the turn's hook summary and done line.
  const stopOut = stopHookOutput(att);
  if (stopOut) {
    if (ctx.turnHooksRef) ctx.turnHooksRef.current.outputs.push(stopOut);
    return;
  }
  if (kind === "hook_success" && att.hookEvent === "SessionStart") {
    const content = String(att.content ?? "");
    if (!content.trim()) return;
    const chars = typeof att.chars === "number" ? att.chars : content.length;
    ctx.setMessages((prev) => appendStartHook(prev, { name: String(att.hookName ?? "SessionStart"), content, chars }));
    return;
  }
  if (kind === "read_truncation_notice") {
    const banner = String(att.banner ?? "").slice(0, 300);
    if (banner) appendSystemMsg(`✂ ${banner}`);
    return;
  }
  if (kind === "file" || kind === "compact_file_reference") {
    // s839 obs 15b: one row per file CC re-read (`Read <path> (N lines)`) or merely noted as
    // too large to re-include (`Referenced file <path>`). After a compaction they belong to the
    // card that compaction opened; anywhere else (an @-mention rehydrated into the prompt) CC
    // prints the same row on its own, and so does the pane.
    const row = compactFileRow(evt);
    if (!row) return;
    if (!updateCompactCard(ctx, (d) => ({ ...d, files: [...d.files, row] }))) {
      const lines = row.lines === null ? "" : ` (${row.lines} lines)`;
      appendSystemMsg(
        row.kind === "referenced" ? `Referenced file ${row.path}` : `Read ${row.path}${lines}`,
      );
    }
    return;
  }
  if (kind === "edited_text_file") {
    // s836 point M (owner, 21:51): two lines reading "edited /.../card.md" sat under HIS
    // bubble, as if he had made those edits. They are Claude Code's own note that a file it
    // had read changed on disk (the `<system-reminder>` "Note: ... changed on disk since you
    // last read it" - measured shape, attachment `edited_text_file` {filename, snippet}).
    // So: no pencil, no path in the line, the basename with the full path in the tooltip.
    const file = String(att.filename ?? "");
    if (file) {
      const base = file.split(/[\\/]/).pop() || file;
      appendSystemMsg(`file changed on disk: ${base}`, file);
    }
    return;
  }
  // The Rust side only forwards the kinds handled above; anything else arriving here means
  // that filter changed without this branch following it.
  console.warn("[handleEvent] unexpected attachment type forwarded:", kind, evt);
}
