// B215: after an Esc, watch Claude Code's input line; when the rewound message comes back into it,
// the turn is over, the text goes to the launcher's box and Claude Code's line is emptied, so the
// next send goes in once (see lib/interrupt-restore.ts for the measured behaviour).

import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { RenderedMessage } from "@/lib/claude-session";
import { composerContent, type PtyStatus } from "@/lib/pty-activity";
import { readScreen } from "@/lib/pty-screen-registry";
import { ptyClearInputLine } from "@/lib/pty-auto-write";
import { messageText } from "@/lib/mid-turn-queue";
import {
  INTERRUPT_RESTORE_WINDOW_MS,
  INTERRUPT_RESTORED_TEXT,
  lastLocalSend,
  repliedAfter,
  restoredAfterInterrupt,
  rewindProven,
  withdrawRewoundSend,
} from "@/lib/interrupt-restore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { flushStreamRecordsFor } from "./stream-record-batch";
import { turnSignal } from "./pane-machine";

const POLL_MS = 150;

interface Args {
  tabId: string;
  sessionId: string | null | undefined;
  messages: RenderedMessage[];
  setMessages: Dispatch<SetStateAction<RenderedMessage[]>>;
  appendSystemMsg: (text: string) => void;
  setPtyActivity: Dispatch<SetStateAction<PtyStatus | null>>;
  setStuckTurn: (v: boolean) => void;
}

export function useInterruptRestore(a: Args): void {
  const latest = useRef(a);
  latest.current = a;
  useEffect(() => {
    const { sessionId, tabId } = latest.current;
    if (!sessionId) return;
    let timer: number | null = null;
    const stop = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };
    const onInterrupt = (e: Event) => {
      if ((e as CustomEvent<{ sessionId: string }>).detail?.sessionId !== sessionId) return;
      const sent = lastLocalSend(latest.current.messages);
      if (!sent) return;
      const sentText = messageText(sent);
      const escAt = Date.now();
      // a message sent into a running turn waits its turn: the sign was for the one before it
      const takenAt = sent.midTurn ? undefined : usePaneActivityStore.getState().byTab[tabId]?.sendTakenAt;
      const until = escAt + INTERRUPT_RESTORE_WINDOW_MS;
      let sawEmptyAfterEsc = false;
      stop();
      timer = window.setInterval(() => {
        if (Date.now() > until) return stop();
        // B373: a record still waiting for its frame (a reply) is applied first, and this tick waits
        // for the next one, which reads it committed in `messages` (a reply means no rewind)
        if (flushStreamRecordsFor(sessionId) > 0) return;
        const screen = readScreen(sessionId);
        if (!screen) return;
        const { typed, cut } = composerContent(screen.lines, screen.dimRows);
        if (!typed || !typed.trim()) sawEmptyAfterEsc = true;
        const back = restoredAfterInterrupt(typed, sentText, cut);
        if (!back) return;
        // B621: the tray's Stop rule already put this message back into the box (use-stop-draft.ts)
        if (!latest.current.messages.some((m) => m.id === sent.id)) return stop();
        // B250 B6: our own text waiting for its Enter is not a rewind; a reply means no rewind at all.
        const replied = repliedAfter(latest.current.messages, sent.id);
        if (replied) return stop();
        if (!rewindProven({ sentAt: sent.timestamp, escAt, sawEmptyAfterEsc, replied, takenAt })) return;
        stop();
        const cur = latest.current;
        turnSignal(tabId, { kind: "externalEnd", how: "rewound", now: Date.now() });
        cur.setPtyActivity(null);
        cur.setStuckTurn(false);
        void ptyClearInputLine(sessionId, "interrupt-to-input", back).catch((err) =>
          console.warn("[interrupt] clearing Claude Code's input line failed", err),
        );
        cur.setMessages((prev) => withdrawRewoundSend(prev, sent.id));
        cur.appendSystemMsg(INTERRUPT_RESTORED_TEXT);
        window.dispatchEvent(new CustomEvent("lc-insert-prompt", { detail: { name: "interrupted", content: back, tabId } }));
      }, POLL_MS);
    };
    window.addEventListener("lc-interrupt-sent", onInterrupt);
    return () => {
      stop();
      window.removeEventListener("lc-interrupt-sent", onInterrupt);
    };
  }, [a.sessionId, a.tabId]);
}
