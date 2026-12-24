// T1762 (card L21) — WHAT THE LAUNCHER MAY CLAIM ABOUT A MESSAGE IT SENT.
//
// The scar (owner, s842 obs 22): the composer painted a bubble the instant the write to the PTY
// returned, and "the write returned" means the bytes reached a terminal - not that Claude Code has
// the message. For 145 s his pane looked exactly the way a delivered message looks, while every
// send was being refused. An inference that wears the costume of a fact is the defect this card
// removes.
//
// So the only three states the UI may report (`docs/send-and-queue-semantics.md`):
//
//   queued locally  the launcher is holding it     (the `-p` queue, or the waiting room)
//   delivered       the transport's own record of the message came back
//   unknown         it was written, and nothing has confirmed it yet
//
// This store owns the third one. A bubble starts SILENT (no chip), because the normal case is
// confirmed in well under a second and a badge that flashes on every message is noise; when the
// grace period passes with no confirmation, it becomes `unknown` and says so.

import { create } from "zustand";

/** How long a message may be unconfirmed before the UI says so. */
export const DELIVERY_GRACE_MS = 2500;

/** `unsent` (T1813): unconfirmed AND its text is still sitting in claude's own input line - the
 *  one case where the launcher knows the message was not submitted. */
export type DeliveryState = "pending" | "unknown" | "delivered" | "unsent" | "blocked" | "unknown-command" | "refused";

interface Entry {
  state: DeliveryState;
  /** The text as painted, normalised, used to match the transport's own record. */
  text: string;
  /** B48: the text exactly as written, to hand back to the input box. */
  raw?: string;
  /** B75: how many attachments rode with the text (an image sent alone has an empty `text`). */
  attachments?: number;
  sessionId: string;
  at: number;
}

interface DeliveryStore {
  byBubble: Record<string, Entry>;
  /** A bubble was painted for text written to a transport. */
  note: (sessionId: string, bubbleId: string, text: string, attachments?: number) => void;
  /** The transport's own record for this text came back. */
  confirm: (sessionId: string, text: string) => void;
  /** The grace period passed with no confirmation. */
  ageOut: (bubbleId: string) => void;
  /** T1813: the unconfirmed text was seen still sitting in claude's input line.
   *  T1875: `afterQueue` - a message Claude Code had QUEUED (its enqueue record confirmed it) that
   *  sits in its input line once the turn is over did not go in either. */
  markUnsent: (bubbleId: string, opts?: { afterQueue?: boolean }) => void;
  /** B250 B14: the launcher's own write was refused (nothing reached Claude Code). */
  markRefused: (bubbleId: string) => void;
  /** B24: a UserPromptSubmit hook refused the prompt - every unconfirmed bubble of the session was
   *  not received (Claude Code writes no record of the prompt itself, so the text cannot be matched). */
  markBlocked: (sessionId: string) => string[];
  /** B48: Claude Code answered `Unknown command: /<name>` - the unconfirmed bubbles of the session
   *  that start with `/<name>` were not sent. Returns their texts as written. */
  markUnknownCommand: (sessionId: string, name: string) => string[];
  /** What the UI may say about this bubble (`null` = say nothing). */
  stateOf: (bubbleId: string) => DeliveryState | null;
  clearSession: (sessionId: string) => void;
}

/** Same normalisation the echo matcher uses: trim, and ignore trailing whitespace differences.
 *  A trailing backslash is dropped too (T1813): Claude Code removes it when it reads backslash +
 *  Enter as a newline, so a resent message comes back without it. */
function key(text: string): string {
  return text.trim().replace(/\s+/g, " ").replace(/\\+$/, "").trim();
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useMessageDeliveryStore = create<DeliveryStore>((set, get) => ({
  byBubble: {},
  note: (sessionId, bubbleId, text, attachments = 0) => {
    set((s) => ({
      byBubble: {
        ...s.byBubble,
        [bubbleId]: { state: "pending", text: key(text), raw: text, attachments, sessionId, at: Date.now() },
      },
    }));
    const existing = timers.get(bubbleId);
    if (existing) clearTimeout(existing);
    timers.set(
      bubbleId,
      setTimeout(() => {
        timers.delete(bubbleId);
        get().ageOut(bubbleId);
      }, DELIVERY_GRACE_MS),
    );
  },
  confirm: (sessionId, text) => {
    const needle = key(text);
    set((s) => {
      let changed = false;
      const next = { ...s.byBubble };
      for (const [id, e] of Object.entries(s.byBubble)) {
        if (e.sessionId !== sessionId || e.state === "delivered") continue;
        // A confirmation matches the bubble whose text it carries; the transport may add nothing
        // else, so equality on the normalised text is the whole rule.
        if (e.text === needle || needle.includes(e.text)) {
          next[id] = { ...e, state: "delivered" };
          changed = true;
        }
      }
      return changed ? { byBubble: next } : s;
    });
  },
  ageOut: (bubbleId) =>
    set((s) => {
      const e = s.byBubble[bubbleId];
      if (!e || e.state !== "pending") return s;
      return { byBubble: { ...s.byBubble, [bubbleId]: { ...e, state: "unknown" } } };
    }),
  markUnsent: (bubbleId, opts) =>
    set((s) => {
      const e = s.byBubble[bubbleId];
      if (!e || e.state === "unsent" || (e.state === "delivered" && !opts?.afterQueue)) return s;
      return { byBubble: { ...s.byBubble, [bubbleId]: { ...e, state: "unsent" } } };
    }),
  markRefused: (bubbleId) => {
    const t = timers.get(bubbleId);
    if (t) {
      clearTimeout(t);
      timers.delete(bubbleId);
    }
    set((s) => {
      const e = s.byBubble[bubbleId];
      if (!e || e.state === "delivered") return s;
      return { byBubble: { ...s.byBubble, [bubbleId]: { ...e, state: "refused" } } };
    });
  },
  markBlocked: (sessionId) => {
    const texts: string[] = [];
    set((s) => {
      const next = { ...s.byBubble };
      for (const [id, e] of Object.entries(s.byBubble)) {
        if (e.sessionId !== sessionId || (e.state !== "pending" && e.state !== "unknown")) continue;
        next[id] = { ...e, state: "blocked" };
        texts.push(e.raw ?? e.text);
        const t = timers.get(id);
        if (t) {
          clearTimeout(t);
          timers.delete(id);
        }
      }
      return texts.length ? { byBubble: next } : s;
    });
    return texts;
  },
  markUnknownCommand: (sessionId, name) => {
    const texts: string[] = [];
    const prefix = `/${name}`;
    set((s) => {
      const next = { ...s.byBubble };
      for (const [id, e] of Object.entries(s.byBubble)) {
        if (e.sessionId !== sessionId) continue;
        if (e.state !== "pending" && e.state !== "unknown" && e.state !== "unsent") continue;
        // The command word ends at the first space (or the text's end): `/Jak przeskakuje` is
        // `/Jak`, `/Jakub` is not.
        if (e.text !== prefix && !e.text.startsWith(`${prefix} `)) continue;
        next[id] = { ...e, state: "unknown-command" };
        texts.push(e.raw ?? e.text);
        const t = timers.get(id);
        if (t) {
          clearTimeout(t);
          timers.delete(id);
        }
      }
      return texts.length ? { byBubble: next } : s;
    });
    return texts;
  },
  stateOf: (bubbleId) => get().byBubble[bubbleId]?.state ?? null,
  clearSession: (sessionId) =>
    set((s) => {
      const next: Record<string, Entry> = {};
      for (const [id, e] of Object.entries(s.byBubble)) {
        if (e.sessionId !== sessionId) next[id] = e;
      }
      return { byBubble: next };
    }),
}));

/** Test seam: forget everything, including the pending timers. */
export function __resetDeliveryStoreForTests(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  useMessageDeliveryStore.setState({ byBubble: {} });
}
