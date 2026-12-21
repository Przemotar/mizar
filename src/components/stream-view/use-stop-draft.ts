// B621: what Claude Code never read before his Stop comes back into the box (lib/stop-draft.ts has the
// measured shapes). Three places: the turn his Stop ended (a message absorbed into it, never answered),
// his Stop itself (Mizar's held messages), and the tray (a queue handed back, a send whose Enter never
// landed - T1875 / B147 / B600's stranded rule, moved out of StreamView.tsx with B621's Stop branch).

import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { useSharedNow } from "@/lib/shared-clock";
import type { RenderedMessage } from "@/lib/claude-session";
import { interruptedAt } from "@/lib/pane-moments";
import { ptyAutoWrite, ptyClearInputLine } from "@/lib/pty-auto-write";
import {
  ledgerHas,
  ledgerRemove,
  messageText,
  poppedQueuedIds,
  releaseQueued,
  strandedNeedsEnter,
  strandedQueuedIndex,
} from "@/lib/mid-turn-queue";
import { STRANDED_ENTER_WAIT_MS } from "@/lib/stranded-send";
import { draftOf } from "@/lib/draft-of";
import { UNREAD_SETTLE_MS, draftToBox, justStopped, stoppedTurn, unreadAtStop } from "@/lib/stop-draft";
import { useMessageDeliveryStore } from "@/stores/messageDeliveryStore";
import { useQueueStore } from "@/stores/queueStore";
import { flushStreamRecordsFor } from "./stream-record-batch";

const draftOfBubbles = (ms: RenderedMessage[]) =>
  draftOf(ms.map((m) => ({ text: messageText(m), attachmentPaths: m.attachmentPaths })));

/** The turn his Stop ended and his Stop itself. */
export function useStopDraft({
  tabId,
  sessionId,
  messages,
  setMessages,
  turnInProgress,
  turnStartedAt,
}: {
  tabId: string;
  sessionId: string | undefined;
  messages: RenderedMessage[];
  setMessages: Dispatch<SetStateAction<RenderedMessage[]>>;
  turnInProgress: boolean;
  turnStartedAt: number | null | undefined;
}): void {
  const latest = useRef(messages);
  latest.current = messages;
  const startedRef = useRef(0);
  const wasRunning = useRef(false);
  const timers = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (turnInProgress && turnStartedAt) startedRef.current = turnStartedAt;
  }, [turnInProgress, turnStartedAt]);
  // a message that went into the turn and was never answered: back to the box, its bubble says so
  useEffect(() => {
    const was = wasRunning.current;
    wasRunning.current = turnInProgress;
    if (!sessionId || turnInProgress || !was) return;
    const since = startedRef.current;
    if (!stoppedTurn(interruptedAt(sessionId), since)) return;
    // not cleared when the next turn starts at once (Claude Code may take a queue as a new turn): the
    // stopped turn is judged on its own; only an unmount drops it
    const judge = () => {
      // a record still waiting for its frame (a reply) lands first and is read next time (B373)
      if (flushStreamRecordsFor(sessionId) > 0) return void timers.current.add(window.setTimeout(judge, 120));
      const unread = unreadAtStop(latest.current, since);
      if (unread.length === 0) return;
      const ids = new Set(unread.map((m) => m.id));
      setMessages((prev) => prev.map((m) => (ids.has(m.id) ? { ...m, unreadAtStop: true } : m)));
      draftToBox(tabId, draftOfBubbles(unread));
    };
    timers.current.add(window.setTimeout(judge, UNREAD_SETTLE_MS));
  }, [turnInProgress, sessionId, tabId, setMessages]);
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach((t) => window.clearTimeout(t));
  }, []);
  // his Stop: Mizar's held messages (not the ones waiting for the start-up question) come back too,
  // so none of them goes out as a new turn after it
  useEffect(() => {
    if (!sessionId) return;
    const on = (e: Event) => {
      if ((e as CustomEvent<{ sessionId?: string }>).detail?.sessionId !== sessionId) return;
      const held = useQueueStore.getState().get(tabId).filter((q) => !q.waitsForStart);
      if (held.length === 0) return;
      for (const q of held) useQueueStore.getState().remove(tabId, q.id);
      draftToBox(tabId, draftOf(held));
    };
    window.addEventListener("lc-interrupt-sent", on);
    return () => window.removeEventListener("lc-interrupt-sent", on);
  }, [sessionId, tabId]);
}

/** Bubbles already put back by a popAll (a StrictMode second run of the updater skips them). */
const drafted = new Set<string>();

/** B147: Claude Code pulled its whole queue back into its input line - nothing went in; the tray lets
 *  go. B621: right after his Stop the words come back into the box and that line is emptied; otherwise
 *  the T1855 unsent card takes over. */
export function onPopAll(
  sessionId: string,
  tabId: string,
  popped: string,
  setMessages: Dispatch<SetStateAction<RenderedMessage[]>>,
): void {
  const stopped = justStopped(interruptedAt(sessionId), Date.now());
  setMessages((prev) => {
    const ids = new Set(poppedQueuedIds(prev, popped));
    if (!ids.size) return prev;
    const hit = prev.filter((m) => ids.has(m.id));
    for (const m of hit) ledgerRemove(sessionId, messageText(m));
    if (stopped) {
      const fresh = hit.filter((m) => !drafted.has(m.id));
      for (const m of fresh) drafted.add(m.id);
      if (fresh.length) {
        queueMicrotask(() => {
          void ptyClearInputLine(sessionId, "stop-draft", popped).catch((err) => console.warn("[stop-draft] clear failed", err));
          draftToBox(tabId, draftOfBubbles(fresh));
        });
      }
      return prev.filter((m) => !ids.has(m.id));
    }
    let next = prev;
    for (const m of hit) {
      useMessageDeliveryStore.getState().markUnsent(m.id, { afterQueue: true });
      next = releaseQueued(next, next.findIndex((x) => x.id === m.id), false);
    }
    return next;
  });
}

/**
 * T1875: the turn is over and a tray message still sits in CC's input line - it did not go in; it
 * leaves the tray for the T1855 unsent card. B147: mid-turn too, a send CC never queued gets ONE more
 * Enter (T1855); still there after STRANDED_ENTER_WAIT_MS, it leaves the same way. The shared clock
 * re-reads each second while the tray holds anything. B621: after his Stop there is no Enter - the words come back into the
 * box and Claude Code's input line is emptied.
 */
export function useTrayStranded({
  tabId,
  sessionId,
  messages,
  setMessages,
  tuiComposer,
  turnInProgress,
  trayHasQueued,
}: {
  tabId: string;
  sessionId: string | undefined;
  messages: RenderedMessage[];
  setMessages: Dispatch<SetStateAction<RenderedMessage[]>>;
  tuiComposer: string | null;
  turnInProgress: boolean;
  trayHasQueued: boolean;
}): void {
  // B600: after the turn too - the Enter sent then is judged STRANDED_ENTER_WAIT_MS later (the shared clock)
  const strandTick = useSharedNow(trayHasQueued);
  const midTurnEnterAtRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const sid = sessionId;
    const now = Date.now();
    const idx = strandedQueuedIndex(
      messages,
      tuiComposer,
      turnInProgress,
      sid ? { enqueued: (text) => ledgerHas(sid, text), now } : undefined,
    );
    if (idx < 0) return;
    const bubble = messages[idx]!;
    // B621: a message sent before his Stop is never pressed Enter on after it: while the turn still
    // reads as running, wait; once it is over, the words go back to the box and the line is emptied.
    // One sent after the Stop is his new send and keeps the rules below.
    const stopAt = sid ? interruptedAt(sid) : 0;
    if (sid && justStopped(stopAt, now) && bubble.timestamp <= stopAt) {
      if (turnInProgress) return;
      ledgerRemove(sid, messageText(bubble));
      void ptyClearInputLine(sid, "stop-draft", tuiComposer ?? messageText(bubble)).catch((err) =>
        console.warn("[stop-draft] clear failed", err),
      );
      setMessages((prev) => prev.filter((m) => m.id !== bubble.id));
      draftToBox(tabId, draftOfBubbles([bubble]));
      return;
    }
    // B600: a send whose Enter was lost as the turn ended (Claude Code never queued it) gets the
    // same ONE Enter once the turn is over; only words Claude Code had queued and handed back stay
    // unsent at once (his Esc must not be undone by an Enter).
    if (sid && strandedNeedsEnter(turnInProgress, ledgerHas(sid, messageText(bubble)))) {
      const enterAt = midTurnEnterAtRef.current.get(bubble.id);
      if (enterAt === undefined) {
        midTurnEnterAtRef.current.set(bubble.id, now);
        void ptyAutoWrite(sid, "\r", "stranded-enter").catch((err) => console.warn("[stranded-enter] failed", err));
        return;
      }
      if (now - enterAt < STRANDED_ENTER_WAIT_MS) return;
    }
    if (sid) ledgerRemove(sid, messageText(bubble));
    useMessageDeliveryStore.getState().markUnsent(bubble.id, { afterQueue: true });
    setMessages((prev) => releaseQueued(prev, prev.indexOf(bubble), false));
  }, [messages, tuiComposer, turnInProgress, sessionId, strandTick, setMessages, tabId]);
}
