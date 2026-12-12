// B847 (the review of 12.12): the first-run reader takes Claude Code's first-run screens and nothing
// else - not /login's method screen (the login card's), not a reply that uses the same words, not a
// permission prompt drawn under such a reply.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseFixtureFile } from "@/lib/tui-drift";
import { parseFirstRunScreen } from "@/lib/pty-first-run";
import { parseLoginScreen } from "@/lib/cc-login";

const fixture = (name: string) =>
  parseFixtureFile(readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8"), name).lines;

describe("B847 - the first-run reader", () => {
  it("takes the first run's theme picker and login method", () => {
    expect(parseFirstRunScreen(fixture("first-run-theme-2.1.332.txt"))).not.toBeNull();
    expect(parseFirstRunScreen(fixture("first-run-login-2.1.332.txt"))).not.toBeNull();
  });

  it("leaves /login's method screen to the login card", () => {
    const login = fixture("login-method-2.1.326.txt");
    expect(parseLoginScreen(login.map((l) => l.trimEnd()))).not.toBeNull();
    expect(parseFirstRunScreen(login)).toBeNull();
  });

  it("does not take a reply that uses the same words, with the prompt box below it", () => {
    const screen = [
      "● Great, let's get started.",
      "",
      "  Let's get started.",
      "  Choose the text style that looks best with your terminal",
      "  Security notes:",
      "  • Claude can make mistakes.",
      "",
      "─".repeat(60),
      "❯ ",
      "─".repeat(60),
      "  ? for shortcuts",
    ];
    expect(parseFirstRunScreen(screen)).toBeNull();
  });

  it("does not take a permission prompt drawn under a reply with a lone 'Security notes:' heading", () => {
    const screen = [
      "● Review done.",
      "",
      "  Security notes:",
      "",
      "  The token is read from the environment.",
      "",
      "─".repeat(60),
      " Bash command",
      "",
      "   rm -rf build",
      "",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
    ];
    expect(parseFirstRunScreen(screen)).toBeNull();
  });

  // The second review: wrapped rows in a narrow pane; 2.1.332's numbered security notes; the
  // terminal-setup wording outside Apple Terminal.
  it("reads the theme picker wrapped in a 44-column pane", () => {
    const screen = [
      " Let's get started.",
      "",
      " Choose the text style that looks best",
      " with your terminal",
      " To change this later, run /theme",
      "",
      " ❯ ✔ Auto (match terminal)",
      "     Dark mode",
    ];
    expect(parseFirstRunScreen(screen)?.header).toMatch(/^Let's get started\./);
  });

  it("reads the numbered security notes and the terminal-setup question", () => {
    const notes = [" Security notes:", "", " 1. Claude can make mistakes.", "    You're responsible for Claude's actions", " Press Enter to continue…"];
    expect(parseFirstRunScreen(notes)).not.toBeNull();
    const setup = [" Use Claude Code's terminal setup?", "", " This changes your terminal's settings, outside Claude Code too:", " ❯ 1. Yes, use recommended settings", "   2. No, maybe later with /terminal-setup"];
    expect(parseFirstRunScreen(setup)).not.toBeNull();
  });
});
