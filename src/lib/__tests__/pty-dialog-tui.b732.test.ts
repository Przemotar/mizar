// B732 (run task 14; measured on Claude Code 2.1.332 with the probe's transcript kept): the commands the
// first probe left unopened, opened where that was safe. /theme's picker marks the current theme with
// "✔" after the caret - its other rows' labels sit two columns right of the caret row's label.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDialogTui } from "@/lib/pty-dialog-tui";

const RULE = "─".repeat(100);
const DASHES = "╌".repeat(98);
const THEME = [
  "❯ /theme", RULE,
  "  Theme", "  Choose the text style that looks best with your terminal",
  "      Auto (match terminal)", "  ❯ ✔ Dark mode", "      Light mode", "      Dark mode (colorblind-friendly)",
  "      Light mode (colorblind-friendly)", "      Dark mode (ANSI colors only)", "      Light mode (ANSI colors only)", "      New custom theme…",
  `  ${DASHES}`, "   1  function greet() {", '   2 -  console.log("Hello, World!");', '   2 +  console.log("Hello, Claude!");', "   3  }", `  ${DASHES}`,
  "   Syntax theme: Monokai Extended (ctrl+t to disable)", "  Enter to select · Esc to cancel",
];

describe("B732: the commands the first probe could not open", () => {
  it("/theme: eight themes, the current one (✔ Dark mode) selected, the preview below", () => {
    const s = parseDialogTui(THEME);
    expect(s?.title).toBe("Theme");
    expect(s?.options.map((o) => o.label)).toEqual([
      "Auto (match terminal)", "✔ Dark mode", "Light mode", "Dark mode (colorblind-friendly)",
      "Light mode (colorblind-friendly)", "Dark mode (ANSI colors only)", "Light mode (ANSI colors only)", "New custom theme…",
    ]);
    expect(s?.options[1]!.selected).toBe(true);
  });

  it("every command is classified; only those with a side effect wait, under B735, for the user's presence", () => {
    const rows = JSON.parse(readFileSync("docs/qa/cc-commands/coverage.json", "utf8")).commands as Record<string, { how: string; b?: string }>;
    expect(Object.entries(rows).filter(([, r]) => r.b === "B732")).toEqual([]);
    const waiting = Object.entries(rows).filter(([, r]) => r.how === "unverified").map(([n, r]) => [n, r.b]);
    expect(waiting.every(([, b]) => b === "B735")).toBe(true);
    expect(waiting.map(([n]) => n).sort()).toEqual(["autofix-pr", "insights", "install-github-app", "install-slack-app", "keybindings", "letter", "login", "logout", "radio", "remote-control", "security-review", "statusline", "stickers", "teleport", "ultrareview", "upgrade", "web-setup"]);
    expect(rows.theme!.how).toBe("dialog-card");
    expect(rows.bug!.how).toBe("card"); // B739: the feedback card again
    for (const n of ["btw", "cd", "fork", "reload-skills", "reload-plugins"]) expect(rows[n]!.how).toBe("transcript");
  });
});
