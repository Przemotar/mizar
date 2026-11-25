// B313: has a start-up card (trust, new MCP server, resume) been on screen in this session since
// the "not started after 30 s" notice came in? Then the card was the answer to it, and once it is
// answered the notice stays out (`withoutNotReadyNotice`). A card answered BEFORE the notice does
// not count (the notice is then about a later screen the card reader missed), and the answer is
// per session: StreamView lives on across a restart in the same tab.
import { useEffect, useState } from "react";
import type { AuqMenu } from "@/lib/pty-auq";
import type { RenderedMessage } from "@/lib/claude-session";
import { isNotReadyNotice, isStartupDialog } from "@/lib/startup-notice";

export function useStartupCardSeen(
  sessionId: string | undefined,
  messages: RenderedMessage[],
  menu: AuqMenu | null | undefined,
): boolean {
  const key = sessionId ?? "";
  const noticeIn = messages.some(isNotReadyNotice);
  const cardUp = isStartupDialog(menu);
  // the session the card was seen in; another session (a restart) starts over
  const [seenIn, setSeenIn] = useState<string | null>(null);
  useEffect(() => {
    if (noticeIn && cardUp) setSeenIn(key);
  }, [noticeIn, cardUp, key]);
  return seenIn === key;
}
