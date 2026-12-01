// T1825: the stranded send (T1813, T1855) - a message the session never confirmed whose text is
// still in claude's input line gets one more Enter, then is marked unsent and the turn it armed
// ends. Moved out of StreamView.tsx unchanged; returns whether an unsent message sits in the input.

import { useEffect, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { Tab } from "@/stores/tabsStore";
import { useMessageDeliveryStore } from "@/stores/messageDeliveryStore";
import { composerHoldsBubble, findStrandedBubble, STRANDED_ENTER_WAIT_MS, strandedStep } from "@/lib/stranded-send";
import { ptyAutoWrite } from "@/lib/pty-auto-write";
import { endedBy, turnSignal } from "./pane-machine";

export interface UseStrandedSendArgs {
  tab: Tab;
  tuiComposer: string | null;
  setStuckTurn: Dispatch<SetStateAction<boolean>>;
}

export function useStrandedSend({
  tab,
  tuiComposer,
  setStuckTurn,
}: UseStrandedSendArgs): boolean {
  // T1813 (owner s848 23:44): a message the session never confirmed whose text is still in
  // claude's input line was NOT sent. The bubble says so and the turn this send armed ends - no
  // spinner, no "running a long time" banner for a turn that never started. A turn Claude Code's
  // own status line armed (the machine's parserArmed) is real and is left alone.
  const strandedSessionId = tab.session?.session_id;
  const strandedBubbleId = useMessageDeliveryStore((st) =>
    strandedSessionId
      ? findStrandedBubble(
          Object.entries(st.byBubble).map(([bubbleId, e]) => ({ bubbleId, ...e })),
          strandedSessionId,
          tuiComposer,
        )
      : null,
  );
  // T1855 (owner s850 20:56, a message with an image): the first sighting of a stranded send gets
  // ONE more Enter - the input line now shows the whole message, so the Enter lands where the first
  // one (sent while Claude Code was still taking in the image) did not. Still stranded after
  // STRANDED_ENTER_WAIT_MS = unsent, and the turn the send armed ends.
  const strandedRetriedRef = useRef<Set<string>>(new Set());
  const tuiComposerRef = useRef<string | null>(null);
  tuiComposerRef.current = tuiComposer;
  useEffect(() => {
    if (!strandedBubbleId) return;
    const markUnsent = (bubbleId: string) => {
      useMessageDeliveryStore.getState().markUnsent(bubbleId);
      // only a turn the send armed ends (the transport's, not one the screen opened)
      if (endedBy(turnSignal(tab.tabId, { kind: "externalEnd", how: "stranded", now: Date.now() }))) setStuckTurn(false);
    };
    const retried = strandedRetriedRef.current;
    if (strandedStep(retried.has(strandedBubbleId)) === "unsent" || !strandedSessionId) {
      markUnsent(strandedBubbleId);
      return;
    }
    retried.add(strandedBubbleId);
    const bubbleId = strandedBubbleId;
    const sessionId = strandedSessionId;
    void ptyAutoWrite(sessionId, "\r", "stranded-enter").catch((err) =>
      console.warn("[stranded-enter] failed", err),
    );
    const timer = window.setTimeout(() => {
      const still = findStrandedBubble(
        Object.entries(useMessageDeliveryStore.getState().byBubble).map(([id, e]) => ({ bubbleId: id, ...e })),
        sessionId,
        tuiComposerRef.current,
      );
      if (still === bubbleId) markUnsent(bubbleId);
    }, STRANDED_ENTER_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [strandedBubbleId, strandedSessionId, setStuckTurn, tab.tabId]);
  const unsentInInput = useMessageDeliveryStore((st) =>
    strandedSessionId
      ? Object.values(st.byBubble).some(
          (e) =>
            e.sessionId === strandedSessionId &&
            e.state === "unsent" &&
            composerHoldsBubble(e.text, tuiComposer, e.attachments),
        )
      : false,
  );
  return unsentInInput;
}
