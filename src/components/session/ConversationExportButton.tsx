// Session 234 (non-stop): export the current conversation to Markdown — download a .md file or
// copy it to the clipboard. Pure logic lives in `lib/conversation-export.ts` (unit-tested).
//
// T1746 item 2 (s832): this used to be a STICKY BAR in the top-right of the stream
// ("87 msgs · 110 tools · 2 h 4 min · ⬇ .md · copy"). It floated over the transcript and covered
// the first visible line whenever the text reached the right edge — the user: "it is not needed
// here, it only covers things up". Nothing floats over the transcript any more: this component is
// HEADLESS and the two actions became entries in the pane's ⋯ menu, reaching it through the
// `lc-export-conversation` event — the same scoped-by-session pattern the jump actions use.
// B264 O8: Ctrl/Cmd+Shift+E sends the same event (the one exporter).

import { useEffect, useRef } from "react";
import type { RenderedMessage } from "@/lib/claude-session";
import {
  conversationToMarkdown,
  conversationExportFilename,
  type ConversationExportMeta,
} from "@/lib/conversation-export";
import { copyToClipboard } from "@/lib/copy-to-clipboard";
import { confirmCopied } from "@/lib/copied-chip";

interface Props {
  messages: RenderedMessage[];
  meta: ConversationExportMeta;
  /** s398 (T757): resumed panes render only a capped tail of history (perf). Without this,
   * exporting a resumed session would silently truncate to the loaded subset. When provided,
   * the export awaits the COMPLETE conversation (full transcript + live) instead of `messages`. */
  resolveFull?: () => Promise<RenderedMessage[]>;
  /** T1746: the pane this listens for — the ⋯ menu addresses its pane by session id. */
  sessionId?: string;
}

function downloadMarkdown(markdown: string, filename: string): void {
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Headless. Renders nothing; listens for the pane's export actions and performs them.
 */
export function ConversationExportButton({ messages, meta, resolveFull, sessionId }: Props) {
  const busyRef = useRef(false);
  // The listener must always see the CURRENT conversation, not the one captured when it was
  // registered — otherwise an export halfway through a session writes a stale transcript.
  const latest = useRef({ messages, meta, resolveFull });
  latest.current = { messages, meta, resolveFull };

  useEffect(() => {
    if (!sessionId) return;
    const onExport = (e: Event) => {
      const d = (e as CustomEvent<{ sessionId: string; mode: "download" | "copy" }>).detail;
      if (!d || d.sessionId !== sessionId) return;
      if (busyRef.current) return;
      busyRef.current = true;
      const { messages: msgs, meta: m, resolveFull: rf } = latest.current;
      void (async () => {
        try {
          if (msgs.length === 0) return;
          // s398: prefer the complete conversation over the rendered tail, so exporting a
          // resumed session is never silently truncated to the loaded subset.
          const full = rf ? await rf() : msgs;
          const md = conversationToMarkdown(full, { ...m, exportedAt: Date.now() });
          if (d.mode === "download") {
            downloadMarkdown(md, conversationExportFilename({ ...m, exportedAt: Date.now() }));
          } else {
            // B183 (12): the palette that asked has closed; the pane says "Copied".
            if (await copyToClipboard(md)) confirmCopied(d.sessionId);
          }
        } finally {
          busyRef.current = false;
        }
      })();
    };
    window.addEventListener("lc-export-conversation", onExport);
    return () => window.removeEventListener("lc-export-conversation", onExport);
  }, [sessionId]);

  return null;
}
