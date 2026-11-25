// T1748 (s832) — the user's MID-TURN messages.
//
// MEASURED on the s832 transcript (CC 2.1.270): when he types while the agent is working, Claude
// Code writes NO `user` record. It writes
//
//   {"type":"queue-operation","operation":"enqueue","content":"…","timestamp":"…","sessionId":"…"}
//
// and later glues a duplicate onto the next tool result as a `queued_command` attachment. 39
// enqueues that day; 13 of his own messages had no bubble anywhere in the launcher, so reading the
// pane back gave a false record of what he had asked for.
//
// The enqueue record is the one that carries the text AND the moment he sent it. The attachment
// copy is on the known-dropped list precisely because it is a copy.

import { normalizeUserEchoText } from "@/lib/message-reducers";

export interface QueuedUserMessage {
  text: string;
  /** epoch ms from the record's ISO timestamp; null when it carried none (never rendered as now). */
  timestamp: number | null;
}

/** The badge a queued bubble wears — English, like the rest of the UI. */
export const MID_TURN_LABEL = "sent mid-turn";

/**
 * Parse a `queue-operation` record. Returns null for anything but an `enqueue` with content:
 * `dequeue` is the queued message being SENT (its own user row renders it) and `remove` is a
 * message withdrawn before it was ever said, which must not appear as something he told the agent.
 */
export function parseQueuedMessage(event: unknown): QueuedUserMessage | null {
  if (!event || typeof event !== "object") return null;
  const e = event as { type?: unknown; operation?: unknown; content?: unknown; timestamp?: unknown };
  if (e.type !== "queue-operation" || e.operation !== "enqueue") return null;
  if (typeof e.content !== "string" || !e.content.trim()) return null;
  let timestamp: number | null = null;
  if (typeof e.timestamp === "string") {
    const parsed = Date.parse(e.timestamp);
    timestamp = Number.isNaN(parsed) ? null : parsed;
  }
  return { text: e.content, timestamp };
}

/**
 * s836 point 6 (owner decision + screenshot) — a mid-turn message renders ONCE.
 *
 * He saw the same sentence twice: an optimistic bubble from the composer (or an earlier enqueue)
 * and a second, full-width "SENT MID-TURN" block from Claude Code's `queue-operation` record. His
 * decision: one ordinary user bubble with a small badge, never a second copy.
 *
 * Same text, sent within this window of an existing bubble = the same message. The window is wide
 * enough to cover the gap between the composer's optimistic paint and CC's record, and far too
 * narrow to swallow a deliberate repeat minutes later.
 */
export const MID_TURN_DEDUP_MS = 120_000;

/**
 * The index of the bubble this enqueue record repeats, or -1.
 *
 * s837 point 25 (owner, 08:48): a mid-turn message WITH A PASTED IMAGE rendered twice. MEASURED on
 * the transcript, the two sides never matched char-for-char — Claude Code rewrites the attachment
 * into its own marker at the FRONT of the text, while the launcher's bubble carries the path the
 * composer sent:
 *   bubble : "And in the meantime…\n\n/var/folders/…/claude-launcher-images/clipboard-….png"
 *   enqueue: "[Image #13]And in the meantime…"
 * A plain whitespace compare (what this used to do) called them different messages. The reducer's
 * own normalizer already knows both shapes, so the two dedup paths now use the same one.
 */
export function findDuplicateQueuedMessage(
  existing: Array<{ text: string; timestamp: number }>,
  candidate: { text: string; timestamp: number },
): number {
  const needle = normalizeUserEchoText(candidate.text);
  if (!needle) return -1;
  return existing.findIndex(
    (m) =>
      normalizeUserEchoText(m.text) === needle &&
      Math.abs(m.timestamp - candidate.timestamp) <= MID_TURN_DEDUP_MS,
  );
}

export function isDuplicateQueuedMessage(
  existing: Array<{ text: string; timestamp: number }>,
  candidate: { text: string; timestamp: number },
): boolean {
  return findDuplicateQueuedMessage(existing, candidate) >= 0;
}
