// T1764 (card L19) — the reply as the terminal is printing it.
//
// It stands where the rendered assistant block will stand (in the list's footer, which is the row directly under the last message), so when the
// transcript row lands the bubble's CONTENT changes and nothing moves: the fragment disappears in
// the same frame the markdown block appears.
//
// B43 (owner 2026-10-01: "can't you render it as nicely as the rest of the session?") - it is
// rendered with the conversation's own Markdown now, which reverses T1764's "plain text on
// purpose". The screen text is turned back into markdown first (`screenReplyToMarkdown`): the
// emphasis Claude Code printed as attributes is restored by the reader, a hard-wrapped paragraph
// needs nothing (one newline is a space), and a box-drawn table keeps its layout in a fenced block.
// What can still differ from the final block is what the screen never shows (a link's target,
// inline code's backticks); the swap to the transcript's block fixes those in place.
//
// B52 (owner 2026-10-03: "I don't want that STREAMING label") - no badge: the fragment reads as
// the message it turns into.

//
// B108 (owner 2026-10-09, his screenshot next to Claude Code's terminal): "a message in the middle
// of a turn shows with a dot while it streams, then turns into the message with the bar - Claude
// Code shows it the same in both cases". The fragment still wore the Classic look (MessageRow with
// its bullet) after the conversation's prose moved behind a thin rule (`lc-nc-msg`, T1876). It is
// built from the SAME parts as the landed block now (AssistantBlock's text branch), so the swap
// changes nothing on screen. The arrival motion (B103) belongs to it: it fades in once, and the
// landed row on a PTY pane does not fade again (Messages `fadeReplies`).

import { useMemo } from "react";
import { AssistantTextMessage } from "./messages/AssistantTextMessage";
import { SentFileCard } from "@/components/conversation/SentFileCard";
import { screenReplyToMarkdown, splitSentFiles } from "@/lib/pty-reply";
import { SEND_USER_FILE } from "@/lib/sent-files";

// B843: the list's gap under a row (Messages `outerGap`), so the text does not jump as the row lands.
const ROW_GAP = { paddingBottom: 8 };

export function LiveReplyFragment({ text }: { text: string }) {
  // B365: a file being sent streams as its caption and `› [image] <path> (<size>)` rows; it is drawn
  // as the card the landed SendUserFile row draws (the caption, then the picture), so the swap
  // changes nothing on screen.
  const { prose, files } = useMemo(() => splitSentFiles(text), [text]);
  const markdown = useMemo(() => screenReplyToMarkdown(prose), [prose]);
  if (files.length) {
    const block = { type: "tool_use" as const, toolUseId: "live-sent-files", toolName: SEND_USER_FILE, input: { files, caption: markdown } };
    return (
      <div className="lc-msg-enter" data-testid="live-reply-fragment" style={ROW_GAP}>
        <SentFileCard block={block} />
      </div>
    );
  }
  return (
    <div className="lc-nc-msg lc-msg-enter" data-testid="live-reply-fragment" style={ROW_GAP}>
      <AssistantTextMessage text={markdown} addMargin={false} shouldShowDot={false} verbose={false} live />
    </div>
  );
}
