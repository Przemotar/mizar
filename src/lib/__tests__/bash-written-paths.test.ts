import { describe, it, expect } from "vitest";
import { parseBashWrittenPaths } from "@/lib/bash-written-paths";

// s836 point 4 (owner decision 2a): a pattern per shape, and a negative control for each trap.

describe("parseBashWrittenPaths (s836 point 4)", () => {
  it("sed -i, GNU form", () => {
    expect(parseBashWrittenPaths("sed -i 's/a/b/' src/app.ts")).toEqual(["src/app.ts"]);
  });

  it("sed -i, BSD form with an empty backup suffix", () => {
    expect(parseBashWrittenPaths("sed -i '' 's/a/b/' src/app.ts")).toEqual(["src/app.ts"]);
  });

  it("redirection, truncating and appending", () => {
    expect(parseBashWrittenPaths("echo hi > out.txt")).toEqual(["out.txt"]);
    expect(parseBashWrittenPaths("echo hi >> log.txt")).toEqual(["log.txt"]);
    expect(parseBashWrittenPaths("build 2> errors.log")).toEqual(["errors.log"]);
  });

  it("tee, with and without -a", () => {
    expect(parseBashWrittenPaths("echo hi | tee out.txt")).toEqual(["out.txt"]);
    expect(parseBashWrittenPaths("echo hi | tee -a out.txt other.txt")).toEqual([
      "out.txt",
      "other.txt",
    ]);
  });

  // s837 point 10 (owner, shot 3): a commit RECORDS files, it does not write them. Counting its
  // pathspec turned a turn that created one file and sed-ed one more into "Edited 17 files".
  it("a commit's pathspec is not a write", () => {
    expect(parseBashWrittenPaths("git commit -F msg -- a/one.ts b/two.ts")).toEqual([]);
    // …and the redirect in the same command still is.
    expect(parseBashWrittenPaths("git commit -F msg -- a/one.ts > out.log")).toEqual(["out.log"]);
  });

  it("cat > file <<EOF (the heredoc write)", () => {
    expect(parseBashWrittenPaths("cat > notes.md <<'EOF'\nhello\nEOF")).toEqual(["notes.md"]);
  });

  it("several commands on one line, in order, deduped", () => {
    expect(
      parseBashWrittenPaths("echo a > one.txt && sed -i 's/x/y/' two.txt && echo b >> one.txt"),
    ).toEqual(["one.txt", "two.txt"]);
  });

  // Negative controls - the card names these explicitly.
  it("/dev/null is not a file the operator edited", () => {
    expect(parseBashWrittenPaths("grep foo src > /dev/null")).toEqual([]);
  });

  it("a `>` INSIDE a quoted argument is not a redirect", () => {
    expect(parseBashWrittenPaths('echo "a > b"')).toEqual([]);
    expect(parseBashWrittenPaths("echo 'x >> y'")).toEqual([]);
  });

  it("does NOT guess from a python / node script argument (decision 2a)", () => {
    expect(parseBashWrittenPaths("python3 tools/fix.py src/app.ts")).toEqual([]);
    expect(parseBashWrittenPaths("node scripts/build.mjs out/bundle.js")).toEqual([]);
  });

  it("a plain read command writes nothing", () => {
    expect(parseBashWrittenPaths("cat src/app.ts")).toEqual([]);
    expect(parseBashWrittenPaths("ls -la")).toEqual([]);
    expect(parseBashWrittenPaths("")).toEqual([]);
  });
});

// s837 point 5 (owner, screenshot 1): one command produced TWO "Wrote" rows, both naming a file
// that does not exist - `checks-$SID.txt` with the variable unexpanded, the second one with
// the subshell's `)` glued to the end.
describe("parseBashWrittenPaths — s837 point 5", () => {
  /** A start-up command of the shape that produced the bug (paths neutralised). */
  const SESSION_INIT =
    'date && git fetch --all --prune 2>&1 | tail -2; git status --short | head; ' +
    "git stash list | head -2; SID=$(python3 scripts/next-id.py 2>&1 | tail -1); " +
    'echo "SID=$SID"; (bash scripts/checks.sh > ' +
    "logs/checks-$SID.txt 2>&1; " +
    'echo "EXIT=$?" >> logs/checks-$SID.txt) &\necho started';

  it("names no file at all for it — every candidate carries an unexpanded variable", () => {
    const paths = parseBashWrittenPaths(SESSION_INIT);
    expect(paths).toEqual([]);
    expect(paths.some((p) => p.includes("$"))).toBe(false);
    expect(paths.some((p) => p.includes(")"))).toBe(false);
  });

  it("a subshell's closing paren is not part of the file name", () => {
    expect(parseBashWrittenPaths("(echo hi > out.txt)")).toEqual(["out.txt"]);
    expect(parseBashWrittenPaths("(build >> logs/run.log) &")).toEqual(["logs/run.log"]);
  });

  it("a path the shell still has to expand is not a fact, so it is not printed", () => {
    expect(parseBashWrittenPaths("echo hi > logs/run-$SID.txt")).toEqual([]);
    expect(parseBashWrittenPaths("echo hi > logs/${NAME}.txt")).toEqual([]);
    expect(parseBashWrittenPaths("echo hi > logs/$(date +%F).txt")).toEqual([]);
    expect(parseBashWrittenPaths("echo hi > logs/`date`.txt")).toEqual([]);
  });

  it("the same file written twice is one row", () => {
    expect(parseBashWrittenPaths("(echo a > out.txt; echo b >> out.txt)")).toEqual(["out.txt"]);
  });

  // s837 point 27 (owner, shot 13, 09:21) — one `sed -i` printed EIGHT "Wrote <word>" rows, one
  // per token of its own expression, because a `;` inside the quoted script cut the command in
  // half and the words of the tail fragment were read as files.
  describe("an in-place edit names the file, never the words of its expression", () => {
    it("a separator inside the quoted script is text, not a command boundary", () => {
      expect(
        parseBashWrittenPaths(
          "sed -i '' 's/^1\\. \\*\\*Review TODAY; by 12:00\\*\\*/1. **Review**/' notes/plan-2026-09-15.md",
        ),
      ).toEqual(["notes/plan-2026-09-15.md"]);
    });

    it("a pipe inside the expression does not split it either", () => {
      expect(
        parseBashWrittenPaths("sed -i 's/a|b/c/' notes/plan.md"),
      ).toEqual(["notes/plan.md"]);
    });

    it("a bare word is never a written file", () => {
      // Whatever the quoting does, only path-shaped tokens can be claimed.
      expect(parseBashWrittenPaths("sed -i s/a/b/ follow-up TODAY plan.md")).toEqual(["plan.md"]);
    });

    it("perl -pi is the same shape and gets the same treatment", () => {
      expect(parseBashWrittenPaths("perl -pi -e 's/a;b/c/' src/app.ts")).toEqual(["src/app.ts"]);
    });

    it("a heredoc into an interpreter still claims nothing", () => {
      expect(parseBashWrittenPaths("python3 - <<'EOF'\nprint('hi')\nEOF")).toEqual([]);
    });
  });
});

// B582: a heredoc body is text, not commands, and the `>` of a comparison is not a redirect.
describe("parseBashWrittenPaths — B582", () => {
  it("B582: names no file from a heredoc body, an arithmetic test or a [[ ]] test", () => {
    // review: a quoted delimiter with a hyphen is still a heredoc
    expect(parseBashWrittenPaths("cat > p.txt <<'END-OF-FILE'\n> Note: x\nEND-OF-FILE")).toEqual(["p.txt"]);
    expect(
      parseBashWrittenPaths("cat > README.md <<'EOF'\n# Title\n> Note: x\nEOF\necho done > out.txt"),
    ).toEqual(["README.md", "out.txt"]);
    expect(
      parseBashWrittenPaths(
        `git commit -m "$(cat <<'EOF'\nfix: a > b\n\nCo-Authored-By: x\nEOF\n)"`,
      ),
    ).toEqual([]);
    expect(parseBashWrittenPaths("if (( n > 5 )); then echo hi; fi")).toEqual([]);
    expect(parseBashWrittenPaths("[[ a > b ]] && echo yes")).toEqual([]);
  });

  it("B582 review: a comment's apostrophe and a quoted `<<` swallow nothing", () => {
    expect(parseBashWrittenPaths("# don't touch the lock\nsed -i 's/a/b/' conf.txt")).toEqual(["conf.txt"]);
    expect(parseBashWrittenPaths("# don't\necho a | tee log.txt")).toEqual(["log.txt"]);
    expect(parseBashWrittenPaths("# it's a note\ncat > a.md <<'EOF'\n> Note: x\nEOF")).toEqual(["a.md"]);
    expect(parseBashWrittenPaths('echo "use <<EOF to start" > notes.txt\necho hi > b.txt')).toEqual(["notes.txt", "b.txt"]);
    expect(parseBashWrittenPaths('node -e "console.log(1 << x)" > o.txt\necho hi > b.txt')).toEqual(["o.txt", "b.txt"]);
    expect(parseBashWrittenPaths('sed -i "s/<<TODO>>//" f.txt\necho hi > b.txt')).toEqual(["f.txt", "b.txt"]);
  });
});
