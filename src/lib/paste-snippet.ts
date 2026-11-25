// s836 point 12 (owner, 16:09) — a long paste travels as a FILE, and renders as TEXT.
//
// T1402 (s691) decided the transport and it stays: a paste too big for the one-line composer is
// written to `<temp>/claude-launcher-snippets/paste-<ts>-<n>ch.txt` and the PATH is attached to the
// prompt, because Claude Code's TUI handles a multi-line paste badly. What the owner rejected is
// the RENDER: his bubble showed the path as text - a `/var/folders/...` string where the maintainer's words
// should be. Same rule as the images in point 2: the path is transport, never content.

/** A path the launcher itself wrote for a long paste. Matched on the directory the Rust writer
 *  uses (`write_paste_snippet`) plus the file-name shape, so an unrelated .txt is never claimed. */
export function isPasteSnippetPath(path: string): boolean {
  return /claude-launcher-snippets[\\/]paste-\d+-\d+ch\.txt$/.test(path.trim());
}

/** Every snippet path in a text, plus the text with those paths removed. */
export function parsePasteSnippets(text: string): { paths: string[]; rest: string } {
  const paths: string[] = [];
  const rest = text
    .split(/\r?\n/)
    .map((line) => {
      const kept = line
        .split(/\s+/)
        .filter((tok) => {
          if (tok && isPasteSnippetPath(tok)) {
            if (!paths.includes(tok)) paths.push(tok);
            return false;
          }
          return true;
        })
        .join(" ");
      return kept.trim();
    })
    .filter((line, _i, all) => (all.length === 1 ? true : line.length > 0))
    .join("\n")
    .trim();
  return { paths, rest };
}

/**
 * T1779 (owner s847 09:08) — CLAUDE CODE'S OWN wrapper around a long composer input.
 *
 * MEASURED on his record (CC 2.1.278, `2404ffc7-….jsonl` line 31, 1 231 chars): the user row's
 * content is the STRING
 *   `\n\n<pasted_content id="43da">\n…text…\n</pasted_content id="43da">\n`
 * The CLOSE tag REPEATS the id - a generic `</pasted_content>` matcher misses it entirely, which
 * is why the tag reached the screen. Both close shapes are accepted here; the id is not required
 * to match the open tag's, because nothing downstream depends on the pairing and a stricter
 * matcher would put the raw tag back on screen the first time CC changes it.
 */
const PASTED_CONTENT_RE =
  /<pasted_content\s+id="[^"]*"\s*>([\s\S]*?)<\/pasted_content(?:\s+id="[^"]*")?\s*>/g;

/** Every `<pasted_content>` body in a text, plus the text with those blocks removed. */
export function parsePastedContent(text: string): { pastes: string[]; rest: string } {
  const pastes: string[] = [];
  const rest = text.replace(PASTED_CONTENT_RE, (_all, body: string) => {
    pastes.push(body.replace(/^\r?\n/, "").replace(/\r?\n$/, ""));
    return "";
  });
  return { pastes, rest: rest.trim() === "" ? "" : rest };
}

/** The same text with the wrapper gone and the body left in place - the normaliser's half. */
export function stripPastedContentTags(text: string): string {
  return text.replace(PASTED_CONTENT_RE, (_all, body: string) => body);
}

// B85 (owner, 2026-10-09): a paste NEVER folds - "Pasted text · 1 line" over a dictated message
// was the B15 complaint again. A `<pasted_content>` body is his message at any length, so the
// fold rule (T1779's "a 5-line paste folds", B15's paste memory) is gone; only a snippet FILE from
// before s837 still renders as a "Pasted text" block, because its words are not in the record.

/** "Pasted text · 40 lines" - the label on both surfaces (composer chip and bubble block). */
export function pasteChipLabel(lineCount: number): string {
  return `Pasted text · ${lineCount} ${lineCount === 1 ? "line" : "lines"}`;
}

/** The first `n` lines, for the collapsed preview (the owner asked for two). */
export function pastePreview(content: string, n = 2): string {
  return content.split(/\r?\n/).slice(0, n).join("\n");
}

/** Line count of a snippet's content. */
export function countLines(content: string): number {
  if (!content) return 0;
  return content.split(/\r?\n/).length;
}
