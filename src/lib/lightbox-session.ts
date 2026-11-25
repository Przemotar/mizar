// B248 (owner 2026-10-19: "when you put several pictures in a session, the arrows do not move
// between them"): the preview walks every picture of the conversation, not only the clicked
// message's. Each surface that opens it (a result's strip, a sent picture, a message's images, a
// group's header picture) marks its <img> with `data-lc-lightbox`; the list is read from the
// conversation's DOM at the click, in reading order, one entry per picture (the same picture on a
// group's header and in its result counts once). The stream keeps a generous overscan, so this is
// what he can scroll to nearby; a picture not resolved yet (no src) is left out.

import type { LightboxImage } from "@/components/claude/messages/ImageLightbox";

/** The attributes a lightbox-able <img> carries. */
export function lightboxAttrs(path: string | null | undefined, caption: string): Record<string, string> {
  return { "data-lc-lightbox": "", "data-lc-path": path ?? "", "data-lc-caption": caption };
}

/** The conversation's pictures around `el`, and where `el`'s picture sits among them; the local
 *  list when `el` is not inside a conversation or is the only picture. */
export function sessionLightbox(
  el: Element | null,
  local: LightboxImage[],
  index: number,
): { images: LightboxImage[]; index: number } {
  const root = el?.closest("[data-testid='transcript']") ?? el?.closest(".lc-stream-view") ?? null;
  const src = el?.getAttribute("src") ?? null;
  if (!root || !src) return { images: local, index };
  const seen = new Set<string>();
  const images: LightboxImage[] = [];
  for (const node of root.querySelectorAll("img[data-lc-lightbox]")) {
    const s = node.getAttribute("src");
    if (!s || seen.has(s)) continue;
    seen.add(s);
    images.push({ dataUrl: s, path: node.getAttribute("data-lc-path") || null, caption: node.getAttribute("data-lc-caption") ?? "" });
  }
  const at = images.findIndex((x) => x.dataUrl === src);
  return images.length > 1 && at >= 0 ? { images, index: at } : { images: local, index };
}
