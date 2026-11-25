// Audit L6 (s850): how a label that may not fit is shown in a narrow panel (the Context panel).
// Two rules: the home folder is `~` (it was "C:\Users\prz..." - the owner's name, the least useful
// part), and a label is cut in the MIDDLE so its end (a file name, the last word) survives.

/** `C:\Users\name\x`, `/home/name/x`, `/Users/name/x` -> `~\x` / `~/x`. Anything else unchanged. */
export function tildeHome(text: string): string {
  return text
    .replace(/(^|[\s(])[A-Za-z]:\\Users\\[^\\\s]+(?=\\|$|[\s)])/g, "$1~")
    .replace(/(^|[\s(])\/(?:home|Users)\/[^/\s]+(?=\/|$|[\s)])/g, "$1~");
}

/**
 * Split a label for middle truncation: `[head, tail]`, where the head may be cut with an ellipsis
 * and the tail always stays. Tail = the last path segment (with its separator) for a path, else
 * the last word (with its space); capped at `maxTail` characters. A short text has no tail.
 */
export function splitForMiddle(text: string, maxTail = 24): [string, string] {
  const sep = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
  const space = text.lastIndexOf(" ");
  const cut = sep > 0 ? sep : space > 0 ? space : -1;
  if (cut <= 0 || text.length - cut > maxTail) {
    if (text.length <= maxTail) return [text, ""];
    return [text.slice(0, text.length - Math.floor(maxTail / 2)), text.slice(text.length - Math.floor(maxTail / 2))];
  }
  return [text.slice(0, cut), text.slice(cut)];
}
