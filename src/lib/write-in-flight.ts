// B902: the messages the backend still holds: a write waits there until Claude Code has drawn its prompt
// (up to 30 s) and until the message before it was taken. The tray cannot take such a message back: it
// removed the row only, and the message went out all the same (after an Edit, twice). Esc can (B877).

import { create } from "zustand";
import { MID_TURN_ENQUEUE_WAIT_MS } from "@/lib/mid-turn-queue";

export const useWritesInFlight = create<{ ids: Record<string, true> }>(() => ({ ids: {} }));

const drop = (msgId: string) =>
  useWritesInFlight.setState((s) => {
    const { [msgId]: _gone, ...ids } = s.ids;
    return { ids };
  });

/** `msgId` counts as in flight until its write failed, or until Claude Code had the time to say it queued it. */
export function trackWrite(msgId: string, write: Promise<void>): Promise<void> {
  useWritesInFlight.setState((s) => ({ ids: { ...s.ids, [msgId]: true } }));
  write.then(
    () => setTimeout(() => drop(msgId), MID_TURN_ENQUEUE_WAIT_MS),
    () => drop(msgId),
  );
  return write;
}
