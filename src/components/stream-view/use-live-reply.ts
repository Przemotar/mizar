// T1825: the live reply (T1764) - the assistant text Claude Code is printing right now, mirrored
// from the terminal screen, and whether it is still in flight (not yet in the transcript). Moved
// out of StreamView.tsx unchanged.

import { useCallback, useMemo, useState } from "react";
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
import type { TurnState } from "./event-context";
import { CC_NOTICE_PREFIX } from "./handle-system-event";
import { SEND_USER_FILE, sentFiles } from "@/lib/sent-files";

export interface UseLiveReplyArgs {
  messages: RenderedMessage[];
  turnState: TurnState;
}

export function useLiveReply({ messages, turnState }: UseLiveReplyArgs) {
  /** T1764 (card L19) - the assistant text Claude Code is PRINTING right now, mirrored from the
   *  hidden terminal screen (`PtyLiveStatus`). It exists only between "the model started answering"
   *  and "the transcript row landed"; the row replaces it in the same bubble. */
  const [liveReply, setLiveReply] = useState<string | null>(null);
  /** B492: the screen's reply sits above a Monitor event row - it may be the last turn's, finished. */
  const [aboveEvent, setAboveEvent] = useState(false);
  /** B604: the row that opened the turn on the screen the reply came from. `undefined` only while the
   *  text came through the e2e seam (`lc-probe-live-reply`, setLiveReply), which has no screen. */
  const [anchor, setAnchor] = useState<ReplyAnchor | undefined>(undefined);
  const onScreenReply = useCallback((text: string | null, above?: boolean, opener?: ReplyAnchor) => {
    setLiveReply(text);
    setAboveEvent(above === true);
    setAnchor(opener ?? null);
  }, []);
  /** B604: the current turn's messages - the newest one that opened a turn and every one sent after
   *  it (queued, taken, absorbed) - the only ones whose echo may stand above a mirrored reply. */
  const turnTexts = useMemo(() => {
    const out: string[] = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.role !== "user") continue;
      out.push(messageText(m));
      if (m.midTurn === "queued" || m.midTurn === "dequeued" || m.midTurn === "inserted") continue;
      break;
    }
    return out;
  }, [messages]);
  /** B492: the newest few assistant texts, for a reply found above a Monitor event row. */
  const recentAssistantTexts = useMemo(() => {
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
  }, [messages]);
  /** B587: the assistant texts of the CURRENT turn, keyed once here (the live row is compared on
   *  every screen frame). The turn starts at his newest row; a bubble still waiting in Claude Code's
   *  queue, taken but not yet written, or absorbed INTO the running turn is not a boundary. */
  const turnAssistantKeys = useMemo(() => {
    const out = new Set<string>();
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.role === "user") {
        if (m.midTurn === "queued" || m.midTurn === "dequeued" || m.midTurn === "inserted") continue;
        break;
      }
      if (m.role !== "assistant") continue;
      for (const block of m.contentBlocks) if (block.type === "text" && block.text.trim()) out.add(turnTextKey(block.text));
    }
    return out;
  }, [messages]);
  /** The newest assistant prose in the RENDERED transcript — the thing the fragment is replaced by. */
  const lastAssistantText = useMemo(() => {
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
  }, [messages]);
  /** B364 (report 2026-10-23-1550): Claude Code paints its informational notices ("A process claiming
   *  the address uds:... asked to be told when this session is next idle") with the reply bullet, so
   *  the screen mirror read one as reply text and drew it a second time, bold, under the grey line
   *  the transcript's system/informational record had drawn. The newest notice counts as landed. */
  const lastNoticeText = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.role === "user") return null;
      if (m.role !== "system") continue;
      const block = m.contentBlocks.find((b) => b.type === "system");
      const text = block && block.type === "system" ? block.text : "";
      if (text.startsWith(CC_NOTICE_PREFIX)) return text.slice(CC_NOTICE_PREFIX.length);
    }
    return null;
  }, [messages]);
  // T1764: mirror the screen ONLY while the block is in flight — a turn is open, the terminal is
  // printing something, and the transcript does not carry it yet.
  const showLiveReply =
    turnState.inProgress &&
    liveReply !== null &&
    !replyLandedInTranscript(liveReply, lastAssistantText) &&
    !replyLandedInTranscript(liveReply, lastNoticeText) &&
    !replyIsTurnText(liveReply, turnAssistantKeys) &&
    !(aboveEvent && replyInRecentTranscript(liveReply, recentAssistantTexts)) &&
    (anchor === undefined || replyAnchorIsTurn(anchor, turnTexts));
  return { liveReply, setLiveReply, onScreenReply, showLiveReply };
}
