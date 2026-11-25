import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { parseAuqMenu, parsePendingAssistantText } from "@/lib/pty-auq";

// s842 obs 28 — "the BOOT message was not shown in the launcher pane, and the AskUserQuestion card
// was invisible until I opened a terminal next to it; until then the session looked hung".
//
// MEASURED on the audit instance (2026-09-15 23:59, CC 2.1.273, direct PTY — his own s842 session
// was a direct PTY child of the launcher too, ppid 69290, so this is his transport): while a turn
// is paused on an AskUserQuestion the session's `<uuid>.jsonl` holds the user record and nothing
// else. No assistant text, no tool_use. The pane renders from that transcript, so it has no copy
// of the message to show — and the terminal, which he opened next to it, does.
//
// The screen is the only source, and this fixture is that screen.
const lines = (name: string) =>
  parseFixtureFile(readFileSync(resolve(__dirname, "../tui-fixtures", name), "utf8"), name).lines;

describe("obs 28 — the assistant message a paused turn keeps off the transcript", () => {
  const screen = lines("auq-with-assistant-message.txt");

  it("recovers the whole message that sits above the menu", () => {
    const menu = parseAuqMenu(screen);
    expect(menu).not.toBeNull();
    expect(menu!.header).toBe("Where do we start?");
    const text = menu!.pendingText;
    expect(text, "the message must reach the card").toBeTruthy();
    // its opening line, its three bold sections and every numbered step
    expect(text).toContain("Project Status Update");
    expect(text).toContain("Current Phase:");
    expect(text).toContain("Key Metrics:");
    expect(text).toContain("Timeline Adjustments:");
    for (const n of ["1.", "2.", "3.", "4."]) expect(text).toContain(n);
    expect(text!.length).toBeGreaterThan(1200);
  });

  it("carries none of the chrome the s825 F9 walk exists to keep out", () => {
    const text = parseAuqMenu(screen)!.pendingText!;
    // the user's own prompt row, the thinking summary, the question and its options
    expect(text).not.toContain("In ONE single turn");
    expect(text).not.toMatch(/Thought for/);
    expect(text).not.toContain("Where do we start?");
    expect(text).not.toContain("Chat about this");
  });

  it("returns null rather than guessing when no assistant marker is above the menu", () => {
    const bare = ["Where do we start?", "", "❯ 1. Alpha", "  2. Beta"];
    expect(parsePendingAssistantText(bare, 2)).toBeNull();
    expect(parsePendingAssistantText([], 0)).toBeNull();
    // a one-line marker block is the question's own header, not a message
    expect(parsePendingAssistantText(["⏺ Pick one", "", "❯ 1. Alpha"], 2)).toBeNull();
  });

  it("leaves the menus that carry no message alone", () => {
    for (const name of ["auq-menu.txt", "auq-multiselect.txt"]) {
      const m = parseAuqMenu(lines(name));
      expect(m, name).not.toBeNull();
      // Either it finds a real message block or it says nothing — never chrome.
      if (m!.pendingText) expect(m!.pendingText).not.toContain("Chat about this");
    }
  });
});
