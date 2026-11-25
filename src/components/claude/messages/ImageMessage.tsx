// T1746 item 9 (s832) — an image in the conversation renders as an image.
//
// What it replaced: the launcher drew an attached screenshot as an "injected context" text box
// containing the raw line `[Image: source: ~/.claude/image-cache/<session>/1.png]` (user, Image
// #11) while the file sat on disk. A viewer that shows the path instead of the picture is telling
// the operator to go and open it somewhere else.
//
// Two sources, one row (see `lib/image-record.ts` for the measurement): inline base64 needs no IO;
// a path is read through `read_file_base64`. A missing file is a small stated placeholder — never
// the bracket line again.

import { openFilePreview } from "@/lib/file-preview-origin";
import { lightboxAttrs } from "@/lib/lightbox-session";
import { useEffect, useState } from "react";
import { keyActivate } from "@/lib/key-activate";
import type { ImageRef } from "@/lib/image-record";
import { readFileBase64 } from "@/lib/tauri";

/** Thumbnail height. s835 (owner: "smaller"): 96 px, so several pasted images in one message read
 *  as a strip inside the conversation rather than as a gallery that pushes the text off screen.
 *  Full size is one click away, in the file-preview panel. */
const THUMB_MAX_HEIGHT = 96;
/** B184: a picture the agent SENT him (SendUserFile) is the content of the reply, drawn large as
 *  the Claude app does; the column's width bounds it, this its height. */
const CARD_MAX_HEIGHT = 420;

interface Props {
  image: ImageRef;
  /**
   * s836 point J: the strip owns the lightbox (it knows the message's OTHER images), so a click
   * is reported upward with the thumbnail's box - the animation starts from it. Without this the
   * click keeps its old meaning: open the file-preview panel.
   */
  onOpen?: (origin: DOMRect, dataUrl: string, el: Element) => void;
  /** owning pane's agent — the fallback root when the session cwd does not have the file. */
  agentId?: string;
  /** the SESSION's cwd, tried first (same resolution the file drawer uses). */
  cwd?: string | null;
  /** B184: "card" = a sent picture, large (CARD_MAX_HEIGHT); default the 96 px thumbnail. */
  size?: "thumb" | "card";
}

export function ImageMessage({ image, agentId, cwd, onOpen, size = "thumb" }: Props) {
  const [dataUrl, setDataUrl] = useState<string | null>(image.dataUrl);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (image.dataUrl || !image.path) return;
    let cancelled = false;
    setError(null);
    readFileBase64(image.path, agentId, cwd)
      .then((payload) => {
        if (!cancelled) setDataUrl(`data:${payload.mime};base64,${payload.data}`);
      })
      .catch(() => {
        // The reason is deliberately not printed: on a machine that never held the file, "not on
        // this machine" is the whole actionable fact, and a Rust path list in a chat bubble is the
        // wall of text this item exists to remove.
        if (!cancelled) setError("image not on this machine");
      });
    return () => {
      cancelled = true;
    };
  }, [image.dataUrl, image.path, agentId, cwd]);

  const openFull = (e: { currentTarget: Element }) => {
    // s836 point J (owner, 21:55): the thumbnail did not react to a click at all. It opens the
    // full-screen preview now, growing out of this exact box.
    if (onOpen && dataUrl) {
      onOpen(e.currentTarget.getBoundingClientRect(), dataUrl, e.currentTarget);
      return;
    }
    if (!image.path) return;
    openFilePreview(image.path, e.currentTarget);
  };

  // s835: the basename is a TOOLTIP, not a caption line. The caption used to print "image/png" or
  // "clipboard-1789….png" under every thumbnail — a line of noise per image, and with several
  // images per message that is most of the bubble.
  const name = image.path ? image.path.split(/[\\/]/).pop() : null;
  return (
    <div style={{ width: "fit-content", maxWidth: "100%" }}>
      {dataUrl ? (
        <img
          src={dataUrl}
          alt={image.caption}
          {...lightboxAttrs(image.path, image.caption)}
          data-testid={size === "card" ? "image-card" : "image-thumb"}
          title={`${name ?? image.caption} - click to open full size`}
          {...keyActivate(openFull, undefined, false)}
          onClick={openFull}
          /* T1761 (card L20 step 2, windowed rendering): a thumbnail off screen should not be
             decoded. The stream's window is generous (4 000 px of overscan since B373), so a
             long session mounted dozens of full-resolution pictures the operator could not see -
             the profile's images slice is the memory factor (+94 MB at one pane, +164 MB at two).
             `loading="lazy"` hands that decision to the engine, which knows what is visible. */
          loading="lazy"
          decoding="async"
          style={{
            display: "block",
            maxHeight: size === "card" ? CARD_MAX_HEIGHT : THUMB_MAX_HEIGHT,
            maxWidth: "100%",
            borderRadius: 8,
            border: "1px solid var(--border)",
            cursor: onOpen || image.path ? "pointer" : "default",
          }}
        />
      ) : (
        <div
          style={{
            padding: "8px 12px",
            borderRadius: 8,
            border: "1px dashed var(--border)",
            fontSize: 12,
            color: "var(--fg-muted)",
          }}
        >
          {error ?? "loading image…"}
        </div>
      )}
    </div>
  );
}
