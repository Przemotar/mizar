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

export interface DiffFileChange {
  /** Path as the diff names it, `a/` / `b/` prefixes stripped. `null` when it names none. */
  path: string | null;
  hunks: DiffHunk[];
  added: number;
  removed: number;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Lines git prints ABOUT the diff rather than as part of it. */
function isMetaLine(line: string): boolean {
  return (
    line.startsWith("diff --git ") ||
    line.startsWith("index ") ||
    line.startsWith("new file mode") ||
    line.startsWith("deleted file mode") ||
    line.startsWith("old mode") ||
    line.startsWith("new mode") ||
    line.startsWith("similarity index") ||
    line.startsWith("rename from") ||
    line.startsWith("rename to") ||
    line.startsWith("Binary files ") ||
    line.startsWith("GIT binary patch")
  );
}

function stripPrefix(path: string): string {
  const cleaned = path.trim().replace(/\t.*$/, "");
  return cleaned.replace(/^[ab]\//, "");
}

/**
 * Parse `git diff` / `git show` output. Returns one entry per file, each with its hunks.
 *
 * Empty input, or input with no `@@` header at all, yields an empty array - "nothing to draw",
 * which the caller renders as the stated reason, never as an empty diff frame that reads as
 * "no change".
 */
export function parseUnifiedDiff(text: string): DiffFileChange[] {
  const files: DiffFileChange[] = [];
  let file: DiffFileChange | null = null;
  let hunk: DiffHunk | null = null;
  const oldLines: string[] = [];
  const newLines: string[] = [];

  const closeHunk = () => {
    if (!hunk) return;
    hunk.oldText = oldLines.join("\n");
    hunk.newText = newLines.join("\n");
    file?.hunks.push(hunk);
    hunk = null;
    oldLines.length = 0;
    newLines.length = 0;
  };
  const ensureFile = () => {
    if (!file) {
      file = { path: null, hunks: [], added: 0, removed: 0 };
      files.push(file);
    }
    return file;
  };

  // A trailing newline is the file ending, not an empty context line - splitting leaves one empty
  // element that would otherwise be appended to both sides of the last hunk.
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      closeHunk();
      file = { path: null, hunks: [], added: 0, removed: 0 };
      files.push(file);
      const m = /^diff --git (\S+) (\S+)/.exec(line);
      if (m) file.path = stripPrefix(m[2]!);
      continue;
    }
    if (isMetaLine(line)) continue;
    if (line.startsWith("--- ")) continue; // the file name lives in the row above the diff
    if (line.startsWith("+++ ")) {
      const named = stripPrefix(line.slice(4));
      if (named && named !== "/dev/null") ensureFile().path = named;
      continue;
    }
    const m = HUNK.exec(line);
    if (m) {
      closeHunk();
      ensureFile();
      hunk = {
        oldStart: Number(m[1]),
        newStart: Number(m[3]),
        header: line,
        oldText: "",
        newText: "",
      };
      continue;
    }
    if (!hunk) continue; // preamble noise (commit headers from `git show`, blank lines)
    if (line.startsWith("\\")) continue; // "\ No newline at end of file"
    const body = line.slice(1);
    if (line.startsWith("+")) {
      newLines.push(body);
      ensureFile().added += 1;
    } else if (line.startsWith("-")) {
      oldLines.push(body);
      ensureFile().removed += 1;
    } else {
      // A context line (leading space) - and a genuinely empty line, which git writes as "".
      oldLines.push(body);
      newLines.push(body);
    }
  }
  closeHunk();
  return files.filter((f) => f.hunks.length > 0);
}
