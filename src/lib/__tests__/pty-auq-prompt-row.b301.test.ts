// B301 (owner screenshot 2026-10-23 12:57, another agent's pane): a PERMISSION card was drawn from a
// finished turn - its title the done line, its one option his own message, which sat on Claude
// Code's prompt row (`❯ 1 yes, 3 yes, ...`) for the ~350 ms between the launcher typing it and the
// Enter. The dotless caret shape (`❯ 1  Submit answers`, s842) read that row as option 1, and a
// leftover `Esc to cancel · Tab to amend` row below made it a permission prompt; the card then held
// the send, and the message never reached the session. A dotless option is drawn with its label in
// the column after the number's gap (two spaces or more, measured); typed text has one.
import { describe, it, expect } from "vitest";
import { parseAuqMenu } from "@/lib/pty-auq";

const RULE = "─".repeat(120);

describe("B301 - his own text on the prompt row is never a menu option", () => {
  it("a numbered message on the prompt row above a leftover permission footer draws no card", () => {
    const screen = [
      "⏺ 5. The plain-words draft waits for your five picks. Show it now or after the design?",
      "",
      "✻ Sautéed for 26m 11s · done 12:57",
      "",
      RULE,
      "❯ 1 yes, 3 yes, 4 yes, 5 after the design",
      RULE,
      "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
      "Esc to cancel · Tab to amend",
    ];
    expect(parseAuqMenu(screen)).toBeNull();
  });

  it("the same message under a question footer is no option either", () => {
    const screen = [
      "✻ Sautéed for 26m 11s · done 12:57",
      "",
      RULE,
      "❯ 1 yes, 3 yes, 4 yes, 5 after the design",
      RULE,
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ];
    expect(parseAuqMenu(screen)).toBeNull();
  });

  it("the measured dotless Submit row (two spaces) still parses", () => {
    const screen = [
      "Ready to submit your answers?",
      "",
      "❯ 1  Submit answers",
      "  2. Cancel",
      "",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ];
    const m = parseAuqMenu(screen);
    expect(m?.options.map((o) => o.label)).toEqual(["Submit answers", "Cancel"]);
    expect(m?.options[0].selected).toBe(true);
  });
});

describe("B301 - the activity sensor reads the same row as the prompt box", () => {
  it("rows below the composer exclude his numbered text; a real dotless option keeps the screen", async () => {
    const { rowsBelowComposer } = await import("@/lib/pty-activity");
    const typed = ["✻ Sautéed for 26m 11s · done 12:57", "", RULE, "❯ 1 yes, 3 yes, 4 yes, 5 after the design", RULE, "Esc to cancel · Tab to amend"];
    expect(rowsBelowComposer(typed)).not.toContain("❯ 1 yes, 3 yes, 4 yes, 5 after the design");
    const submit = ["Ready to submit your answers?", RULE, "❯ 1  Submit answers", RULE, "Enter to select · Esc to cancel"];
    expect(rowsBelowComposer(submit)).toEqual(submit);
  });
});
