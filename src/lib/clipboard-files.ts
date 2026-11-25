// s839 obs 1 + 2 (owner, 13:57-13:58) — handing files to a session by paste or by drop.
//
// Both gestures were broken the same way: the webview's `DataTransfer` hands over `File` objects,
// and a `File` has a NAME but no path. So a Finder Cmd+C pasted `report.html` into the composer and
// a drop produced an attachment chip whose "path" was a bare basename — neither is anything Claude
// Code can open. The real file URLs are on the pasteboard; `clipboard_file_paths` reads them.
//
// This module is the pure half: what the DataTransfer can still tell us (`text/uri-list`, which
// needs no backend round-trip when present) and how a path is written into the composer.

/** Does this paste/drop involve FILES at all? Cheap, so the backend is only asked when it might. */
export function carriesFiles(dt: DataTransfer | null | undefined): boolean {
  if (!dt) return false;
  if (dt.files && dt.files.length > 0) return true;
  const types = Array.from(dt.types ?? []);
  return types.includes("Files") || types.includes("text/uri-list");
}

/**
 * `text/uri-list` → absolute paths. RFC 2483: one URI per line, `#` lines are comments.
 *
 * Only `file:` URIs yield a path; an `https:` drop is a link, not a file, and must not be turned
 * into one. Percent-escapes are decoded (a Finder path with a space arrives as `%20`).
 */
export function fileUriListToPaths(uriList: string): string[] {
  const out: string[] = [];
  for (const raw of uriList.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (!/^file:\/\//i.test(line)) continue;
    // `file:///a/b` → `/a/b`; `file://localhost/a/b` → `/a/b`. A host other than localhost is a
    // remote URL, not a local file.
    const m = /^file:\/\/([^/]*)(\/.*)$/i.exec(line);
    if (!m) continue;
    const host = m[1]!;
    if (host !== "" && host.toLowerCase() !== "localhost") continue;
    let path: string;
    try {
      path = decodeURIComponent(m[2]!);
    } catch {
      path = m[2]!; // a malformed escape: better the raw path than nothing
    }
    // T1874: a Windows file URL carries its drive after the slash (`/C:/work/...`); the path the
    // session can open is `C:\work\...`.
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1).replace(/\//g, "\\").replace(/\\$/, "");
    // A trailing slash on a dropped FOLDER would make `"/a/b/"` read as a different path than the
    // one the session sees.
    out.push(path.length > 1 ? path.replace(/\/$/, "") : path);
  }
  return out;
}

/** Files a session gets as a picture: Claude Code turns these into `[Image #N]` and sees them. */
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp)$/i;

export function isImagePath(path: string): boolean {
  return IMAGE_FILE.test(path.trim());
}

/**
 * B77 (owner 2026-10-07): how one path is written into the message. Quoted only when a space or a
 * quote would otherwise split it; backslashes stay as they are (a Windows path is read by the
 * model, not by a shell, so `C:\work\…` must not become `C:\\work\\…`).
 */
export function inlinePath(path: string): string {
  if (!/[\s"']/.test(path)) return path;
  return `"${path.replace(/"/g, '\\"')}"`;
}

/** Several paths in a row, separated by a space, ready to sit inside a sentence. */
export function inlinePathsText(paths: string[]): string {
  return paths.map(inlinePath).join(" ");
}

/**
 * B77 (owner 2026-10-07, replacing T1781's "every file is a chip"): a file that is not a picture
 * goes into the message as its path - Claude Code only ever received the path as text, and the
 * chip made a bubble that did not say what went. A picture stays an attachment, because Claude
 * Code turns it into `[Image #N]` and the thumbnail is worth having before the send. One rule for
 * a paste, a drop and the `+` picker.
 */
export function routeFiles(paths: string[]): { images: string[]; text: string } {
  return {
    images: paths.filter(isImagePath),
    text: inlinePathsText(paths.filter((p) => !isImagePath(p))),
  };
}

/** `chunk` joined to `before` / `after` with exactly one space on each side where text meets it. */
export function spacedInsert(before: string, chunk: string, after: string): { value: string; caret: number } {
  const lead = before && !/\s$/.test(before) ? " " : "";
  const tail = after && !/^\s/.test(after) ? " " : "";
  const value = before + lead + chunk + tail + after;
  return { value, caret: before.length + lead.length + chunk.length + tail.length };
}
