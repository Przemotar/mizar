// B726 (report 2026-11-30-2255): Claude Code's /chrome dialog showed only in the raw terminal. The
// screen below is the report's raw terminal (Claude Code 2.1.332), row for row (the reply above it
// put in neutral words).
import { describe, expect, it } from "vitest";
import { dialogClosePlan, dialogSelectPlan, parseDialogTui } from "@/lib/pty-dialog-tui";

const CHROME = [
  "Once it is connected, the extension asks for this site the first time;",
  "click Allow.",
  "",
  "✻ Sautéed for 38s · done 22:44",
  "────────────────────────────────────────────────────────────────────────",
  "",
  "Claude in Chrome",
  "",
  "Let Claude use your Chrome browser: open sites, fill forms, take",
  "screenshots, and read console logs and network requests.",
  "",
  "Status:     ○not enabled in this session",
  "Extension:  ✓ installed",
  "By default: ○off",
  "",
  "> Manage permissions",
  "  Reconnect extension",
  "  Turn on by default",
  "",
  "For one session, start with claude --chrome or claude --no-chrome. Claude",
  "Code asks before Claude acts on a site, unless your permission mode or a",
  "rule in /permissions answers for you.",
  "",
  "Learn more: https://code.claude.com/docs/en/chrome",
  "",
  "↑/↓ to navigate · Enter to select · Esc to close",
];

describe("B726: a Claude Code dialog with unnumbered choices becomes a card", () => {
  it("reads /chrome's dialog: title, status rows, the three choices with the caret, the note", () => {
    const s = parseDialogTui(CHROME);
    expect(s).not.toBeNull();
    expect(s!.title).toBe("Claude in Chrome");
    expect(s!.body).toContain("Status:     ○not enabled in this session");
    expect(s!.body).toContain("Extension:  ✓ installed");
    expect(s!.options).toEqual([
      { pos: 0, label: "Manage permissions", selected: true },
      { pos: 1, label: "Reconnect extension", selected: false },
      { pos: 2, label: "Turn on by default", selected: false },
    ]);
    expect(s!.after.at(-1)).toBe("Learn more: https://code.claude.com/docs/en/chrome");
    expect(s!.footer).toBe("↑/↓ to navigate · Enter to select · Esc to close");
  });

  it("the card's keys: the caret moved to the choice, then Enter; Close is Esc", () => {
    expect(dialogSelectPlan(2)).toEqual([{ keys: "\x1b[B\x1b[B", delayMs: 0 }, { keys: "\r", delayMs: 150 }]);
    expect(dialogSelectPlan(0)).toEqual([{ keys: "\r", delayMs: 0 }]);
    expect(dialogSelectPlan(-1)[0]!.keys).toBe("\x1b[A");
    expect(dialogClosePlan()).toEqual([{ keys: "\x1b", delayMs: 0 }]);
  });

  it("no footer, no dialog: the same words in a reply are prose", () => {
    expect(parseDialogTui(CHROME.slice(0, -1))).toBeNull();
  });

  it("a numbered menu is a question - the AUQ reader's, never this card", () => {
    const numbered = ["Pick one", "", "❯ 1. Yes", "  2. No", "", "↑/↓ to navigate · Enter to select · Esc to close"];
    expect(parseDialogTui(numbered)).toBeNull();
  });
});

