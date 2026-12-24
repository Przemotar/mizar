// B851: every reader of Claude Code's key rows asks this module, so a row reads the same in the old
// wording, in 2.1.341's lower case and in 2.1.337's order. FAILS BEFORE: on 2.1.352 a permission prompt
// read as a plain question, its tool and command lost.
import { describe, expect, it } from "vitest";
import { hintFor, isHintRow, keyHints, movesInList, offers, withoutTrailingHint } from "@/lib/cc-key-hints";
import { isBarePermissionFooter, isPermissionFooter } from "@/lib/pty-auq/permission";

describe("B851: Claude Code's key rows", () => {
  it("reads a row whatever its case, order and other hints", () => {
    for (const row of [
      " Esc to cancel · Tab to amend · ctrl+e to explain",
      " tab to amend · ctrl+x r to report unwanted prompt · esc to cancel",
    ]) {
      expect(isPermissionFooter(row), row).toBe(true);
      expect(isBarePermissionFooter(row), row).toBe(false);
      expect(isHintRow(row), row).toBe(true);
    }
    for (const row of ["Esc to cancel", "Esc to cancel · ctrl+x ctrl+k twice to stop background agents", "ctrl+x r to report unwanted prompt · esc to cancel"]) {
      expect(isBarePermissionFooter(row), row).toBe(true);
    }
    expect(isBarePermissionFooter("enter to confirm · esc to cancel")).toBe(false);
  });

  it("takes a hint off the end of a title, and keeps the count after it", () => {
    expect(withoutTrailingHint(" Bash command · from the a-b agent      ctrl+x r to report unwanted prompt · 1 of 2").replace(/\s+/g, " ")).toBe(" Bash command · from the a-b agent 1 of 2");
    expect(withoutTrailingHint(" Edit file   ctrl+x r to report unwanted prompt")).toBe(" Edit file");
    expect(withoutTrailingHint(" Bash command   1 of 3")).toBe(" Bash command   1 of 3");
  });

  it("names each key and what it does", () => {
    expect(keyHints("↑↓ to navigate · ← / → to switch · / to search · Esc/Enter/Space to close")).toEqual([
      { key: "↑/↓", does: "navigate" },
      { key: "←/→", does: "switch" },
      { key: "/", does: "search" },
      { key: "esc/enter/space", does: "close" },
    ]);
    expect(hintFor("← to go back · Esc/Enter/Space to close", "space")).toBe("close");
    expect(movesInList("↑/↓ to navigate · enter to select")).toBe(true);
    expect(offers("Enter to review · d to discard · Esc to close", { enter: "review", d: "discard", esc: ["close", "cancel"] })).toBe(true);
    expect(offers("enter to select · esc to close", { enter: "select", esc: "cancel" })).toBe(false);
  });

  it("is no reader of prose", () => {
    for (const row of ["I want to cancel the order · then go to bed", "Press the button to continue", "- a to b"]) expect(keyHints(row), row).toEqual([]);
    expect(isHintRow("ctrl+g to edit in Notepad · ~/.claude/plans/x.md · esc to cancel")).toBe(false);
    expect(isHintRow("")).toBe(false);
  });
});
