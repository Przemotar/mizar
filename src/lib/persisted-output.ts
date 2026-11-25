// s797 — when a tool's output is too big, Claude Code does not send it: it writes the output to a
// file and puts a NOTE in its place. The launcher rendered that note as if it were the output, so
// the operator got a wall of text whose first useful line is a Windows path he then has to copy out
// by hand and open somewhere else. The actual result of his command is one click away and the UI
// gives him no click.
//
// The note's shape, captured from this machine's transcripts (81 occurrences across 37 files):
//
//   <persisted-output>
//   Output too large (51.5KB). Full output saved to: C:\Users\…\tool-results\b3aibrp9p.txt
//
//   Preview (first 2KB):
//   <the first 2KB of the real output>
//   </persisted-output>
//
// Parsing it turns a dead path into a link and the preview into the thing on screen.
//
// Written tolerantly on purpose: this is another program's message format, so anything unrecognised
// returns null and the caller falls back to rendering the raw text — the same bytes as before, never
// worse than today. A parser that guessed here would hide output instead of surfacing it.

export interface PersistedOutput {
  /** Size exactly as Claude Code phrased it (e.g. "51.5KB") — not re-derived, not re-formatted. */
  size: string | null;
  /** Absolute path to the file holding the FULL output. */
  path: string;
  /** The inline excerpt, already stripped of the wrapper and its headings. */
  preview: string;
}

const WRAPPER = /<persisted-output[^>]*>([\s\S]*?)<\/persisted-output>/;
// "Full output saved to: <path>" — the path runs to end-of-line (Windows paths contain spaces).
const SAVED_TO = /Full output saved to:\s*(.+?)\s*$/m;
const SIZE = /Output too large\s*\(([^)]+)\)/;
const PREVIEW_HEAD = /^Preview[^\n]*:\s*$/m;

export function parsePersistedOutput(content: string): PersistedOutput | null {
  // Cheap early-out on the SENTENCE, not on the tag: the same note has been seen without its
  // wrapper, and anchoring on the tag would make this fix disappear the day the tags are dropped.
  if (!content || !content.includes("Full output saved to")) return null;
  const wrapped = WRAPPER.exec(content);
  const body = wrapped ? wrapped[1] : content;

  const saved = SAVED_TO.exec(body);
  if (!saved) return null;
  const path = saved[1].trim();
  if (!path) return null;

  const size = SIZE.exec(body)?.[1]?.trim() ?? null;

  // Everything after the "Preview (first 2KB):" heading is the excerpt. With no heading there is
  // no preview — the note alone is not output, and pretending otherwise would be the same lie in a
  // new place.
  let preview = "";
  const head = PREVIEW_HEAD.exec(body);
  if (head && head.index !== undefined) {
    preview = body.slice(head.index + head[0].length).replace(/^\n+/, "").trimEnd();
  }

  return { size, path, preview };
}
