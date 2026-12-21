// B621 (T3's model, the plan he agreed to 2026-11-24): a message Claude Code never read before his
// Stop comes back into the box as a draft; nothing of his is sent after he said stop.
//
// MEASURED on 2.1.332 (a probe 2026-11-26, a background session + attach, Mizar's shape): Esc during
// a running tool with a message queued behind it ends in one of two shapes.
//   (1) the queue becomes the next turn at once (`dequeue`, his row) and the model answers it: read,
//       nothing comes back.
//   (2) the queued message is absorbed into the stopped tool's result (`remove` absorbed_mid_turn, a
//       `queued_command` attachment) and the request carrying it is stopped too: in the transcript,
//       never answered.
// Shape 2's message, a queue Claude Code hands back into its input line (`popAll`, measured on
// 2.1.296), a send whose Enter never landed, and Mizar's own held messages go back into the box,
// their files with them.

import type { RenderedMessage } from "@/lib/claude-session";
import { messageText } from "@/lib/mid-turn-queue";
import { isTaskNotificationText } from "@/lib/task-notification";
import { turnSignal } from "@/components/stream-view/pane-machine";
import { useAttachmentsStore } from "@/stores/attachmentsStore";

/** How long after his Stop what Claude Code hands back (popAll, a stranded send) still counts as his
 *  stopped words: both arrive within a second or two of the Esc. */
const STOP_DRAFT_WINDOW_MS = 15_000;

/** How long after the turn's end its last records may still land (a reply streaming as he pressed
 *  Stop) before a message is judged unread. */
export const UNREAD_SETTLE_MS = 1500;

/** The note under a message that went into the turn but was never answered. English UI. */
export const UNREAD_AT_STOP_NOTE = "inserted during the turn · not read before you stopped it - back in the box";

/** His Stop went out during the turn that began at `turnStartedAt`. */
export function stoppedTurn(interruptAt: number, turnStartedAt: number): boolean {
  return interruptAt > 0 && turnStartedAt > 0 && interruptAt >= turnStartedAt;
}

/** His Stop went out a moment ago. */
export function justStopped(interruptAt: number, now: number): boolean {
  return interruptAt > 0 && now - interruptAt <= STOP_DRAFT_WINDOW_MS;
}

/** His messages that went into the turn begun at `since` (shape 2) with nothing from the model after
 *  them: the model never read them. A subagent's report is not his to resend. */
export function unreadAtStop(messages: RenderedMessage[], since: number): RenderedMessage[] {
  const out: RenderedMessage[] = [];
  let answered = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "assistant") answered = true;
    if (answered || m.role !== "user" || m.midTurn !== "inserted" || m.unreadAtStop) continue;
    if (m.timestamp < since || isTaskNotificationText(messageText(m))) continue;
    out.unshift(m);
  }
  return out;
}

/** B877: the backend's word for a message he stopped before it was written (write.rs STOPPED_BEFORE_SENT). */
export const stoppedBeforeSent = (err: unknown): boolean => String(err).includes("stopped before it was sent");

/** B877: a waiting message (held, or Send now in the tray) he stopped before it was written goes into the
 *  box with its bubble marked - back in the queue it would go out again. True = done here. */
export function stoppedToBox(tabId: string, sessionId: string, item: { id: string; text: string; echoId?: string; attachmentPaths?: string[] }, err: unknown): boolean {
  if (!stoppedBeforeSent(err)) return false;
  const msgId = item.echoId ?? item.id;
  turnSignal(tabId, { kind: "sendFailed", now: Date.now(), msgId });
  draftToBox(tabId, { text: item.text, attachmentPaths: item.attachmentPaths ?? [] }, "refused-send");
  window.dispatchEvent(new CustomEvent("lc-local-send-failed", { detail: { sessionId, error: String(err), msgId } }));
  return true;
}

/** The words of a payload whose last line is its attached paths (the send appends them). */
function wordsOf(text: string, paths: string[] = []): string {
  if (paths.length === 0) return text.trim();
  const line = paths.join(" ");
  const t = text.trim();
  if (t === line) return "";
  return t.endsWith(`\n\n${line}`) ? t.slice(0, -line.length - 2).trim() : t;
}

export interface Draft {
  text: string;
  attachmentPaths: string[];
}

/** One draft from several messages, oldest first: their words a blank line apart, their files once. */
export function draftOf(items: { text: string; attachmentPaths?: string[] }[]): Draft {
  const words = items.map((i) => wordsOf(i.text, i.attachmentPaths)).filter(Boolean);
  const paths = [...new Set(items.flatMap((i) => i.attachmentPaths ?? []))];
  return { text: words.join("\n\n"), attachmentPaths: paths };
}

/** The draft into the pane's box: its words (merged with what he is typing) and its files. `name`
 *  says who hands it back (each is a give-back the box does not double: use-composer-effects). */
export function draftToBox(tabId: string, draft: Draft, name = "stop-draft"): void {
  if (draft.text) window.dispatchEvent(new CustomEvent("lc-insert-prompt", { detail: { name, content: draft.text, tabId } }));
  if (draft.attachmentPaths.length > 0) useAttachmentsStore.getState().add(tabId, draft.attachmentPaths, { restored: true });
}
