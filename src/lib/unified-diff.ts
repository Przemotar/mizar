// s836 point L (owner: "two different diffs, rendered differently") - the git side of ONE diff renderer.
//
// The Edit/Write widget draws a numbered diff with a gutter; a Bash edit (point H) drew the raw
// `git diff` text, headers and all, in a `<pre>`. Two renderers means the operator has to work out
// which widget he is looking at before he can read the change.
//
// This turns `git diff` output back into the same (before, after) pair the Edit widget feeds the
// renderer - one pair PER HUNK, so the line numbers stay the file's own instead of restarting at
// one. The `---`/`+++` headers are dropped (the row above the diff already names the file) and the
// `@@` line is kept as the hunk's own separator label.
//
// A hand-rolled scan, not a diff library: the input is one program's output in a fixed shape, and
// the payload lines can legally start with any character - a parser that guesses would mangle the
// one thing that matters.

export interface DiffHunk {
  /** First line number on the OLD side (1-based), from the `@@` header. */
  oldStart: number;
  /** First line number on the NEW side (1-based). */
  newStart: number;
  /** The `@@ ... @@` line verbatim - the separator label. */
  header: string;
  oldText: string;
  newText: string;
}

