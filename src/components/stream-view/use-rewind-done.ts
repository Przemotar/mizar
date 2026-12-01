// B633: after Claude Code's own /rewind went through (lib/rewind-run.ts), the pane shows what it did:
// a conversation rewind cuts the rows from his message on (Claude Code's transcript keeps them until
// the next message, and its reader then drops that branch: src-tauri resume/branches.rs), a line says
// what was rewound, and his message goes back into the launcher's box - Claude Code put it in its own
// input line, which is emptied so the next send goes in once (the B215 rule).

import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { draftToBox } from "@/lib/stop-draft";
import type { RenderedMessage } from "@/lib/claude-session";
import { ptyClearInputLine } from "@/lib/pty-auto-write";
import type { RewindDone } from "@/lib/rewind-run";
import { formatStamp } from "@/lib/turn-duration";

interface Args {
  tabId: string;
  sessionId: string | null | undefined;
  messages: RenderedMessage[];
  setMessages: Dispatch<SetStateAction<RenderedMessage[]>>;
  appendSystemMsg: (text: string) => void;
}

/** The line the pane adds after a rewind (the mock's wording). */
export function rewindNote(choice: RewindDone["choice"], at: string): string {
  if (choice === "code") return `Code restored to ${at} · conversation kept`;
  return `Rewound to ${at}${choice === "both" ? " · code restored" : " · code kept as it is"}`;
}

/** The conversation after a conversation rewind: everything before his message. */
export function cutAt(messages: RenderedMessage[], msgId: string): RenderedMessage[] {
  const i = messages.findIndex((m) => m.id === msgId);
  return i < 0 ? messages : messages.slice(0, i);
}

export function useRewindDone(a: Args): void {
  const latest = useRef(a);
  latest.current = a;
  useEffect(() => {
    const { sessionId } = latest.current;
    if (!sessionId) return;
    const onDone = (e: Event) => {
      const d = (e as CustomEvent<RewindDone>).detail;
      if (!d || d.sessionId !== sessionId) return;
      const cur = latest.current;
      const msg = cur.messages.find((m) => m.id === d.msgId);
      const at = (msg && formatStamp(msg.timestamp)) || "your message";
      if (d.choice !== "code") cur.setMessages((prev) => cutAt(prev, d.msgId));
      cur.appendSystemMsg(rewindNote(d.choice, at));
      if (d.choice === "code") return;
      const words = d.back?.trim() ? d.back : d.words;
      if (d.back) {
        void ptyClearInputLine(sessionId, "rewind-to-input", d.back).catch((err) =>
          console.warn("[rewind] clearing Claude Code's input line failed", err),
        );
      }
      draftToBox(cur.tabId, { text: words, attachmentPaths: [] }, "rewind");
    };
    window.addEventListener("lc-rewind-done", onDone);
    return () => window.removeEventListener("lc-rewind-done", onDone);
  }, [a.sessionId]);
}
