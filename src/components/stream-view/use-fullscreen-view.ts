// B250 B7 / B8 (QA run 2026-10-19, CC 2.1.303) - a full-screen slash view the launcher sent
// (`/plugin`, `/usage`, `/cost`), from the send to the view closing. The rules live in
// `fullScreenReduce` (src/lib/slash-fullscreen.ts); this hook feeds it the three things the pane
// knows - the composer sent one, a card is up or gone, Esc was pressed in this pane - and sends
// Claude Code's own Esc for that last one.

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  fullScreenReduce,
  FULLSCREEN_OPEN_TIMEOUT_MS,
  FULLSCREEN_SENT_EVENT,
  type FullScreenEvent,
  type FullScreenView,
} from "@/lib/slash-fullscreen";
import { escapeInterruptsPane } from "@/lib/interrupt-target";
import { ptyAutoWrite } from "@/lib/pty-auto-write";

export function useFullScreenView({
  sessionId,
  cardUp,
  containerRef,
  isActiveRef,
}: {
  sessionId: string | undefined;
  /** a card for a CC-owned screen (plugin / usage / feedback) is on screen */
  cardUp: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
  isActiveRef: RefObject<boolean>;
}) {
  const [view, setView] = useState<FullScreenView | null>(null);
  // Read by the PTY status callback and the key listener, which outlive a render.
  const viewRef = useRef<FullScreenView | null>(null);
  const dispatch = useCallback((e: FullScreenEvent) => {
    viewRef.current = fullScreenReduce(viewRef.current, e);
    setView(viewRef.current);
  }, []);

  useEffect(() => {
    const onSent = (ev: Event) => {
      const d = (ev as CustomEvent<{ sessionId?: string; name?: string }>).detail;
      if (!sessionId || d?.sessionId !== sessionId || !d.name) return;
      dispatch({ kind: "sent", name: d.name, at: Date.now() });
    };
    window.addEventListener(FULLSCREEN_SENT_EVENT, onSent);
    return () => window.removeEventListener(FULLSCREEN_SENT_EVENT, onSent);
  }, [sessionId, dispatch]);

  useEffect(() => {
    dispatch({ kind: "card", up: cardUp, at: Date.now() });
  }, [cardUp, dispatch]);

  // A view whose card never came stops being waited for (the pane is not held forever).
  useEffect(() => {
    if (view?.phase !== "opening") return;
    const t = window.setTimeout(
      () => dispatch({ kind: "tick", at: Date.now() }),
      FULLSCREEN_OPEN_TIMEOUT_MS - (Date.now() - view.since) + 50,
    );
    return () => window.clearTimeout(t);
  }, [view, dispatch]);

  // Esc in this pane while a view is opening or open: Claude Code's own Esc for the view. Capture
  // phase, so it runs before the interrupt listener (which skips an Esc already consumed). The
  // card's own Esc (focus inside the card) is the card's.
  useEffect(() => {
    if (!sessionId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !viewRef.current) return;
      if (e.target instanceof Element && e.target.closest(".lc-auq")) return;
      const paneRoot = containerRef.current?.closest(".lc-pane") ?? containerRef.current;
      if (!escapeInterruptsPane(e, paneRoot, isActiveRef.current)) return;
      e.preventDefault();
      dispatch({ kind: "esc" });
      void ptyAutoWrite(sessionId, "\x1b", "fullscreen-view-esc").catch((err) =>
        console.warn("full-screen view Esc failed:", err),
      );
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [sessionId, dispatch, containerRef, isActiveRef]);

  return { fullScreenView: view, fullScreenViewRef: viewRef };
}
