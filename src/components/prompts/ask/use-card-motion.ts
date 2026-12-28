// How a card arrives and moves on: it takes the keys unless the user is writing, shows its top when it is taller than the
// conversation, and its next question slides in on the same nodes (a remount would take the focus with it).
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { EASE_OUT, MOTION_MOVE_MS } from "@/lib/motion";
import { useLiveChange } from "@/lib/use-live-change";

type Ref = RefObject<HTMLDivElement | null>;

/** Words of the user's own stand where the keys are: a card that comes up leaves both alone. */
function writing(el: Element | null): boolean {
  return (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && el.value.trim() !== "";
}

/** A key pressed this soon after a card took the keyboard from a field was meant for the field: it answers nothing. */
const STRAY_KEY_MS = 700;

/** When a key last went into the message box: a card that takes the message box's place in one step finds the keys nowhere. */
let typedAt = 0;
export const noteTyping = (): void => void (typedAt = Date.now());

/** Returns whether a key pressed now may answer. */
export function useCardArrival(card: Ref): () => boolean {
  const deafUntil = useRef(0);
  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const active = document.activeElement;
    const free = !active || active === document.body || (el.closest(".lc-pane")?.contains(active) ?? false);
    if (free && !writing(active)) {
      if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement || Date.now() - typedAt < STRAY_KEY_MS) deafUntil.current = Date.now() + STRAY_KEY_MS;
      el.focus({ preventScroll: true });
    }
    const view = el.closest(".lc-stream-view");
    el.scrollIntoView?.({ block: view && el.offsetHeight > view.clientHeight ? "start" : "nearest" });
  }, [card]);
  return () => Date.now() >= deafUntil.current;
}

/** Is the card taller than the conversation it stands in? Measured once per excerpt, at its full height. */
export function useTallerThanPane(card: Ref, preamble: string | null | undefined): boolean {
  const [taller, setTaller] = useState(false);
  useLayoutEffect(() => {
    const view = card.current?.closest("[data-testid='transcript']");
    setTaller(Boolean(preamble && card.current && view && view.clientHeight > 0 && card.current.offsetHeight > view.clientHeight));
  }, [card, preamble]);
  return taller;
}

/** The next question of several comes from the right, the one before from the left (180 ms); a card that is drawn on a
 *  later question plays nothing. Returns the direction while it plays. */
export function useQuestionTurn(tab: number, several: boolean, parts: Ref[]): "next" | "back" | undefined {
  const turn = useLiveChange(tab, (was, now) => several && was >= 0 && now >= 0 && was !== now);
  const [from, setFrom] = useState(tab);
  const [back, setBack] = useState(false);
  if (from !== tab) {
    setFrom(tab);
    setBack(from >= 0 && tab >= 0 && tab < from);
  }
  const dir = turn.live ? (back ? "back" : "next") : undefined;
  useLayoutEffect(() => {
    if (!dir) return;
    for (const p of parts) p.current?.animate?.([{ opacity: 0, transform: `translateX(${dir === "back" ? "-12px" : "12px"})` }, { opacity: 1, transform: "none" }], { duration: MOTION_MOVE_MS, easing: EASE_OUT });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per accepted change, on the nodes already there
  }, [turn.stamp, dir]);
  return dir;
}
