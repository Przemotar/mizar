// T1876 item 1 (owner s851 09:53) - an image a TOOL returned renders as the image.
//
// What it replaced: a Read of a png returns a tool_result whose content is an ARRAY holding
// `{type:"image", source:{type:"base64", media_type, data}}`. The New style drew that array as JSON
// in a mono block - 295.7 kB of base64 on the owner's screen, "it shows the bytes, not the picture".
//
// The block shape is the one a user-message image has (lib/image-record.ts measured it), so the
// same converter reads it; this module only adds what a tool row needs: every image in a result
// and the size the picture carries into the context.

import { imageBlockToRef, type ImageRef } from "./image-record";
import { formatKb } from "./format-bytes";

export interface ResultImage extends ImageRef {
  dataUrl: string;
  /** The media type, e.g. "image/png". */
  mime: string;
  /** Decoded size of the picture in bytes (base64 length x 3/4, minus the padding). */
  bytes: number;
}

function decodedBytes(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/** Every base64 image in a tool_result's content, in order. A string content has none. */
export function resultImages(content: unknown): ResultImage[] {
  if (!Array.isArray(content)) return [];
  const out: ResultImage[] = [];
  for (const part of content) {
    const ref = imageBlockToRef(part);
    if (!ref || !ref.dataUrl) continue;
    const comma = ref.dataUrl.indexOf(",");
    out.push({ ...ref, dataUrl: ref.dataUrl, mime: ref.caption, bytes: decodedBytes(ref.dataUrl.slice(comma + 1)) });
  }
  return out;
}

/** "PNG 221.3 kB" for one image, "3 images 610.0 kB" for several. */
export function imagesStat(images: readonly ResultImage[]): string {
  const total = images.reduce((a, b) => a + b.bytes, 0);
  if (images.length === 1) {
    const type = images[0]!.mime.replace(/^image\//, "").toUpperCase();
    return `${type} ${formatKb(total)}`;
  }
  return `${images.length} images ${formatKb(total)}`;
}
