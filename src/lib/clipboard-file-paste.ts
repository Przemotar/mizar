// T1781 (owner s847 09:09) — "when I have a file copied and I paste in the input box, it should
// paste that file as an attachment".
//
// WHAT HAPPENS TODAY: the composer handles a clipboard BITMAP (saved as a PNG, chipped) and plain
// text (pasted as words, s841/T1772), and it handles a DRAG-DROP of files (chips, paths sent to
// the session). A FILE on the clipboard — Explorer's Ctrl+C, which puts CF_HDROP on the board —
// is none of those: the paste event carries `Files` in `clipboardData`, each with a name and a
// size, and on Windows nothing in the launcher looked at them.
//
// THE RULE (his decision, recorded on the task): reuse the DROP path, never invent a third
// attachment mechanism. A file reaches the session as a path attachment whatever the gesture.
//
// This module is the pure half: what a paste's `clipboardData` MEANS. The browser's clipboard API
// gives a real `File` with a name but no path, so the routing verdict below names what each item
// needs — an image becomes a PNG the way a pasted bitmap does; a file with a resolvable path goes
// to the drop path; and a file whose path the webview will not reveal is reported, never silently
// dropped (the owner's rule: nothing the operator believes he attached may vanish).

export interface ClipboardItemLike {
  kind: string;
  type: string;
  /** Present on Windows/Chromium for a real file; "" for a synthesised bitmap. */
  name?: string;
  /** Tauri exposes the real path of a dropped/pasted file here when it has one. */
  path?: string;
}

export type PasteRoute =
  /** A bitmap on the clipboard: saved as a PNG and chipped (today's behaviour, unchanged). */
  | { kind: "image" }
  /** A real file with a path the webview revealed: straight to the drop path. */
  | { kind: "file-paths"; paths: string[] }
  /** Files were pasted but no path came with them — say so, never swallow them. */
  | { kind: "files-without-paths"; names: string[] }
  /** Nothing file-shaped: the text path handles it. */
  | { kind: "text" };

/** Is this clipboard entry an image bitmap rather than a file? */
function isBitmap(item: ClipboardItemLike): boolean {
  return item.kind === "file" && item.type.startsWith("image/") && !item.path;
}

/**
 * Route one paste.
 *
 * Order matters and is measured against how the two gestures differ: a screenshot on the
 * clipboard has no path and must be written to disk first (that is the s827 image path), while an
 * Explorer copy carries real files. When both appear, the files win — an image FILE copied in
 * Explorer is a file the model can read from its path, and re-encoding it would lose its name.
 */
export function routePaste(items: ClipboardItemLike[]): PasteRoute {
  const files = items.filter((i) => i.kind === "file");
  if (files.length === 0) return { kind: "text" };
  const withPaths = files.map((f) => f.path).filter((p): p is string => Boolean(p && p.trim()));
  if (withPaths.length > 0) return { kind: "file-paths", paths: withPaths };
  if (files.every(isBitmap)) return { kind: "image" };
  return {
    kind: "files-without-paths",
    names: files.map((f) => f.name?.trim() || "(unnamed)"),
  };
}

/** The line the composer shows when a pasted file carries no path the launcher can send. */
export function noPathNotice(names: string[]): string {
  const list = names.join(", ");
  return (
    `Pasted ${names.length === 1 ? "file" : "files"} (${list}) could not be attached: this paste ` +
    `carried no file path. Drag the ${names.length === 1 ? "file" : "files"} into the pane instead — ` +
    `a drop always carries the path.`
  );
}
