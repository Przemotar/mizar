// s825-fix2 C6 — Claude Code's `!` bash mode, as it actually arrives.
//
// Typing `!echo hello` runs the command locally and writes THREE things into the transcript, all
// as `user`-role rows: the operator's own `!echo hello` line, then
// `<bash-input>echo hello</bash-input>`, then
// `<bash-stdout>hello</bash-stdout><bash-stderr></bash-stderr>`.
//
// The s825 parity sweep measured the consequence: CC ran the command (both rows are in the JSONL),
// and the rich view showed only the blue `!echo hello-s825-bang` bubble — no command line, no
// output block. The data was already there; nothing classified it. Worse, rendered as-is these
// rows would wear the operator's own bubble and read as if he had typed raw XML.
//
// Pure and parser-only on purpose: the renderer is a thin component over this verdict, and the
// verdict is pinned by fixtures taken verbatim from the sweep's transcript.

export type BashModeRow =
  /** `<bash-input>…</bash-input>` — the command CC ran. */
  | { kind: "input"; command: string }
  /** `<bash-stdout>…</bash-stdout><bash-stderr>…</bash-stderr>` — its output. */
  | { kind: "output"; stdout: string; stderr: string };

const INPUT_RE = /^\s*<bash-input>([\s\S]*?)<\/bash-input>\s*$/;
const STDOUT_RE = /<bash-stdout>([\s\S]*?)<\/bash-stdout>/;
const STDERR_RE = /<bash-stderr>([\s\S]*?)<\/bash-stderr>/;

/** Classify one user-role transcript row. `null` = an ordinary message, render it as usual. */
export function parseBashModeRow(text: string): BashModeRow | null {
  if (!text || !text.includes("<bash-")) return null;
  const input = text.match(INPUT_RE);
  if (input) return { kind: "input", command: input[1]!.trim() };
  const stdout = text.match(STDOUT_RE);
  const stderr = text.match(STDERR_RE);
  if (!stdout && !stderr) return null;
  // Guard against prose that merely QUOTES these tags: an output row is the tags and nothing else.
  const remainder = text
    .replace(STDOUT_RE, "")
    .replace(STDERR_RE, "")
    .trim();
  if (remainder) return null;
  return {
    kind: "output",
    stdout: stdout ? stdout[1]! : "",
    stderr: stderr ? stderr[1]! : "",
  };
}
