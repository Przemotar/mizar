// T302b: the launcher's held messages go out one per turn when the pane turns ready (moved out of
// PaneShell.tsx unchanged); B621: a held slash command goes through the composer's send path.

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { Tab } from "@/stores/tabsStore";
import { useQueueStore } from "@/stores/queueStore";
import { sendThroughComposer } from "@/lib/composer-send";
import { sendOrReattach } from "@/lib/lost-terminal";
import { slashWaitsForTurnEnd } from "@/lib/send-mode";
import { stoppedToBox } from "@/lib/stop-draft";
import { turnSignal } from "@/components/stream-view/pane-machine";

export function useHeldDrain({
  tab,
  paneState,
  menuOpen,
  resultsOwed,
  setOrphanedQueue,
}: {
  tab: Tab;
  paneState: string;
  menuOpen: boolean;
  resultsOwed: number;
  setOrphanedQueue: Dispatch<SetStateAction<string[]>>;
}): void {
  // B621: a command Mizar answered itself leaves the pane ready - nothing else would wake the drain
  const [kick, setKick] = useState(0);
  // B811 (report 2026-12-03-1133: a message taken back from another window's session sat as "Held ·
  // sends by itself once the session has started" for the whole of a 36 min turn, then was lost when
  // the app closed): a message carried into a pane that attaches to a RUNNING session (a take-back, a
  // restore) goes once the pane holds it, mid-turn too - Claude Code takes a message mid-turn and
  // queues it itself, as the composer's own mid-turn send does. A new session's start-up wait, a
  // message held for the turn's end and a slash command still wait for ready: "busy" is any recent
  // output, a booting Claude Code's too (send-check S5 caught a first message sent into the boot).
  const headStartOnly = useQueueStore((s) => {
    const head = s.byTab[tab.tabId]?.[0];
    return !!head?.waitsForStart && !!head.afterAttach && !slashWaitsForTurnEnd(head.text);
  });
  useEffect(() => {
    const midTurn = paneState === "busy" && headStartOnly;
    if (paneState !== "ready" && !midTurn) return;
    if (resultsOwed > 0 && !midTurn) return;
    // s813: NEVER drain into a pane showing a TUI menu (the CR would answer it; the resume dialog
    // once became /compact). menuOpen is reactive, so held messages send once it clears.
    if (menuOpen) return;
    const sessionId = tab.session?.session_id;
    if (!sessionId) return;
    // T1419 #20: the queue is keyed by tabId and survives a session restart, so yesterday's line
    // fired into a new TUI (the ghost "C"). Items composed for another session are dropped here and
    // shown, never swallowed.
    const orphaned = useQueueStore.getState().dropForeign(tab.tabId, sessionId);
    if (orphaned.length > 0) {
      setOrphanedQueue((prev) => [...prev, ...orphaned.map((q) => q.text)]);
    }
    const queue = useQueueStore.getState().byTab[tab.tabId] ?? [];
    if (queue.length === 0) return;
    // 200 ms lets the ready badge render first. shift() is INSIDE the timeout, so an item leaves the
    // queue only when sent (s545 lost-prompt).
    const t = window.setTimeout(() => {
      const head = useQueueStore.getState().shift(tab.tabId);
      if (!head) return;
      // B621: a held slash command goes through the composer's own send path (Mizar's handling of
      // it runs, its bubble is drawn there); with no composer mounted it is written as before.
      if (slashWaitsForTurnEnd(head.text) && sendThroughComposer(tab.tabId, head, () => setKick((n) => n + 1))) return;
      window.dispatchEvent(
        // s836 point O: the item's own echo id - a redelivery, not a new message.
        new CustomEvent("lc-local-user-msg", {
          detail: {
            sessionId,
            text: head.text,
            msgId: head.echoId ?? head.id,
            // s837 point 25: the bubble shows what he typed, never the attachment path.
            attachmentPaths: head.attachmentPaths ?? [],
          },
        }),
      );
      // E3: a lost terminal re-attaches the pane and the message goes from the new pane's tray.
      sendOrReattach(tab.tabId, sessionId, head, (err) => {
        // s813: on another failed write the words go BACK to the queue head and the failure reaches
        // the SCREEN (the bubble already looks sent).
        console.warn("[auto-send queue] writeSession failed", err);
        if (stoppedToBox(tab.tabId, sessionId, head, err)) return; // B877
        useQueueStore.getState().unshift(tab.tabId, head);
        window.dispatchEvent(
          new CustomEvent("lc-system-msg", {
            detail: {
              sessionId,
              // s836 point A: the backend's own words (a booting TUI vs a dead PTY).
              text:
                "⚠ Queued message NOT delivered — it is back in the queue and will retry when the session is ready. " +
                `Reason: ${String(err)} — message: ` +
                `"${head.text.length > 80 ? head.text.slice(0, 80) + "…" : head.text}"`,
            },
          }),
        );
      });
      turnSignal(tab.tabId, { kind: "userInput", now: Date.now(), midTurn });
    }, 200);
    return () => window.clearTimeout(t);
  }, [paneState, menuOpen, resultsOwed, tab.session?.session_id, tab.tabId, kick, setOrphanedQueue, headStartOnly]);
}
