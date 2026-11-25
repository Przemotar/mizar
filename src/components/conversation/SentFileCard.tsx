// B184 (owner 2026-10-14, two shots of the Claude app): a file the agent sends him (`SendUserFile`)
// is part of the reply, not a step in the action card. Its caption reads as reply text, and each
// picture follows it at a readable size; a click opens the lightbox, as a thumbnail does. A file
// that is not a picture is a quiet row that opens in the file preview.

import { openFilePreview, paneTabIdOf } from "@/lib/file-preview-origin";
import { sessionLightbox } from "@/lib/lightbox-session";
import { useMemo, useState } from "react";
import { FileText } from "lucide-react";
import type { RenderedBlock } from "@/lib/claude-session";
import { sentFiles } from "@/lib/sent-files";
import { AssistantTextMessage } from "@/components/claude/messages/AssistantTextMessage";
import { ImageMessage } from "@/components/claude/messages/ImageMessage";
import { ImageLightbox, type LightboxImage } from "@/components/claude/messages/ImageLightbox";
import { keyActivate } from "@/lib/key-activate";

export function SentFileCard({ block }: { block: Extract<RenderedBlock, { type: "tool_use" }> }) {
  const { files, caption } = useMemo(() => sentFiles(block.input), [block.input]);
  const images = useMemo<LightboxImage[]>(
    () => files.filter((f) => f.isImage).map((f) => ({ dataUrl: null, path: f.path, caption: caption ?? f.name })),
    [files, caption],
  );
  const others = files.filter((f) => !f.isImage);
  // B248: the preview walks the conversation's pictures (lib/lightbox-session)
  const [lightbox, setLightbox] = useState<{ images: LightboxImage[]; index: number; origin: DOMRect | null; tabId?: string } | null>(null);
  if (files.length === 0 && !caption) return null;
  return (
    <div className="lc-sent" data-testid="sent-file-card">
      {caption && <AssistantTextMessage text={caption} addMargin={false} shouldShowDot={false} verbose={false} />}
      {images.map((img, i) => (
        <div className="lc-sent-img" key={img.path ?? i}>
          <ImageMessage
            image={img}
            size="card"
            onOpen={(origin, dataUrl, el) => {
              images[i] = { ...img, dataUrl };
              setLightbox({ ...sessionLightbox(el, images, i), origin, tabId: paneTabIdOf(el) });
            }}
          />
        </div>
      ))}
      {others.map((f) => {
        const open = (e?: { currentTarget: Element }) => openFilePreview(f.path, e?.currentTarget ?? null);
        return (
          <div key={f.path} className="lc-sent-file" data-testid="sent-file-row" title={f.path} onClick={open} {...keyActivate(open)}>
            <FileText size={14} strokeWidth={1.8} aria-hidden />
            <span>{f.name}</span>
          </div>
        );
      })}
      {lightbox && (
        <ImageLightbox
          images={lightbox.images}
          index={lightbox.index}
          origin={lightbox.origin}
          onIndex={(next) => setLightbox({ ...lightbox, index: next })}
          onClose={() => setLightbox(null)}
          fromTabId={lightbox.tabId}
        />
      )}
    </div>
  );
}
