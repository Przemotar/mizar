// T1746 item 9 (s832) — images the transcript carries, in the two shapes Claude Code writes them.
//
// MEASURED on the s832 transcript (CC 2.1.270, 2 191 records), because the card described only one
// of the two and the previous worker's note called the card's premise false:
//
//  1. INLINE, 17 occurrences: a `user` message whose content array holds
//     `{type:"image", source:{type:"base64", media_type:"image/png", data:"<base64>"}}` next to the
//     text block. The bytes are already in the launcher's hands; nothing needs to be read.
//  2. BY PATH, 3 occurrences: an `isMeta` user row whose only block is the text
//     `[Image: source: /Users/.../.claude/image-cache/<session>/1.png]`. The file is on disk.
//     Until now this rendered as an "injected context" box with that raw bracket line in it —
//     which is what the user photographed (Image #11).
//
// Both become the same rendered block, so the pane has ONE image row and not two half-features.

/** A rendered image: either bytes we already have, or a path to read them from. */
export interface ImageRef {
  /** data URL, present for the inline base64 shape. */
  dataUrl: string | null;
  /** absolute path, present for the `[Image: source: ...]` shape. */
  path: string | null;
  /** caption: the file name for a path, the media type for inline bytes. Never the record text. */
  caption: string;
}

/** The `[Image: source: <path>]` row Claude Code writes for an attachment it cached on disk. */
const IMAGE_SOURCE_RE = /^\s*\[Image:\s*source:\s*(.+?)\s*\]\s*$/;

/**
 * Parse an `isMeta` user row that is ONLY an image reference. Returns null for every other text —
 * the check is anchored at both ends on purpose, so a message that merely mentions the syntax stays
 * a message.
 */
export function parseImageRefLine(text: string): ImageRef | null {
  const m = IMAGE_SOURCE_RE.exec(text);
  if (!m) return null;
  const path = m[1]!.trim();
  if (!path) return null;
  return { dataUrl: null, path, caption: fileName(path) };
}

/** Every `[Image: source: <path>]` in a text, wherever it sits. */
const IMAGE_SOURCE_GLOBAL_RE = /\[Image:\s*source:\s*([^\]]+?)\s*\]/g;

/**
 * s836 point 2 (owner, 3 screenshots) — a message with TWO pasted images showed only the FIRST as
 * a thumbnail, because the reader above is anchored at both ends of the line and therefore sees at
 * most one reference per row. Claude Code writes them one after another, sometimes on the same row
 * as the typed text.
 *
 * Returns every reference plus the text with the bracket rows REMOVED: the path is never printed
 * in the bubble (that is what the operator photographed), and whatever he actually typed survives.
 */
export function parseImageRefs(text: string): { refs: ImageRef[]; rest: string } {
  const refs: ImageRef[] = [];
  const rest = text
    .replace(IMAGE_SOURCE_GLOBAL_RE, (_all, path: string) => {
      const p = path.trim();
      if (p) refs.push({ dataUrl: null, path: p, caption: fileName(p) });
      return "";
    })
    .split(/\r?\n/)
    .filter((line, _i, all) => (all.length === 1 ? true : line.trim().length > 0))
    .join("\n")
    .trim();
  return { refs, rest };
}

/**
 * T1751 item 6 (s832) — the THIRD image shape, and the only one that is not content.
 *
 * MEASURED in a real transcript on this machine (CC 2.1.270,
 * `~/.claude/projects/.../7da471fb-....jsonl`, 3 occurrences): after a tool_result that carries an
 * image, Claude Code appends an `isMeta` user row whose whole content is the STRING
 *   `[Image: original 2880x1800, displayed at 2000x1250. Multiply coordinates by 1.44 to map to
 *    original image.]`
 * It is a coordinate-mapping instruction written FOR THE MODEL. The launcher rendered it as a full
 * "injected context" box under every screenshot the operator sent - one box of machinery per image.
 *
 * It is DROPPED, not folded into a caption: the numbers describe the model's view of the picture
 * (the downscale it was given), not the picture the operator is looking at, so showing them under
 * his own screenshot would state a size that is true of neither. The drop is recorded in
 * `scripts/transcript-shapes.mjs` KNOWN_DROPPED, so T1748's inventory test keeps it classified
 * instead of letting it disappear silently.
 */
const IMAGE_DIMS_NOTE_RE =
  /^\s*\[Image:\s*original\s+\d+\s*[x\u00d7]\s*\d+\s*,\s*displayed at\s+\d+\s*[x\u00d7]\s*\d+[^\]]*\]\s*$/i;

/** Is this whole text CC's technical note about an image it just showed the model? */
export function isImageDimsNote(text: string): boolean {
  return IMAGE_DIMS_NOTE_RE.test(text);
}

/** Last path segment, for the caption. Handles both separators; falls back to the whole string. */
export function fileName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1]! : path;
}

/**
 * Convert a transcript `image` content block into an `ImageRef`.
 *
 * Only `source.type === "base64"` is accepted: a `url` source would have the launcher fetch from the
 * network on behalf of a transcript, which is not something a viewer should do silently. An
 * unrecognised shape returns null and the caller leaves the block to its existing handling rather
 * than drawing an empty frame.
 */
export function imageBlockToRef(block: unknown): ImageRef | null {
  if (!block || typeof block !== "object") return null;
  const b = block as { type?: unknown; source?: unknown };
  if (b.type !== "image") return null;
  const src = b.source;
  if (!src || typeof src !== "object") return null;
  const s = src as { type?: unknown; media_type?: unknown; data?: unknown };
  if (s.type !== "base64") return null;
  if (typeof s.data !== "string" || !s.data) return null;
  const mime = typeof s.media_type === "string" && s.media_type ? s.media_type : "image/png";
  return { dataUrl: `data:${mime};base64,${s.data}`, path: null, caption: mime };
}

/**
 * s836 point D — WHAT MAKES TWO THUMBNAILS THE SAME PICTURE.
 *
 * The owner's screenshot (20:18): one message with `[Image #14]` under three identical thumbnails.
 * One record can reach the renderer through three doors - the inline `image` blocks, the
 * `[Image: source: <path>]` row, and (on a resume) the replay of both - and each door built its own
 * bubble. The identity is the path when there is one, the bytes otherwise; the caption never
 * participates (the same file gets a different caption from different doors).
 */
export function imageKey(ref: Pick<ImageRef, "dataUrl" | "path">): string {
  if (ref.path) return `p:${ref.path.trim()}`;
  return `d:${ref.dataUrl ?? ""}`;
}

/** The same list with every repeat of a picture removed, first occurrence winning. */
export function dedupeImages<T extends Pick<ImageRef, "dataUrl" | "path">>(refs: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of refs) {
    const k = imageKey(r);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

/** Does this path look like something the image commands can decode? Mirrors the Rust allowlist. */
export function isImagePath(path: string): boolean {
  return /\.(png|jpe?g|gif|webp)$/i.test(path.trim());
}
