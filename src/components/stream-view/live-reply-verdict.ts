// T1764 / B492 / B587 / B604 / B364 / B365: whether the reply mirrored from Claude Code's screen is
// shown - pure, from the conversation and what the screen gave. Moved out of use-live-reply.ts (the hook
// memoizes each part per conversation) so the scenario replays (B626) decide with the same code.

import type { RenderedMessage } from "@/lib/claude-session";
import {
  replyAnchorIsTurn,
  replyInRecentTranscript,
  replyIsTurnText,
  replyLandedInTranscript,
  turnTextKey,
  type ReplyAnchor,
} from "@/lib/pty-reply";
import { messageText } from "@/lib/mid-turn-queue";
import { CC_NOTICE_PREFIX } from "./handle-system-event";
import { SEND_USER_FILE, sentFiles } from "@/lib/sent-files";

const passedOver = (m: RenderedMessage) => m.midTurn === "queued" || m.midTurn === "dequeued" || m.midTurn === "inserted";

/** B604: the current turn's messages - the newest one that opened a turn and every one sent after
 *  it (queued, taken, absorbed) - the only ones whose echo may stand above a mirrored reply. */
export function turnTextsOf(messages: readonly RenderedMessage[]): string[] {
  const out: string[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "user") continue;
    out.push(messageText(m));
    if (passedOver(m)) continue;
    break;
  }
  return out;
}

/** B492: the newest few assistant texts, for a reply found above a Monitor event row. */
export function recentAssistantTextsOf(messages: readonly RenderedMessage[]): string[] {
  const out: string[] = [];
  for (let i = messages.length - 1; i >= 0 && out.length < 3; i--) {
    const m = messages[i]!;
    if (m.role !== "assistant") continue;
    for (let b = m.contentBlocks.length - 1; b >= 0 && out.length < 3; b--) {
      const block = m.contentBlocks[b]!;
      if (block.type === "text" && block.text.trim()) out.push(block.text);
    }
  }
  return out;
}

/** B587: the assistant texts of the CURRENT turn, keyed once (the live row is compared on every
 *  screen frame). The turn starts at his newest row; a bubble still waiting in Claude Code's queue,
 *  taken but not yet written, or absorbed INTO the running turn is not a boundary. */
export function turnAssistantKeysOf(messages: readonly RenderedMessage[]): Set<string> {
  const out = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "user") {
      if (passedOver(m)) continue;
      break;
    }
    if (m.role !== "assistant") continue;
    for (const block of m.contentBlocks) if (block.type === "text" && block.text.trim()) out.add(turnTextKey(block.text));
  }
  return out;
}

/** The newest assistant prose in the RENDERED transcript - the thing the fragment is replaced by. */
export function lastAssistantTextOf(messages: readonly RenderedMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "assistant") continue;
    for (let b = m.contentBlocks.length - 1; b >= 0; b--) {
      const block = m.contentBlocks[b]!;
      if (block.type === "text" && block.text.trim()) return block.text;
      // B365: a sent file's caption is the reply text its streaming fragment showed
      if (block.type === "tool_use" && block.toolName === SEND_USER_FILE) {
        const caption = sentFiles(block.input).caption;
        if (caption) return caption;
      }
    }
  }
  return null;
}

/** B364 (report 2026-10-23-1550): Claude Code paints its informational notices with the reply bullet,
 *  so the screen mirror read one as reply text; the newest notice counts as landed. */
export function lastNoticeTextOf(messages: readonly RenderedMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "user") return null;
    if (m.role !== "system") continue;
    const block = m.contentBlocks.find((b) => b.type === "system");
    const text = block && block.type === "system" ? block.text : "";
    if (text.startsWith(CC_NOTICE_PREFIX)) return text.slice(CC_NOTICE_PREFIX.length);
  }
  return null;
}

export interface LiveReplyFacts {
  turnTexts: readonly string[];
  recentAssistantTexts: readonly string[];
  turnAssistantKeys: ReadonlySet<string>;
  lastAssistantText: string | null;
  lastNoticeText: string | null;
}

export function liveReplyFacts(messages: readonly RenderedMessage[]): LiveReplyFacts {
  return {
    turnTexts: turnTextsOf(messages),
    recentAssistantTexts: recentAssistantTextsOf(messages),
    turnAssistantKeys: turnAssistantKeysOf(messages),
    lastAssistantText: lastAssistantTextOf(messages),
    lastNoticeText: lastNoticeTextOf(messages),
  };
}

/** T1764: mirror the screen ONLY while the block is in flight - a turn is open, the terminal is
 *  printing something, the transcript does not carry it yet, and (B604) it is this turn's.
 *  `anchor` undefined = the text came through the e2e seam, which has no screen. */
export function liveReplyShown(
  f: LiveReplyFacts,
  s: { inProgress: boolean; liveReply: string | null; aboveEvent: boolean; anchor: ReplyAnchor | undefined },
): boolean {
  return (
    s.inProgress &&
    s.liveReply !== null &&
    !replyLandedInTranscript(s.liveReply, f.lastAssistantText) &&
    !replyLandedInTranscript(s.liveReply, f.lastNoticeText) &&
    !replyIsTurnText(s.liveReply, f.turnAssistantKeys) &&
    !(s.aboveEvent && replyInRecentTranscript(s.liveReply, f.recentAssistantTexts)) &&
    (s.anchor === undefined || replyAnchorIsTurn(s.anchor, f.turnTexts))
  );
}
