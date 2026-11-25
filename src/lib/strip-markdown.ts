// T604 session 249: best-effort markdown → plain text, for the "copy without md"
// option on a message. Not a full parser — strips the common syntax agents emit.
//
// B62 (2026-10-05): it is also the one-line preview of a collapsed intermediate message, where
// identifiers are everywhere - and it ate their underscores (`health_pull_x` -> `healthpullx`),
// inside backticks too. Code keeps its text verbatim now (fenced bodies and inline spans are set
// aside before anything is stripped), and `_` is emphasis only at a word boundary, as CommonMark
// has it: an underscore inside a word never opens or closes emphasis.

const WORD = "[\\p{L}\\p{N}_]";
const UNDER_STRONG = new RegExp(`(^|[^\\p{L}\\p{N}_])__(.+?)__(?!${WORD})`, "gmu");
const UNDER_EM = new RegExp(`(^|[^\\p{L}\\p{N}_])_(.+?)_(?!${WORD})`, "gmu");

export function stripMarkdown(md: string): string {
  // Code is set aside first and put back last, untouched by every rule below.
  // A private-use character marks a kept span: it never occurs in a message, and it is no control
  // character (the lint rule against those in a regex).
  const kept: string[] = [];
  const keep = (s: string) => `${kept.push(s) - 1}`;
  let inFence = false;
  let t = md
    .split("\n")
    .map((line) => {
      // Code fences: drop the ``` / ```lang lines, keep the inner code.
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        return "";
      }
      if (inFence) return keep(line);
      // Inline code backticks: the content stays, verbatim.
      return line.replace(/`([^`]+)`/g, (_m, code: string) => keep(code));
    })
    .join("\n");
  // Images ![alt](url) → alt (before links, since images start with [ too).
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  // Links [text](url) → text.
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  // ATX headers: leading #'s.
  t = t.replace(/^#{1,6}\s+/gm, "");
  // Blockquote markers.
  t = t.replace(/^\s*>\s?/gm, "");
  // List markers (unordered then ordered).
  t = t.replace(/^\s*[-*+]\s+/gm, "");
  t = t.replace(/^\s*\d+\.\s+/gm, "");
  // Bold / italic / strikethrough (double markers first).
  t = t.replace(/\*\*(.*?)\*\*/g, "$1");
  t = t.replace(UNDER_STRONG, "$1$2");
  t = t.replace(/\*(.*?)\*/g, "$1");
  t = t.replace(UNDER_EM, "$1$2");
  t = t.replace(/~~(.*?)~~/g, "$1");
  t = t.replace(/(\d+)/g, (_m, i: string) => kept[Number(i)] ?? "");
  return t.trim();
}
