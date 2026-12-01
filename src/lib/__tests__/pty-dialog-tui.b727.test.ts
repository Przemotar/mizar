import { describe, expect, it } from "vitest";
import { parseDialogTui } from "@/lib/pty-dialog-tui";

// B727 (measured live on Claude Code 2.1.332, the cc-update drive): info panels that end with a bare
// "Esc to close" - no choices, a card with the title, the rows as drawn and Close.
const RULE = "─".repeat(120);
const panel = (rows: string[]) => ["❯ /x", RULE, "", RULE, ...rows, "", "  Esc to close"];

describe("B727: an info panel with only Esc becomes a card with no choices", () => {
  it("/tasks: the title, the rows (its caret row as drawn), no choices", () => {
    const s = parseDialogTui(panel(["  Background", "", "  No tasks currently running", "", "  ❯ Earlier in this session (0)"]));
    expect(s).toEqual({ title: "Background", body: ["No tasks currently running", "❯ Earlier in this session (0)"], after: [], options: [], footer: "Esc to close" });
  });

  it("/ide and /goal", () => {
    expect(parseDialogTui(panel(["  Connect to an IDE", "", "  No available IDEs detected", "  Make sure your IDE has the Claude Code extension or plugin installed and is running."]))?.title).toBe("Connect to an IDE");
    const goal = parseDialogTui(panel(["  Goal", "", "  No goal set", "  /goal <condition> to set one"]));
    expect(goal?.body).toEqual(["No goal set", "/goal <condition> to set one"]);
  });

  it("only when Esc is the last row on screen, under a rule: the words in a reply are not a panel", () => {
    expect(parseDialogTui(["Press Esc to close the dialog when you are done.", "  Esc to close", "", "❯ next prompt", RULE])).toBeNull();
    expect(parseDialogTui(["Some reply", "", "  Esc to close"])).toBeNull();
  });
});
