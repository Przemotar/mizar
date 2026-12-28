// B938: the words that stand in Claude Code's own input line without having been sent, per session. Nine
// repairs (B48 ... B891) each took one way they get there; the next message was refused while they stood,
// or typed after them. Now nothing waits for them: the backend empties the line before every message
// (`pty::empty_input_line_keys`), and right before it the words found there join the messages that wait.
import { create } from "zustand";
import { beforeEverySend, recentlySent } from "@/lib/ipc/sessions";
import { wholeOnScreen } from "@/lib/pty-auto-write";
import { composerHoldsBubble } from "@/lib/stranded-send";
import { park } from "@/lib/waiting-room";
import { useMessageDeliveryStore } from "./messageDeliveryStore";

export interface HeldLine {
  /** What the screen shows of it. */
  text: string;
  /** B891: more paragraphs stand under it. */
  cut: boolean;
}

interface HeldLineState {
  bySession: Record<string, HeldLine | undefined>;
  set: (sessionId: string, line: HeldLine | null) => void;
}

export const useHeldLineStore = create<HeldLineState>((set) => ({
  bySession: {},
  set: (sessionId, line) =>
    set((s) => {
      const was = s.bySession[sessionId];
      if (was?.text === line?.text && was?.cut === line?.cut) return s;
      const { [sessionId]: _was, ...rest } = s.bySession;
      return { bySession: line ? { ...rest, [sessionId]: line } : rest };
    }),
}));

/** The room of a session took a message from outside its message box. */
export const PARKED_EVENT = "lc-parked";

/** The whole words of a line the screen shows only in part (more paragraphs, a paste's or a picture's label):
 *  the message they were written as, its files' paths included. */
function wholeWords(sessionId: string, line: HeldLine): string {
  if (wholeOnScreen(line.text, line.cut)) return line.text;
  const written = recentlySent(sessionId);
  const onlyLabels = !line.text.replace(/\[[^\]]*\]/g, "").trim();
  return (onlyLabels ? written.at(-1) : [...written].reverse().find((t) => composerHoldsBubble(t, line.text))) ?? line.text;
}

/** Keeps the words of the line that is about to be emptied. */
export function keepHeldWords(sessionId: string): void {
  const line = useHeldLineStore.getState().bySession[sessionId];
  if (!line) return;
  useHeldLineStore.getState().set(sessionId, null);
  const deliveries = useMessageDeliveryStore.getState();
  const [bubbleId, sent] =
    Object.entries(deliveries.byBubble)
      .filter(([, e]) => e.sessionId === sessionId && e.state !== "delivered" && composerHoldsBubble(e.text, line.text, e.attachments))
      .sort(([, a], [, b]) => b.at - a.at)[0] ?? [];
  if (sent?.state === "pending") return; // its own Enter is on the way: it goes in before this one
  park(sessionId, wholeWords(sessionId, line));
  if (bubbleId) deliveries.markUnsent(bubbleId);
  window.dispatchEvent(new CustomEvent(PARKED_EVENT, { detail: { sessionId } }));
}

beforeEverySend(keepHeldWords);
