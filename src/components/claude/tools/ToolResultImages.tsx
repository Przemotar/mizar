// T1876 item 1 - the picture a tool returned, shared by both conversation styles.
//
// A thumbnail per image (click = the lightbox at full size). The New style's action row and the
// Classic tool widgets (Read, and the generic fallback that MCP tools land in) draw the same strip,
// so neither ever prints the base64 JSON of an image part.

import { paneTabIdOf } from "@/lib/file-preview-origin";
import { sessionLightbox } from "@/lib/lightbox-session";
import { useState } from "react";
import { ImageMessage } from "../messages/ImageMessage";
import { ImageLightbox, type LightboxImage } from "../messages/ImageLightbox";
import type { ResultImage } from "@/lib/tool-result-images";
import { formatKb } from "@/lib/format-bytes";

/** Thumbnails for one result; the caller passes ONE array per result, so the lightbox keeps what a
 *  thumbnail resolved from disk. */
export function ImageStrip({ images }: { images: LightboxImage[] }) {
  // B248: the preview walks the conversation's pictures (lib/lightbox-session)
  const [lightbox, setLightbox] = useState<{ images: LightboxImage[]; index: number; origin: DOMRect | null; tabId?: string } | null>(null);
  return (
    <>
      <div
        data-testid="nc-result-images"
        style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "2px 0 4px" }}
      >
        {images.map((img, i) => (
          <ImageMessage
            key={i}
            image={img}
            onOpen={(origin, dataUrl, el) => {
              images[i] = { ...img, dataUrl };
              setLightbox({ ...sessionLightbox(el, images, i), origin, tabId: paneTabIdOf(el) });
            }}
          />
        ))}
      </div>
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
    </>
  );
}

/** "image/png 221.3 kB · click the picture for full size". */
export function imagesSizeLine(images: readonly ResultImage[]): string {
  return `${images.map((i) => `${i.mime} ${formatKb(i.bytes)}`).join(" · ")} · click the picture for full size`;
}

/** The strip for the base64 images a result carries. */
export function stripOf(images: readonly ResultImage[]): LightboxImage[] {
  return images.map((i) => ({ dataUrl: i.dataUrl, path: null, caption: i.mime }));
}
