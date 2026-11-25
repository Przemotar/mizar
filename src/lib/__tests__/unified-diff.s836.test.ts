// s836 point L - the unified-diff parser that lets `git diff` output reach the Edit widget's own
// renderer. The shapes below are real `git diff` / `git show` output from this repository.

import { describe, it, expect } from "vitest";
import { parseUnifiedDiff } from "../unified-diff";

const WORKTREE = `diff --git a/src/lib/demo.ts b/src/lib/demo.ts
index 1234567..89abcde 100644
--- a/src/lib/demo.ts
+++ b/src/lib/demo.ts
@@ -10,4 +10,5 @@ export function demo() {
   const a = 1;
-  return a;
+  const b = 2;
+  return a + b;
 }
@@ -40,3 +41,3 @@ export function other() {
   const x = 1;
-  return x;
+  return x * 2;
`;

describe("parseUnifiedDiff", () => {
  it("drops the ---/+++ headers and keeps the @@ line as the hunk separator", () => {
    const [file] = parseUnifiedDiff(WORKTREE);
    expect(file!.path).toBe("src/lib/demo.ts");
    expect(file!.hunks).toHaveLength(2);
    expect(file!.hunks[0]!.header.startsWith("@@ -10,4 +10,5 @@")).toBe(true);
    for (const h of file!.hunks) {
      expect(h.oldText).not.toContain("---");
      expect(h.oldText).not.toContain("+++");
      expect(h.oldText).not.toContain("@@");
    }
  });

  it("rebuilds the before/after pair of each hunk, with the file's own line numbers", () => {
    const [file] = parseUnifiedDiff(WORKTREE);
    const [first, second] = file!.hunks;
    expect(first!.oldStart).toBe(10);
    expect(first!.newStart).toBe(10);
    expect(first!.oldText.split("\n")).toEqual(["  const a = 1;", "  return a;", "}"]);
    expect(first!.newText.split("\n")).toEqual([
      "  const a = 1;",
      "  const b = 2;",
      "  return a + b;",
      "}",
    ]);
    expect(second!.oldStart).toBe(40);
    expect(second!.newStart).toBe(41);
  });

  it("counts the +/- lines", () => {
    const [file] = parseUnifiedDiff(WORKTREE);
    expect(file!.added).toBe(3);
    expect(file!.removed).toBe(2);
  });

  it("handles a NEW file (`git show HEAD --` shape) and the no-newline marker", () => {
    const created = `diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..e69de29
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+first
+second
\\ No newline at end of file
`;
    const [file] = parseUnifiedDiff(created);
    expect(file!.path).toBe("new.txt");
    expect(file!.hunks[0]!.oldText).toBe("");
    expect(file!.hunks[0]!.newText).toBe("first\nsecond");
    expect(file!.added).toBe(2);
  });

  it("a diff with no hunks yields nothing to draw (never an empty frame)", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
    expect(parseUnifiedDiff("diff --git a/x b/x\nindex 111..222 100644\n")).toEqual([]);
  });

  it("a payload line starting with - or + inside the text is content, not a marker", () => {
    const tricky = `--- a/x
+++ b/x
@@ -1,2 +1,2 @@
-- a yaml list item
++ a doubled plus
`;
    const [file] = parseUnifiedDiff(tricky);
    expect(file!.hunks[0]!.oldText).toBe("- a yaml list item");
    expect(file!.hunks[0]!.newText).toBe("+ a doubled plus");
  });
});
