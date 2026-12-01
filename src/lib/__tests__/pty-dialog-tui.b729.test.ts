// B729 (run task 11; measured live on Claude Code 2.1.332, B722's probe): /add-dir draws a text field
// - "Add directory to workspace", a line about it, "Directory path", a box with a hint, "Enter to add ·
// Esc to cancel". The card gets its own field and Add: the path is typed into Claude Code's field,
// then its Enter.
import { describe, expect, it } from "vitest";
import { dialogTypePlan, parseDialogTui } from "@/lib/pty-dialog-tui";

const RULE = "─".repeat(120);
const BOX = "─".repeat(116);
const ADD_DIR = [
  "❯ /add-dir", RULE,
  "  Add directory to workspace", "",
  "  Claude Code will be able to read files in this directory and make edits when auto-accept edits is on.", "",
  "  Directory path",
  `  ╭${BOX}╮`, `  │ ../other-project${" ".repeat(99)}│`, `  ╰${BOX}╯`, "",
  "  Enter to add · Esc to cancel",
  RULE,
];

describe("B729: /add-dir's path field as a card", () => {
  it("the title, the line about it, the field's label and its hint, an Add button", () => {
    const s = parseDialogTui(ADD_DIR);
    expect(s).toMatchObject({
      title: "Add directory to workspace",
      body: ["Claude Code will be able to read files in this directory and make edits when auto-accept edits is on."],
      options: [],
      enterLabel: "Add",
      input: { label: "Directory path", placeholder: "../other-project" },
    });
  });

  it("Add types the path into Claude Code's field, then its Enter", () => {
    expect(dialogTypePlan("C:/mock/beta")).toEqual([
      { keys: "C:/mock/beta", delayMs: 0 },
      { keys: "\r", delayMs: 150 },
    ]);
  });
});
