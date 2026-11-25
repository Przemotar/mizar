// s835 (owner ask) — a queued IMAGE attachment shows the image.
//
// The composer's chip was `📎 [Image #1] ×` for everything: a pasted screenshot looked exactly
// like an attached .md, so the one question the chip has to answer — "is this the picture I meant
// to send?" — could only be answered by sending it.
//
// The thumbnail is read the SAME way the sent bubble reads one (`read_file_base64`), not through
// the asset protocol: one mechanism for both surfaces, already permitted, and it cannot show an
// image the backend would refuse to read. A file that cannot be read falls back to the paperclip
// chip rather than an empty frame.
//
// The SEND PAYLOAD is untouched (owner decided this explicitly): the path is still appended after
// the text and the image travels as an attachment, never inline in the text.

import { openFilePreview } from "@/lib/file-preview-origin";
import { useEffect, useState } from "react";
import { keyActivate } from "@/lib/key-activate";
import { Paperclip, X } from "lucide-react";
import { readFileBase64 } from "@/lib/tauri";
import { isImagePath } from "@/lib/image-record";
import { countLines, isPasteSnippetPath, pasteChipLabel, pastePreview } from "@/lib/paste-snippet";
import { decodeBase64Utf8 } from "@/components/claude/messages/PastedTextMessage";
import type { Attachment } from "@/stores/attachmentsStore";

/** Chip height. Tall enough to recognise a screenshot, short enough to leave the composer alone. */
const THUMB_HEIGHT = 28;

export function AttachmentChip({
  attachment,
  onRemove,
  landing = false,
}: {
  attachment: Attachment;
  onRemove: () => void;
  /** B183 (18): pasted or dropped just now - the chip pops in (never a draft put back). */
  landing?: boolean;
}) {
  const isImage = isImagePath(attachment.path);
  // s836 point 12 (owner, 16:09): a long paste is attached as a snippet FILE, and the chip used to
  // show that file's name. It says what it IS now - "Pasted text · N lines" - with the first lines
  // on hover, so the composer never asks him to recognise `paste-1789-4021ch.txt`.
  const isPaste = isPasteSnippetPath(attachment.path);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState<string | null>(null);

  useEffect(() => {
    if (!isImage && !isPaste) return;
    let cancelled = false;
    readFileBase64(attachment.path)
      .then((payload) => {
        if (cancelled) return;
        if (isImage) setDataUrl(`data:${payload.mime};base64,${payload.data}`);
        else setPasteText(decodeBase64Utf8(payload.data));
      })
      // Unreadable (gone, or a backend that refuses it): the paperclip chip is the honest fallback.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [attachment.path, isImage, isPaste]);

  // B253: the pane this chip sits in (it opened in the ACTIVE pane's panel - another session's)
  const preview = (e?: { currentTarget: Element }) => {
    openFilePreview(attachment.path, e?.currentTarget ?? null);
  };

  return (
    <span
      data-testid="attachment-chip"
      className={landing ? "lc-att-land" : undefined}
      title={
        isPaste
          ? pasteText
            ? `${pasteChipLabel(countLines(pasteText))}\n\n${pastePreview(pasteText, 8)}`
            : "Pasted text"
          : attachment.path
      }
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        background: "var(--bg-elevated)",
        border: "1px solid var(--border)",
        borderRadius: 4,
        padding: dataUrl ? "2px 4px 2px 2px" : "2px 4px 2px 6px",
        fontSize: 11,
        fontFamily: "var(--font-mono)",
        color: "var(--fg-secondary)",
        maxWidth: 220,
      }}
    >
      {dataUrl ? (
        <img
          data-testid="attachment-thumb"
          src={dataUrl}
          alt={attachment.label ?? attachment.name}
          title={`${attachment.name} — click to preview`}
          {...keyActivate(preview, undefined, false)}
          onClick={preview}
          style={{
            height: THUMB_HEIGHT,
            maxWidth: 60,
            objectFit: "cover",
            borderRadius: 3,
            cursor: "pointer",
            display: "block",
          }}
        />
      ) : isPaste ? (
        <span data-testid="attachment-paste-glyph" style={{ opacity: 0.7 }}>
          ¶
        </span>
      ) : (
        <span data-testid="attachment-paperclip" style={{ opacity: 0.7, display: "inline-flex" }}>
          <Paperclip size={12} aria-hidden />
        </span>
      )}
      <span
        style={{
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          flex: 1,
          minWidth: 0,
        }}
      >
        {isPaste
          ? pasteText
            ? pasteChipLabel(countLines(pasteText))
            : "Pasted text"
          : (attachment.label ?? attachment.name)}
      </span>
      <button
        type="button"
        onClick={onRemove}
        title="Remove attachment"
        style={{
          background: "transparent",
          border: "none",
          cursor: "pointer",
          padding: "0 4px",
          color: "var(--fg-muted)",
          fontSize: 13,
          lineHeight: 1,
        }}
      >
        <X size={12} aria-hidden />
      </button>
    </span>
  );
}
