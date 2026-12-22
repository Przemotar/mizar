// T1825: the composer's send path: slash interception, attachments, the question-menu refusal, the
// -p queue and the T1776 send mode, the echo, the PTY write, history. PaneInput builds `send` every
// render with that render's values.

import { coldSendGate, coldSendInputsFor } from "@/lib/cold-send";
import { draftToBox, stoppedBeforeSent } from "@/lib/stop-draft";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { writeSession } from "@/lib/tauri";
import { noteSentPrompt } from "@/lib/star-nudge";
import { ptyAutoWrite } from "@/lib/pty-auto-write";
import { readScreen } from "@/lib/pty-screen-registry";
import { deliverToSubagent, driveSettled, isDriving, withSessionDrive, type DirectIo } from "@/lib/subagent-direct";
import type { ParkedAttachment } from "@/lib/waiting-room";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { usePtyWitnessStore } from "@/stores/ptyWitnessStore";
import { useAttachmentsStore } from "@/stores/attachmentsStore";
import { usePaneActivityStore, derivePaneState, busyOrSending, waitingForAgents } from "@/stores/paneActivityStore";
import { turnSignal } from "@/components/stream-view/pane-machine";
import { flushStreamRecordsFor } from "@/components/stream-view/stream-record-batch";
import { useQueueStore, type QueueItem } from "@/stores/queueStore";
import { useComposerStore } from "@/stores/composerStore";
import { relayMessage } from "@/lib/subagent-relay";
import type { SubagentTarget } from "@/components/claude/SubagentViewer";
import { readSendDefault, resolveSendMode, slashWaitsForTurnEnd } from "@/lib/send-mode";
import { pushCommand } from "@/lib/command-history";
import type { SlashCommandItem } from "./SlashCommandPopover";
import { handleLocalSlashCommand } from "./local-slash-command";
import { useReviewStore } from "@/stores/reviewStore";
import { takeBack } from "@/lib/take-back";
import { leftInBox, writeDraft } from "@/lib/draft-store";
import { reattachAndResend } from "@/lib/lost-terminal";
import { trackWrite } from "@/lib/write-in-flight";

/** The refusals a send can meet, each tied to the cause it names (B202: one outlived its cause). */
export const MENU_REFUSAL = "A question is open - answer it first. Your text is still here.";
/** B250 M2: the backend's refusal while Claude Code is on a start-up question (pty.rs). */
export function isStartupRefusal(err: unknown): boolean {
  return /session not started: Claude Code is waiting for an answer to its own start-up/.test(String(err));
}

/** B250 B14: what a refused send says under its bubble's "not sent" mark. */
export const REFUSED_BACK_IN_BOX = "Your text is back in the input box.";
const SHARED_REFUSAL = "The session was not taken back from the other window, so this was not sent - your text is still here.";

export const HELD_REFUSAL =
  "Claude Code's input line still holds text (the row above) - send it, move it to the box or clear it first. Your text is still here.";

/** B202 (owner 2026-10-14 14:56): the held-input refusal stood under an empty box after the input
 *  line had emptied, because only an open menu ever cleared a refusal. Pure: true when the cause
 *  the refusal names is gone, or there is no text left to keep. */
export function refusalOutlived(
  refusal: string | null,
  now: { menuOpen: boolean; held: boolean; text: string },
): boolean {
  if (!refusal) return false;
  if (!now.text.trim()) return true;
  if (refusal === MENU_REFUSAL) return !now.menuOpen;
  if (refusal === HELD_REFUSAL) return !now.held;
  return false;
}

export interface SendContext {
  tab: Tab;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  relayTo: SubagentTarget | null;
  allCommands: SlashCommandItem[];
  setSendRefusal: Dispatch<SetStateAction<string | null>>;
  editingRef: MutableRefObject<{ item: QueueItem; index: number } | null>;
  setEditingQueued: Dispatch<SetStateAction<{ item: QueueItem; index: number } | null>>;
  setHistoryOffset: Dispatch<SetStateAction<number>>;
}

// T1756: `overrideText` sends a PARKED message: the same path as a typed one (so "send it now" cannot
// drift from Enter), except it does not wipe what he is typing.
export function makeSend({
  tab,
  text,
  setText,
  relayTo,
  allCommands,
  setSendRefusal,
  editingRef,
  setEditingQueued,
  setHistoryOffset,
}: SendContext) {
  // B906: Enter while the session still starts (4 s; 9 s and more on a busy machine) did nothing and said
  // nothing. The message waits in the tray and goes by itself once the session is there. A resumed session may
  // be in a turn: its message goes then too (B811). A command leaves the files in the box, as mid-turn.
  const holdForStart = (words: string, parked: ParkedAttachment[] | undefined, clearComposer: () => void): boolean => {
    const command = slashWaitsForTurnEnd(words);
    const files: { path: string }[] = command ? [] : (parked ?? useAttachmentsStore.getState().forTab(tab.tabId));
    if (!words && files.length === 0) return false;
    const paths = files.map((f) => f.path);
    const payload = [words, paths.join(" ")].filter(Boolean).join("\n\n");
    useQueueStore.getState().push(tab.tabId, payload, null, undefined, paths, true, !!tab.overrides.resume_uuid);
    if (paths.length > 0 && !parked) useAttachmentsStore.getState().clear(tab.tabId);
    useReviewStore.getState().forgetSend(tab.tabId); // B430: the review left the box with it
    if (words) pushCommand(tab.tabId, words);
    clearComposer();
    setHistoryOffset(-1);
    return true;
  };
  // R01: the result says whether the message was TAKEN (written, queued, a local command, delivered
  // to a subagent); a parked message leaves the room only on `true`.
  const send = async (
    overrideText?: string,
    overrideAttachments?: ParkedAttachment[],
    opts: { altHeld?: boolean } = {},
  ): Promise<boolean> => {
    const source = typeof overrideText === "string" ? overrideText : text;
    const fromRoom = typeof overrideText === "string";
    const clearComposer = () => {
      if (!fromRoom) setText((now) => leftInBox(now, source));
    };
    const trimmed = source.trim();
    if (!tab.session) return tab.status === "spawning" && holdForStart(trimmed, overrideAttachments, clearComposer);
    // Attachments alone allow a send. s836 point 20: THIS pane's queue only. L16: a message from the
    // waiting room carries the files parked with it, never what the composer holds now.
    const queued: { path: string }[] =
      overrideAttachments ?? useAttachmentsStore.getState().forTab(tab.tabId);
    if (!trimmed && queued.length === 0) return false;
    const sessionId = tab.session.session_id;

    // T1844: in a subagent's view the words are FOR that subagent - labelled, never a command.
    const body = relayTo && trimmed ? relayMessage(relayTo, trimmed) : trimmed;

    // B272: a queued message being EDITED (its chip lifted it into this box) goes back to its own
    // place in the queue, keeping its id; a new one joins the end. Pushing the edit to the end
    // reordered the queue, and left editingRef set, so a later Esc put the old text back as well.
    const enqueue = (waitsForStart?: boolean, words = payload, paths = attachmentPaths) => {
      const editing = editingRef.current;
      if (!editing) {
        useQueueStore.getState().push(tab.tabId, words, sessionId, undefined, paths, waitsForStart);
        return;
      }
      const { waitsForStart: _was, ...kept } = editing.item;
      useQueueStore.getState().insertAt(tab.tabId, editing.index, {
        ...kept,
        text: words.trim(),
        attachmentPaths: paths,
        ...(waitsForStart ? { waitsForStart } : {}),
      });
      setEditingQueued(null);
    };
    // B621: a slash command typed while a turn runs waits for the turn's end (Enter or Alt+Enter alike):
    // held here, it goes from the tray through this same path then, so Mizar's own handling runs too.
    // Its attachments stay in the box.
    // B853: a send Claude Code has not taken yet counts - a /clear right after it must not overtake it
    const busy = busyOrSending(tab.status, usePaneActivityStore.getState().byTab[tab.tabId], Date.now());
    const known = allCommands.length ? (n: string) => allCommands.some((c) => c.name.toLowerCase() === n || c.aliasOf?.toLowerCase() === n) : undefined;
    if (!relayTo && busy && slashWaitsForTurnEnd(trimmed, known)) {
      enqueue(undefined, trimmed, []);
      useReviewStore.getState().forgetSend(tab.tabId); // B430: the review left the box with it
      pushCommand(tab.tabId, trimmed);
      clearComposer();
      setHistoryOffset(-1);
      return true;
    }
    // T328: local slash commands (stream-json claude does not run TUI commands).
    if (!relayTo && trimmed.startsWith("/")) {
      const firstWord = trimmed.split(/\s+/)[0]!.slice(1); // without the "/" prefix
      const handled = await handleLocalSlashCommand(firstWord, trimmed, tab, allCommands).catch((err: unknown) => {
        if (!stoppedBeforeSent(err)) throw err;
        turnSignal(tab.tabId, { kind: "sendFailed", now: Date.now() });
        return null; // B877: he stopped it before it was written - the command stays in the box
      });
      if (handled === null) return false;
      if (handled) {
        clearComposer();
        return true;
      }
    }

    // T328: queued attachment paths are appended to the prompt; cleared after the send.
    let payload = body;
    // s836 point 2: the paths travel in the PAYLOAD but are not what he typed, so the bubble is told
    // separately and leaves them out (the transcript's image blocks give the thumbnails).
    const attachmentPaths = queued.map((a) => a.path);
    if (queued.length > 0) {
      const pathsLine = attachmentPaths.join(" ");
      payload = body ? `${body}\n\n${pathsLine}` : pathsLine;
      // Only the COMPOSER's queue is cleared here; a parked message's attachments were never in it
      // (they left the composer at Park), and the room row itself is removed by the caller.
      if (!overrideAttachments) useAttachmentsStore.getState().clear(tab.tabId);
    }

    // B610 part 2 (the maintainer's words 2026-11-25): another window holds the session (Claude Code
    // gives a background session one client). His send is what takes it back: the pane attaches again
    // (the other window is let go) and the message goes from the new pane's tray once it holds the
    // session. Not taken back (he cancelled the risk question): nothing is sent, his text stays.
    if (tab.sharedSince !== undefined) {
      // the tray item belongs to the new pane's first session, the one it takes back (T1419 #20)
      if (!fromRoom) writeDraft(tab.tabId, source); // it is written 400 ms after the last key: the reopen reads it now
      const taken = await takeBack(tab, () => {}, { text: payload, sessionId: null, attachmentPaths, ...(fromRoom ? {} : { box: source }) });
      if (taken !== "resumed") {
        if (queued.length > 0 && !overrideAttachments) useAttachmentsStore.getState().restore(tab.tabId, queued as { path: string; name: string; label?: string }[]);
        setSendRefusal(SHARED_REFUSAL);
        return false;
      }
      if (trimmed) pushCommand(tab.tabId, trimmed);
      clearComposer();
      return true;
    }

    // s841 point 8: NO LAUNCHER-SIDE QUEUE ON PTY: CC queues a mid-turn message itself (MEASURED on
    // 2.1.272: it becomes a queued message with "Press up to edit queued messages"). ONE screen still
    // stops a send: an open question MENU (MEASURED: CC ignores pasted text there and the CR confirms
    // the highlighted option). Refused visibly, the text stays; `menuOpenByTab` comes from the live
    // screen on every poll.
    const paneActivity = usePaneActivityStore.getState();
    // B250 M2 (owner pick 2026-10-19: "a queue until the start"): typed while Claude Code still asks
    // its start-up question, the message waits in the tray and goes by itself once the session is
    // ready (PaneShell's drain holds while a menu is open); Edit takes it back to the box.
    if (paneActivity.menuOpenByTab[tab.tabId] && paneActivity.startupDialogByTab[tab.tabId] && !relayTo) {
      enqueue(true);
      if (trimmed) pushCommand(tab.tabId, trimmed);
      clearComposer();
      setHistoryOffset(-1);
      return true;
    }
    if (paneActivity.menuOpenByTab[tab.tabId]) {
      setSendRefusal(MENU_REFUSAL);
      return false;
    }
    const activity = paneActivity.byTab[tab.tabId];
    const paneState = derivePaneState(tab.status, activity, Date.now());
    // B13: in a subagent's view the words go to THAT subagent through CC's own view of it
    // (lib/subagent-direct.ts, MEASURED on 2.1.284), from a main session not in a turn; an unknown
    // screen falls back to the T1844 relay. R08: never write while a drive has this session's
    // keyboard (awaited only then, so the common path stays synchronous).
    if (isDriving(sessionId)) await driveSettled(sessionId);
    // B71: text starting with `/` never takes the drive (since 2.1.286 `/compact`, `/clear` and
    // `/rewind` open dialogs there); it goes through the relay, labelled, never a command.
    // B491 (coordinator's decision): the wait for background agents does not block it.
    // B880: a message to the main session still being sent does - the drive's keys would mix with it.
    if (relayTo && trimmed && !trimmed.startsWith("/") && !activity?.sendUnconfirmed && (paneState !== "busy" || waitingForAgents(activity))) {
      const direct = attachmentPaths.length > 0 ? `${trimmed}

${attachmentPaths.join(" ")}` : trimmed;
      const result = await withSessionDrive(sessionId, () =>
        deliverToSubagent(directIo(sessionId), relayTo, direct),
      );
      if (result && (result.ok || result.delivered)) {
        pushCommand(tab.tabId, trimmed);
        clearComposer();
        setHistoryOffset(-1);
        return true;
      }
    }
    // T1875: a send-now mid-turn goes into CC's own queue; its bubble waits in the tray until the
    // transcript says it went in.
    let midTurn = false;
    // B853 (QA re-run C42): a send made while the one before is still unconfirmed goes the mid-turn
    // way too - Claude Code takes the first as a turn and queues this one, so its bubble waits in
    // the tray and lands where Claude Code takes it, never above the first reply. Only the pane's
    // word and Esc treat an unconfirmed send differently (session-machine B853).
    if (paneState === "busy" || activity?.sendUnconfirmed) {
      // T1776: a hold as an explicit CHOICE - CC surfaces a mid-turn message to the model alongside
      // the next tool result (MEASURED), inside the running turn. While a turn runs Enter follows the
      // agent default (send-now since s850; queue = first message of the next turn), Alt+Enter the
      // other (T1875); a per-agent setting flips the default.
      const mode = resolveSendMode({
        turnRunning: true,
        agentDefault: readSendDefault(tab.agentId),
        altHeld: opts.altHeld === true,
      });
      if (mode === "queue") {
        enqueue();
        useReviewStore.getState().forgetSend(tab.tabId); // B430: the review left the box with his message
        clearComposer();
        return true;
      }
      midTurn = true;
    }
    // B147 (MEASURED): text already in CC's input line (a queue given back by `popAll`, a lost Enter)
    // would glue onto this send. The amber row shows it with Send / To input / Clear; this send waits.
    if (useComposerStore.getState().ccInputHeldByTab[tab.tabId]) {
      setSendRefusal(HELD_REFUSAL);
      return false;
    }
    // B635: his typed message to a big session whose cache is gone waits for a second Enter (the
    // line above the field says what it re-reads) - checked only once nothing else refuses it; a
    // slash command, a relay, the room or a send into a running turn goes on
    if (!fromRoom && !relayTo && !midTurn && !trimmed.startsWith("/") && coldSendGate(coldSendInputsFor(tab, trimmed)) === "hold") return false;
    // Ready session: the edit is simply sent, and the item does not go back into the queue.
    if (editingRef.current) setEditingQueued(null);

    // T302b session 123: his input (extends the ready window); B250 B11: a mid-turn send keeps the
    // running turn's clock (QA run C35: "working 0:01" at 23 s). T1368 F4: the pane dot goes "busy"
    // on the LOCAL send too; a write failure rolls it back (sendFailed below).
    turnSignal(tab.tabId, { kind: "userInput", now: Date.now(), midTurn });
    useReviewStore.getState().forgetSend(tab.tabId); // B430: the review left the box with his message
    turnSignal(tab.tabId, { kind: "heartbeat", now: Date.now() });

    // s836 point O: ONE id per message, so a refused write's later delivery does not draw it again.
    const echoId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    window.dispatchEvent(new CustomEvent("lc-local-user-msg", {
      detail: { sessionId, text: payload, attachmentPaths, msgId: echoId, midTurn },
    }));
    // s841 point 1: the text sits on CC's composer row ~350 ms before the CR, so it is recorded as
    // witnessed (stores/ptyWitnessStore).
    usePtyWitnessStore.getState().note(sessionId, payload);
    noteSentPrompt(); // B631: the star line's count (local only)
    void trackWrite(echoId, writeSession(sessionId, payload)).catch(async (err) => {
      // s841 point 8: the backend refuses only for a physical reason (no PTY) or a start-up question
      // on screen; nothing was written. B250 B14: the bubble says "not sent" and the words go back
      // into the box (attachments too), so nothing has to be copied by hand.
      console.error("PaneInput.writeSession failed", err);
      // the turn the send opened ends here, a pane listening or not (B373: a record that came before
      // the failure lands first)
      flushStreamRecordsFor(sessionId);
      turnSignal(tab.tabId, { kind: "sendFailed", now: Date.now(), msgId: echoId, queued: isStartupRefusal(err) });
      // B250 M2: refused because Claude Code still asks its start-up question (sessions.rs
      // `trust_dialog_refusal`): the message waits in the tray and goes once the session is ready;
      // its bubble is taken down (the delivery draws it again).
      if (isStartupRefusal(err)) {
        useQueueStore.getState().push(tab.tabId, payload, sessionId, undefined, attachmentPaths, true);
        window.dispatchEvent(new CustomEvent("lc-local-send-failed", {
          detail: { sessionId, error: String(err), msgId: echoId, queued: true },
        }));
        return;
      }
      // B637 / E3: the pane's terminal end is gone while the session lives - attach again, send again.
      if (await reattachAndResend(err, tab, { text: payload, sessionId: null, attachmentPaths, ...(fromRoom ? {} : { box: source }) })) return;
      draftToBox(tab.tabId, { text: body, attachmentPaths }, "refused-send");
      window.dispatchEvent(new CustomEvent("lc-local-send-failed", {
        detail: { sessionId, error: String(err), msgId: echoId },
      }));
    });
    // Session 185: push into the per-tab command history (localStorage). Duplicate-of-last
    // and empty are handled by pushCommand. Do NOT push an attachments-only payload.
    if (trimmed) pushCommand(tab.tabId, trimmed);
    clearComposer();
    setHistoryOffset(-1); // Reset history navigation after send.
    return true;
  };
  // B902: a send that waits (a subagent's view, a command written to the terminal) leaves its words in the
  // box until it is through; a second Enter meanwhile sent them again.
  return (...args: Parameters<typeof send>): Promise<boolean> => {
    const words = args[0] ?? text;
    if (sending.get(tab.tabId) === words) return Promise.resolve(false);
    sending.set(tab.tabId, words);
    const sent = send(...args);
    const over = () => void sending.delete(tab.tabId);
    sent.then(over, over);
    return sent;
  };
}

/** The words each pane is sending now, by tab. */
const sending = new Map<string, string>();

function directIo(sessionId: string): DirectIo {
  return {
    read: () => readScreen(sessionId),
    keys: (keys) => ptyAutoWrite(sessionId, keys, "subagent-direct-send"),
    submit: (text) => {
      // the maintainer's words, typed for him: witnessed, or the composer parser would call them a stranger's.
      usePtyWitnessStore.getState().note(sessionId, text);
      return writeSession(sessionId, text);
    },
    wait: (ms) => new Promise((r) => window.setTimeout(r, ms)),
  };
}

export interface BroadcastContext {
  tab: Tab;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  setHistoryOffset: Dispatch<SetStateAction<number>>;
}

// Session 185 proactive: broadcast — writes the same prompt to every
// ready session (status="ready"). Skips the current one when busy/spawning/error.
export function makeBroadcastSend({ tab, text, setText, setHistoryOffset }: BroadcastContext) {
  return async () => {
    const trimmed = text.trim();
    if (!trimmed || sending.get(tab.tabId) === text) return;
    const allTabs = useTabsStore.getState().tabs;
    const live = allTabs.filter((t) => t.status === "ready" && t.session);
    // R07: the broadcast skips panes with an open question (its CR would pick an option) and busy
    // panes, and counts them for the confirmation.
    const activity = usePaneActivityStore.getState();
    const now = Date.now();
    const readyTabs = live.filter(
      (t) =>
        !activity.menuOpenByTab[t.tabId] && !busyOrSending(t.status, activity.byTab[t.tabId], now),
    );
    const skipped = live.length - readyTabs.length;
    if (readyTabs.length === 0) {
      if (skipped > 0) {
        window.dispatchEvent(
          new CustomEvent("lc-broadcast-confirm", { detail: { count: 0, total: live.length, skipped } }),
        );
      }
      return;
    }
    // s836 point 20: a broadcast carries the source pane's attachments to every target explicitly.
    const sourceAttachments = useAttachmentsStore.getState().forTab(tab.tabId);
    const pathsLine = sourceAttachments.map((a) => a.path).join(" ");
    const payload = pathsLine ? `${trimmed}\n\n${pathsLine}` : trimmed;
    let sent = 0;
    sending.set(tab.tabId, text);
    for (const t of readyTabs) {
      if (!t.session) continue;
      try {
        await writeSession(t.session.session_id, payload);
        sent++;
      } catch (err) {
        console.warn(`PaneInput.broadcast failed for ${t.tabId}`, err);
      }
    }
    sending.delete(tab.tabId);
    // Push into the current tab's history (re-send candidate).
    pushCommand(tab.tabId, trimmed);
    if (sourceAttachments.length > 0) useAttachmentsStore.getState().clear(tab.tabId);
    console.info(`[broadcast] sent to ${sent}/${readyTabs.length} sessions`);
    // Visual confirmation via the lc-system-toast event (usually rendered by PaneShell).
    window.dispatchEvent(
      new CustomEvent("lc-broadcast-confirm", { detail: { count: sent, total: live.length, skipped } }),
    );
    setText((now) => leftInBox(now, text));
    setHistoryOffset(-1);
  };
}
