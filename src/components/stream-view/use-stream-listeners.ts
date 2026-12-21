// T1825: the pane's event wiring: the `claude-stream` and `claude-pty-activity` listeners, the window
// events of the composer and the probes (local echo, send failed, system message, /clear, injected
// answer, E2E seams) and the Esc interrupt; one effect keyed on the session.

import { useEffect, useRef } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { syncStop } from "@/lib/ipc/events";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { parseStreamLine, type StreamJsonEvent } from "@/lib/stream-json";
import type { RenderedMessage } from "@/lib/claude-session";
import { isImagePath, fileName } from "@/lib/image-record";
import type { PtyStatus } from "@/lib/pty-activity";
import { useMessageDeliveryStore } from "@/stores/messageDeliveryStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { escapeInterruptsPane } from "@/lib/interrupt-target";
import { ESC_CONFIRM_STOP_EVENT, escDecision, takeBackWaiting, useEscConfirmStore } from "@/lib/esc-confirm";
import { formatSessionEnd, sessionEndKind, ENDED_OUTSIDE_NOTE, openedElsewhere, SHARED_NOTE, sharedNoteDue, handedOffTo, HANDED_TO_DESKTOP_NOTE } from "@/lib/session-end";
import { followShared, unfollowShared } from "@/lib/tauri";
import { isWindowsPlatform } from "@/lib/platform-keys";
import { stripAttachmentPaths, appendLocalUserEcho } from "@/lib/message-reducers";
import { INTERRUPT_PENDING_TEXT } from "@/lib/interrupt-restore";
import { REFUSED_BACK_IN_BOX } from "@/components/pane-input/send-message";
import { createStreamRecordBatch, registerStreamRecordBatch } from "./stream-record-batch";
import { turnSignal } from "./pane-machine";
import { subscribeAppHidden } from "@/lib/app-hidden";
import { createRecordTally } from "@/lib/record-tally";
import { writeInfoToAppLog } from "@/lib/crash-log";

interface StreamPayload {
  type: "stdout" | "stderr" | "end" | "error";
  line?: string;
  message?: string;
  /** s836 point 15: why the session ended (exit code + its last output lines). */
  exit_code?: number | null;
  /** B417 review: the signal that ended it (Unix; portable-pty then reports exit code 1). */
  signal?: string | null;
  /** B417 review: the session host died - not Claude Code's exit (exit_code is null then). */
  host_gone?: boolean;
  tail?: string[];
}

export interface UseStreamListenersArgs {
  tab: Tab;
  sessionId: string | undefined;
  handleEvent: (evt: StreamJsonEvent) => void;
  appendSystemMsg: (text: string, title?: string) => void;
  setMessages: Dispatch<SetStateAction<RenderedMessage[]>>;
  setStuckTurn: Dispatch<SetStateAction<boolean>>;
  setPtyActivity: Dispatch<SetStateAction<PtyStatus | null>>;
  setLiveReply: Dispatch<SetStateAction<string | null>>;
  olderHistoricRef: RefObject<RenderedMessage[]>;
  /** B417 review: a resume's transcript was read from disk with at least one entry. */
  resumeHistoryLoadedRef?: RefObject<boolean>;
  partialBuffer: RefObject<Map<string, string>>;
  /** the turn's read surface (written by the turn owner, pane-machine.ts) */
  turnInProgressRef: RefObject<boolean>;
  isActiveRef: RefObject<boolean>;
  containerRef: RefObject<HTMLDivElement | null>;
}

export function useStreamListeners({
  tab,
  sessionId,
  handleEvent,
  appendSystemMsg,
  setMessages,
  setStuckTurn,
  setPtyActivity,
  setLiveReply,
  olderHistoricRef,
  resumeHistoryLoadedRef,
  partialBuffer,
  turnInProgressRef,
  isActiveRef,
  containerRef,
}: UseStreamListenersArgs) {
  // B408: the effect lives as long as the session; the reducer it feeds is rebuilt every render
  // (its context reads the tab), so the batch calls the latest one.
  const handleEventRef = useRef(handleEvent);
  handleEventRef.current = handleEvent;
  useEffect(() => {
    if (!sessionId || tab.status !== "ready") return;
    // B373: the records are applied once per animation frame, in arrival order (one commit for what
    // a frame brought); which ones are applied at once, and why: stream-record-batch.ts. Every other
    // event of this pane flushes the queue first, so it never overtakes a record that came before it.
    const batch = createStreamRecordBatch((evt) => handleEventRef.current(evt), () => isActiveRef.current);
    const unregisterBatch = registerStreamRecordBatch(batch.flush, sessionId);
    // no frame comes while the window is hidden: what waits is applied as it hides
    const onVisibility = () => {
      if (document.visibilityState === "hidden") batch.flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    // B443: minimized, the records gathered on a slow timer; hiding or showing applies what waits
    const offAppHidden = subscribeAppHidden(() => batch.flush());
    // B693: he goes into this pane - what waited for the slower beat is drawn with the switch
    const offActive = useTabsStore.subscribe((s, prev) => {
      if (s.activeTabId === tab.tabId && prev.activeTabId !== tab.tabId) batch.flush();
    });
    // B417: the session has a transcript - a record came through the tail, or (B417 review) a resume
    // read one from disk. A resume_uuid alone proves nothing: "No conversation found" dies at start.
    let sawRecord = false;
    // B765: what reached this pane, once a minute in the app log (the tail logs what it sent)
    const tally = createRecordTally(sessionId, (line) => writeInfoToAppLog(line));
    // s382 / O0101: a teardown before listen() resolves unlistens the moment it does (no zombie listener)
    const unsubscribe = syncStop(listen<StreamPayload>(`claude-stream:${sessionId}`, (event) => {
      const payload = event.payload;
      turnSignal(tab.tabId, { kind: "streamActivity", now: Date.now() }); // T607: the stuck-turn clock resets
      if (payload.type === "stdout" && payload.line) {
        const evt = parseStreamLine(payload.line);
        if (evt) {
          sawRecord = true;
          tally.note();
          batch.push(evt);
        }
        return;
      }
      batch.flush();
      if (payload.type === "stderr" && payload.line) {
        appendSystemMsg(`[stderr] ${payload.line}`);
      } else if (payload.type === "end") {
        partialBuffer.current.clear(); // session ended — drop any in-flight delta accumulators
        // T939: claude exited: clear the spinner even with no turn-end `result` (a session that exited
        // mid-turn left it stuck); the backend emits "end" on a confirmed PTY exit.
        turnSignal(tab.tabId, { kind: "sessionEnd", now: Date.now() }); // s813: no interrupt left pending
        // B417: exit 1 with no resume line on a session with a transcript: another program took it
        // over (his phone) - "Session ended outside Mizar" and a Resume card, not a crash.
        const end = { exitCode: payload.exit_code ?? null, signal: payload.signal ?? null, hostGone: payload.host_gone === true, tail: payload.tail ?? [] };
        const hadTranscript = sawRecord || resumeHistoryLoadedRef?.current === true;
        // B518 / B610 (his pick, variant A): another window attached to this background session
        // (his phone): it keeps running there, and here it goes on live - its transcript is followed
        // on this same stream; the header's chip holds Take back.
        if (openedElsewhere(end)) {
          // B747: once per shared spell; a reopen by the same other window says nothing new
          const now = useTabsStore.getState().tabs.find((t) => t.tabId === tab.tabId);
          if (sharedNoteDue(now?.sharedSince)) appendSystemMsg(SHARED_NOTE);
          useTabsStore.getState().markEndedOutside(tab.tabId, "in another window", true);
          const cwd = tab.session?.working_dir;
          if (cwd) void followShared(cwd, sessionId).catch((e) => appendSystemMsg(`[error] could not follow the session: ${String(e)}`));
          return;
        }
        // B733: /desktop handed it to Claude Desktop - it goes on there, Resume takes it back
        const handedTo = handedOffTo(end.tail);
        if (handedTo) {
          appendSystemMsg(HANDED_TO_DESKTOP_NOTE);
          useTabsStore.getState().markEndedOutside(tab.tabId, handedTo);
          return;
        }
        if (sessionEndKind(end, { hadTranscript, windows: isWindowsPlatform() }) === "outside") {
          appendSystemMsg(ENDED_OUTSIDE_NOTE);
          useTabsStore.getState().markEndedOutside(tab.tabId);
          return;
        }
        // s836 point 15: the exit code and the child's last lines, not a bare "[session ended]".
        appendSystemMsg(formatSessionEnd(end.exitCode, end.tail, end));
        // B513 (report 2026-11-10-1013): the pane stayed "ready" with a live-looking composer after
        // Claude Code exited; now it says the session ended and offers Resume or Restart.
        useTabsStore.getState().markEnded(tab.tabId, hadTranscript);
      } else if (payload.type === "error") {
        partialBuffer.current.clear();
        appendSystemMsg(`[error] ${payload.message ?? "unknown"}`);
      }
    }));

    // T611: live PTY activity between batched transcript flushes; it resets the stuck-turn watchdog.
    const unsubActivity = syncStop(listen<Record<string, never>>(`claude-pty-activity:${sessionId}`, () => {
      // T617: the DISPLAYED status comes from PtyLiveStatus; this Rust-parsed activity is only a
      // watchdog reset and busy signal (T616: busy through batched xhigh thinking).
      turnSignal(tab.tabId, { kind: "heartbeat", now: Date.now(), stream: true });
      setStuckTurn(false);
    }));

    // T320 / T328: the optimistic bubble on send (lc-local-user-msg) and the spinner at once.
    const onLocalUserMsg = (e: Event) => {
      const detail = (e as CustomEvent<{
        sessionId: string;
        text: string;
        attachmentPaths?: string[];
        /** s836 point O: the message's own id; a redelivery must not draw a second bubble. */
        msgId?: string;
        /** T1875: sent mid-turn - CC queues it; the bubble waits in the tray. */
        midTurn?: boolean;
      }>).detail;
      if (detail.sessionId !== sessionId) return;
      batch.flush(); // B373: a record that came before his send lands before it
      // s836 point 2: the bubble shows what he TYPED; the paths ride in the payload.
      const echoText = stripAttachmentPaths(detail.text, detail.attachmentPaths ?? []);
      // T1774: thumbnails from the ATTACHMENT LIST too (CC may read the path as words, MEASURED, and
      // then writes no image block); `dedupeImages` / `imageKey` keep CC's echo from adding a copy.
      const echoImages = (detail.attachmentPaths ?? [])
        .map((p) => p.trim())
        .filter((p) => p && isImagePath(p))
        .map((p) => ({ dataUrl: null, path: p, caption: fileName(p) }));
      const bubbleId = detail.msgId
        ? `user-local-${detail.msgId}`
        : `user-local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      // s836 point O: one bubble per message on re-delivery (the rule is in the reducer).
      setMessages((prev) =>
        appendLocalUserEcho(prev, {
          id: bubbleId,
          text: echoText,
          timestamp: Date.now(),
          images: echoImages,
          ...(detail.midTurn ? { midTurn: "queued" as const } : {}),
          attachmentPaths: detail.attachmentPaths,
        }),
      );
      // T1762: the bubble is painted because the WRITE returned, which is not delivery: silent for a
      // grace period, then `unknown` until the transport's own record returns (`confirm`). B75: the
      // attachment count matches an image sent alone to its `[Image #N]` in CC's input line.
      useMessageDeliveryStore
        .getState()
        .note(sessionId, bubbleId, echoText, (detail.attachmentPaths ?? []).filter((p) => p.trim()).length);
      // T1875: a mid-turn send joins the running turn. B250 B6 (QA run C34): only a turn that IS
      // running - the pane's busy flag can outlive its turn, and a send that opened nothing left the
      // Esc 400 ms later with no turn to interrupt. The pane's turn owner decides and writes the turn
      // refs at once (T328; pane-machine.ts).
      turnSignal(tab.tabId, { kind: "localSend", now: Date.now(), msgId: detail.msgId, midTurn: Boolean(detail.midTurn) });
    };
    window.addEventListener("lc-local-user-msg", onLocalUserMsg);

    // T1714: THE E2E SEAM: a RAW stream-json line down the real path (`parseStreamLine` ->
    // `handleEvent`), so probes can build conversations with assistant messages. Gated twice, neither
    // reachable by a user: nothing in the app dispatches it, and it requires `window.__LC_E2E__ ===
    // true` (set only via CDP). Not `import.meta.env.DEV`: the probes drive the RELEASE build.
    const onProbeStreamLine = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId: string; line: string }>).detail;
      if (!detail || detail.sessionId !== sessionId) return;
      if ((window as unknown as { __LC_E2E__?: boolean }).__LC_E2E__ !== true) return;
      const evt = parseStreamLine(detail.line);
      if (evt) batch.push(evt); // B373: the same frame batching as the real path
    };
    window.addEventListener("lc-probe-stream-line", onProbeStreamLine);

    // T1764: the same seam for the terminal-screen source (the live fragment), through the state the
    // real callback writes. Gated identically.
    const onProbeLiveReply = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId: string; text: string | null }>).detail;
      if (!detail || detail.sessionId !== sessionId) return;
      if ((window as unknown as { __LC_E2E__?: boolean }).__LC_E2E__ !== true) return;
      setLiveReply(detail.text ?? null);
    };
    window.addEventListener("lc-probe-live-reply", onProbeLiveReply);

    // T1841: the same seam for CC's spinner line (verb, parenthetical, TIP). Gated identically.
    const onProbePtyActivity = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId: string; status: PtyStatus | null }>).detail;
      if (!detail || detail.sessionId !== sessionId) return;
      if ((window as unknown as { __LC_E2E__?: boolean }).__LC_E2E__ !== true) return;
      setPtyActivity(detail.status ?? null);
    };
    window.addEventListener("lc-probe-pty-activity", onProbePtyActivity);

    // T1368 F4: the write behind the optimistic bubble FAILED: stop the spinner and say so.
    const onSendFailed = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId: string; error: string; msgId?: string; queued?: boolean }>).detail;
      if (detail.sessionId !== sessionId) return;
      batch.flush();
      const bubbleId = detail.msgId ? `user-local-${detail.msgId}` : null;
      // the turn ended through its owner already (send-message, before this event)
      // B250 M2: it waits in the tray for the session to start; the bubble comes back on delivery.
      if (detail.queued) {
        if (bubbleId) setMessages((prev) => prev.filter((m) => m.id !== bubbleId));
        return;
      }
      // B250 B14: the bubble says "not sent" and the words are back in the box (send-message).
      if (bubbleId) {
        useMessageDeliveryStore.getState().markRefused(bubbleId);
        // B902: it waits nowhere any more: out of the tray, which still promised "next pause"
        setMessages((prev) => prev.map((m) => (m.id === bubbleId && m.midTurn === "queued" ? { ...m, midTurn: undefined } : m)));
      }
      appendSystemMsg(`⚠ Message NOT delivered - ${detail.error.replace(/^Error:\s*/, "")}. ${REFUSED_BACK_IN_BOX}`);
    };
    window.addEventListener("lc-local-send-failed", onSendFailed);

    // T328: system messages for local slash command hints.
    const onSystemMsg = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId: string; text: string }>).detail;
      if (detail.sessionId !== sessionId) return;
      batch.flush();
      appendSystemMsg(detail.text);
    };
    window.addEventListener("lc-system-msg", onSystemMsg);

    // T1419 #32: a REAL `/clear`: the TUI clears the context, this clears what the pane shows; the
    // session lives on.
    const onClearView = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId: string }>).detail;
      if (detail?.sessionId !== sessionId) return;
      batch.flush(); // what came before /clear is cleared with the rest
      olderHistoricRef.current = [];
      setMessages([]);
    };
    window.addEventListener("lc-clear-view", onClearView);

    // T328: Esc interrupt, the turn state read from the REF. T1811: every pane has a window listener,
    // so the key must be proven THIS pane's (one Esc interrupted two sessions 4 ms apart).
    const onKeydown = (e: KeyboardEvent) => {
      const cardUp = Boolean(usePaneActivityStore.getState().menuOpenByTab[tab.tabId]);
      // a card on a PTY pane often waits with the turn already paused (Claude Code's turn_duration)
      if (!turnInProgressRef.current && !cardUp) return;
      const paneRoot = containerRef.current?.closest(".lc-pane") ?? containerRef.current;
      if (!escapeInterruptsPane(e, paneRoot, isActiveRef.current)) return;
      e.preventDefault();
      batch.flush(); // B373: the interrupt row lands after every record that came before the Esc
      // B250 A9 (QA run C14): with a question or permission card up, Esc is the card's "Esc to cancel":
      // the same one key goes to Claude Code (it records a plain decline), but it is no interrupt -
      // no "Interrupt sent" row, no rewind watch. (The QA re-run caught the first A9 fix sending
      // nothing at all: the card has no Esc handler of its own, so the decline never happened.)
      if (cardUp) {
        invoke("interrupt_session", { sessionId }).catch((err) => console.warn("card Esc failed:", err));
        return;
      }
      // B399: a message still waiting for this pane goes back into the box first; no interrupt.
      if (takeBackWaiting(tab.tabId)) return;
      // B391 (the maintainer's pick "Ask first"): the first Esc opens the confirm card; a second Esc stops.
      if (escDecision(tab.tabId) === "ask") return;
      sendInterrupt();
    };
    const sendInterrupt = () => {
      // B853: his message has no sign from Claude Code yet - an interrupt now would reach an idle
      // Claude Code. The machine holds the stop (the row says so): it goes at Claude Code's first
      // sign, a new send drops it, and with no sign the turn ends locally (session-machine B853).
      if (usePaneActivityStore.getState().byTab[tab.tabId]?.sendUnconfirmed) {
        turnSignal(tab.tabId, { kind: "sendStop", now: Date.now() });
        // B877: not written yet = never sent; its send fails there and the words come back to the box
        invoke("stop_held_sends", { sessionId }).catch((err) => console.warn("stop_held_sends failed:", err));
        return;
      }
      invoke("interrupt_session", { sessionId })
        .then(() => {
          turnSignal(tab.tabId, { kind: "interrupt", now: Date.now() }); // s813: the watchdog confirms it
          batch.flush(); // B373: what arrived during the round trip lands above the row
          appendSystemMsg(INTERRUPT_PENDING_TEXT);
          // B215: an Esc before any reply rewinds the turn; use-interrupt-restore watches for that
          window.dispatchEvent(new CustomEvent("lc-interrupt-sent", { detail: { sessionId } }));
        })
        .catch((err) => console.warn("interrupt_session failed:", err));
    };
    // B853: a held stop is released when Claude Code's first sign clears the flag with the turn
    // running (a new send drops it in the machine; an end of the turn leaves no turn to stop). B877:
    // or when the turn of a message he had stopped opens after all
    const offStopHeld = usePaneActivityStore.subscribe((st, prev) => {
      const was = prev.byTab[tab.tabId];
      const is = st.byTab[tab.tabId];
      if (!was?.sendStopAt || is?.sendStopAt || is?.sendUnconfirmed) return;
      if (turnInProgressRef.current) sendInterrupt();
    });
    // B391: the card's Stop (its button or Enter) for this pane.
    const onEscConfirmStop = (e: Event) => {
      if ((e as CustomEvent<{ tabId: string }>).detail?.tabId !== tab.tabId) return;
      if (!turnInProgressRef.current) return;
      batch.flush();
      sendInterrupt();
    };
    window.addEventListener("keydown", onKeydown);
    window.addEventListener(ESC_CONFIRM_STOP_EVENT, onEscConfirmStop);

    return () => {
      unsubscribe();
      tally.stop();
      void unfollowShared(sessionId).catch(() => {}); // B610: a followed session stops with its pane
      document.removeEventListener("visibilitychange", onVisibility);
      offAppHidden();
      offActive();
      unregisterBatch();
      // B373: a closed pane (its tab is gone from the store, which already cleared its activity and
      // signals) drops what is queued, as a record after the close was dropped before; a session
      // change in a live pane applies it.
      const closed = !useTabsStore.getState().tabs.some((t) => t.tabId === tab.tabId);
      batch.dispose({ drop: closed });
      unsubActivity();
      window.removeEventListener("lc-local-user-msg", onLocalUserMsg);
      window.removeEventListener("lc-probe-stream-line", onProbeStreamLine);
      window.removeEventListener("lc-probe-live-reply", onProbeLiveReply);
      window.removeEventListener("lc-probe-pty-activity", onProbePtyActivity);
      window.removeEventListener("lc-local-send-failed", onSendFailed);
      window.removeEventListener("lc-system-msg", onSystemMsg);
      window.removeEventListener("lc-clear-view", onClearView);
      window.removeEventListener("keydown", onKeydown);
      window.removeEventListener(ESC_CONFIRM_STOP_EVENT, onEscConfirmStop);
      offStopHeld();
      useEscConfirmStore.getState().close(tab.tabId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, tab.status]);
}
