// T1825: the live reply (T1764) - the assistant text Claude Code is printing right now, mirrored
// from the terminal screen, and whether it is still in flight (not yet in the transcript). Moved
// out of StreamView.tsx unchanged; B626: the verdict itself is live-reply-verdict.ts (pure, the
// scenario replays decide with it too), this hook memoizes its parts per conversation.

import { useCallback, useMemo, useRef, useState } from "react";
import type { RenderedMessage } from "@/lib/claude-session";
import type { ReplyAnchor } from "@/lib/pty-reply";
import type { TurnState } from "./event-context";
import { flushStreamRecordsFor } from "./stream-record-batch";
import {
  lastAssistantTextOf,
  lastNoticeTextOf,
  liveReplyShown,
  recentAssistantTextsOf,
  turnAssistantKeysOf,
  turnTextsOf,
} from "./live-reply-verdict";

export interface UseLiveReplyArgs {
  messages: RenderedMessage[];
  turnState: TurnState;
  sessionId?: string;
}

export function useLiveReply({ messages, turnState, sessionId }: UseLiveReplyArgs) {
  /** T1764 (card L19) - the assistant text Claude Code is PRINTING right now, mirrored from the
   *  hidden terminal screen (`PtyLiveStatus`). It exists only between "the model started answering"
   *  and "the transcript row landed"; the row replaces it in the same bubble. */
  const [liveReply, setLiveReply] = useState<string | null>(null);
  /** B492: the screen's reply sits above a Monitor event row - it may be the last turn's, finished. */
  const [aboveEvent, setAboveEvent] = useState(false);
  /** B604: the row that opened the turn on the screen the reply came from. `undefined` only while the
   *  text came through the e2e seam (`lc-probe-live-reply`, setLiveReply), which has no screen. */
  const [anchor, setAnchor] = useState<ReplyAnchor | undefined>(undefined);
  const shownRef = useRef<string | null>(null);
  const onScreenReply = useCallback((text: string | null, above?: boolean, opener?: ReplyAnchor) => {
    // B693: the screen let go of a reply - its record, waiting for a slower beat, takes its place now
    const was = shownRef.current;
    shownRef.current = text;
    if (was && !text?.startsWith(was.slice(0, 24))) flushStreamRecordsFor(sessionId);
    setLiveReply(text);
    setAboveEvent(above === true);
    setAnchor(opener ?? null);
  }, [sessionId]);
  const turnTexts = useMemo(() => turnTextsOf(messages), [messages]);
  const recentAssistantTexts = useMemo(() => recentAssistantTextsOf(messages), [messages]);
  const turnAssistantKeys = useMemo(() => turnAssistantKeysOf(messages), [messages]);
  const lastAssistantText = useMemo(() => lastAssistantTextOf(messages), [messages]);
  const lastNoticeText = useMemo(() => lastNoticeTextOf(messages), [messages]);
  const showLiveReply = liveReplyShown(
    { turnTexts, recentAssistantTexts, turnAssistantKeys, lastAssistantText, lastNoticeText },
    { inProgress: turnState.inProgress, liveReply, aboveEvent, anchor },
  );
  return { liveReply, setLiveReply, onScreenReply, showLiveReply };
}
