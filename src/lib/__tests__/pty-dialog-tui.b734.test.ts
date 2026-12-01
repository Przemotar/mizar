// B734 (run task 9): a typed /rewind showed Claude Code's checkpoint list only in the raw terminal.
// Its screen, as B633 measured it on 2.1.332 (rewind.ts): one block per message of his - its text,
// then the line under it - then "(current)" with the caret, then "Enter to continue · Esc to cancel".
import { describe, expect, it } from "vitest";
import { parseDialogTui, visibleDialog, dialogSelectPlan } from "@/lib/pty-dialog-tui";

const RULE = "─".repeat(120);
const REWIND = [
  "❯ /rewind", "", RULE,
  "  Rewind", "", "  Restore the code and/or conversation to the point before…", "",
  "    Add a greeting to a.txt", "    a.txt +1", "",
  "    Now make it two lines", "    No code changes", "",
  "  ❯ (current)", "",
  "  Enter to continue · Esc to cancel",
];

describe("B734: typed /rewind's list becomes the card, never while Mizar drives it", () => {
  it("one choice per message of his (text · the line under it), (current) selected", () => {
    const s = parseDialogTui(REWIND);
    expect(s?.title).toBe("Rewind");
    expect(s?.options).toEqual([
      { pos: 0, label: "Add a greeting to a.txt · a.txt +1", selected: false },
      { pos: 1, label: "Now make it two lines · No code changes", selected: false },
      { pos: 2, label: "(current)", selected: true },
    ]);
    // the first message: the caret moves two rows up, then Enter (Claude Code's confirm screen follows,
    // a numbered menu - the question card)
    expect(dialogSelectPlan(0 - 2)[0]!.keys).toBe("\x1b[A\x1b[A");
  });

  it("no card while Mizar drives the session itself (Rewind to here walks this same list with keys)", () => {
    const s = parseDialogTui(REWIND);
    expect(visibleDialog(s, true)).toBeNull();
    expect(visibleDialog(s, false)).toBe(s);
  });
});
