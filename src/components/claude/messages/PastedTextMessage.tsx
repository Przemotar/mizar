// s836 point 12 (owner, 16:09) — a long paste renders as its CONTENT, folded.
//
// The transport is unchanged (a snippet file, because Claude Code's TUI mishandles a multi-line
// paste); what changed is that the bubble no longer prints `/var/folders/.../paste-1789-4021ch.txt`
// where the maintainer's words belong. Collapsed: "Pasted text · N lines" with the first two lines under it.
// Click: the whole thing, monospace, in a scroll box.

import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { readFileBase64 } from "@/lib/tauri";
import { countLines, pasteChipLabel, pastePreview } from "@/lib/paste-snippet";

/** Decode the base64 the file reader returns. `atob` handles the ASCII case; the TextDecoder pass
 *  is what keeps UTF-8 (Polish text, box drawing) from turning into mojibake. */
export function decodeBase64Utf8(b64: string): string {
  try {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return "";
  }
}

/**
 * T1779 (s847): the block has two transports and one look. `path` is the launcher's own snippet
 * file (s836 point 12); `text` is Claude Code's inline `<pasted_content>` body, already in hand -
 * no read, no "no longer on this machine" state, because nothing can go missing.
 */
export function PastedTextMessage({ path, text }: { path?: string; text?: string }) {
  const [content, setContent] = useState<string | null>(text ?? null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (text !== undefined) {
      setContent(text);
      return;
    }
    if (!path) return;
    let cancelled = false;
    setError(null);
    readFileBase64(path)
      .then((payload) => {
        if (!cancelled) setContent(decodeBase64Utf8(payload.data));
      })
      .catch(() => {
        // The snippet lives in the OS temp dir: after a reboot it can be gone. Say that, rather
        // than falling back to printing the path this point exists to remove.
        if (!cancelled) setError("pasted text no longer on this machine");
      });
    return () => {
      cancelled = true;
    };
  }, [path, text]);

  const lines = content === null ? null : countLines(content);
  return (
    <div
      data-testid="pasted-text-block"
      style={{
        border: "1px solid var(--border)",
        borderRadius: 6,
        padding: "4px 8px",
        marginTop: 4,
        fontSize: 12,
        color: "var(--fg-secondary)",
        background: "var(--bg-elevated)",
      }}
    >
      <button
        type="button"
        data-testid="pasted-text-toggle"
        onClick={() => setOpen((v) => !v)}
        title={open ? "Collapse the pasted text" : "Show the whole pasted text"}
        style={{
          all: "unset",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          gap: 6,
          color: "var(--fg-secondary)",
        }}
      >
        <span style={{ display: "inline-flex", transform: open ? "rotate(90deg)" : "none", transition: "transform var(--motion-fast) var(--ease-out)" }}>
          <ChevronRight size={12} aria-hidden />
        </span>
        <span>{error ?? (lines === null ? "Pasted text" : pasteChipLabel(lines))}</span>
      </button>
      {!error && content !== null && (
        <pre
          data-testid="pasted-text-body"
          style={{
            margin: "4px 0 0",
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            whiteSpace: "pre-wrap",
            wordBreak: "normal",
            overflowX: "auto",
            maxHeight: open ? 360 : undefined,
            overflowY: open ? "auto" : "hidden",
            color: "var(--fg-primary)",
            opacity: open ? 1 : 0.8,
          }}
        >
          {open ? content : pastePreview(content, 2)}
        </pre>
      )}
    </div>
  );
}
