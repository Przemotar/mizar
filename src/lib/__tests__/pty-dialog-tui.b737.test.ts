// B737 (run task 17; measured on Claude Code 2.1.332, B732's probe): multi-select panels with Space
// toggles - /import's "[✔] <item>" rows (a detail row under some) with "Enter to confirm", and
// /auto-mode-setup's "<label>  <value>" rows and its "Continue". A box or a value toggles with Space
// (the caret moved first); a bare row takes Enter; Confirm is Enter.
import { describe, expect, it } from "vitest";
import { dialogSelectPlan, dialogTogglePlan, parseDialogTui } from "@/lib/pty-dialog-tui";

const RULE = "─".repeat(105);
const IMPORT = [
  "❯ /import", RULE, RULE,
  "  Import to Claude Code",
  "  Found 3 importable items from Tool A, Tool B.",
  "  What do you want to import?",
  "  ❯ [✔] [Tool A] AGENTS.md (global)",
  "    [✔] [Tool B] GEMINI.md (global)",
  '    [ ] [Tool A] MCP server "alpha" (global)',
  "        /opt/alpha/bin/alpha-mcp",
  "  ↑/↓ to navigate · Space to toggle · Enter to confirm · Esc to cancel",
];
const AUTO = [
  "❯ /auto-mode-setup", RULE,
  "  Teach auto mode about your environment?",
  "  Claude Code reads this project, your recent Claude sessions, and optionally your shell history and other",
  "  repositories. Claude analyzes this data and customizes auto mode to make better decisions.",
  "    How you use Claude here     Mixed",
  "  ❯ Also scan shell history     on",
  "    Also scan your other repos  off",
  "    Continue",
  "  ↑/↓ to navigate · Space to toggle · Esc to cancel",
  `${"─".repeat(92)} alpha-session `,
];

describe("B737: Space-toggle panels as a card", () => {
  it("/import: three boxes (one off), the detail under the MCP server, Confirm", () => {
    const s = parseDialogTui(IMPORT);
    expect(s).toMatchObject({ title: "Import to Claude Code", toggle: true, enterLabel: "Confirm" });
    expect(s?.body).toEqual(["Found 3 importable items from Tool A, Tool B.", "What do you want to import?"]);
    expect(s?.options).toEqual([
      { pos: 0, label: "[Tool A] AGENTS.md (global)", selected: true, checked: true },
      { pos: 1, label: "[Tool B] GEMINI.md (global)", selected: false, checked: true },
      { pos: 2, label: '[Tool A] MCP server "alpha" (global)', selected: false, checked: false, detail: "/opt/alpha/bin/alpha-mcp" },
    ]);
  });

  it("/auto-mode-setup: rows with their values and a bare Continue; no Confirm (Enter is on Continue)", () => {
    const s = parseDialogTui(AUTO);
    expect(s?.title).toBe("Teach auto mode about your environment?");
    expect(s?.options).toEqual([
      { pos: 0, label: "How you use Claude here", selected: false, value: "Mixed" },
      { pos: 1, label: "Also scan shell history", selected: true, value: "on" },
      { pos: 2, label: "Also scan your other repos", selected: false, value: "off" },
      { pos: 3, label: "Continue", selected: false },
    ]);
    expect(s?.enterLabel).toBeUndefined();
  });

  it("the keys: a toggle moves the caret then Space; Continue moves then Enter", () => {
    expect(dialogTogglePlan(2)).toEqual([{ keys: "\x1b[B\x1b[B", delayMs: 0 }, { keys: " ", delayMs: 150 }]);
    expect(dialogTogglePlan(0)).toEqual([{ keys: " ", delayMs: 0 }]);
    expect(dialogSelectPlan(3 - 1)).toEqual([{ keys: "\x1b[B\x1b[B", delayMs: 0 }, { keys: "\r", delayMs: 150 }]);
  });
});
