import { describe, it, expect } from "vitest";
import { parseAuqMenu, parsePendingAssistantText } from "@/lib/pty-auq";

// B86 (owner report 2026-10-07, launcher 0.1.43) - the message Claude wrote before a question was
// missing from the pane again. His raw terminal showed the shape below: the message, then ONE more
// tool call (`● Bash(git status …)` with its `⎿` result), then the question. The transcript held
// neither until the answer (as B40 measured), so the screen is the only copy - and the reader took
// the NEAREST `●` above the menu, the Bash row, stopped at its result row and returned nothing.
// Names are mock (alpha / beta); the rows are the shape of his frame.
const SCREEN = [
  "❯ Compare how alpha and beta close a session",
  "",
  "● The review is done.",
  "",
  "  Results:",
  "  - alpha: the fullest close, but it passes nothing to other agents.",
  "  - beta: no close step and no handoff.",
  "",
  "  I prepared a draft for each gap. Nothing is sent; I ask in the window what to send.",
  "",
  "● Bash(cd /c/work/alpha; git status -sb --porcelain=v1 -b | sed -n 1p)",
  "  ⎿  ## main...origin/main",
  "",
  "────────────────────────────────────────────────────────────",
  "←  ☐ Sending  ✔ Submit  →",
  "",
  "Which proposals should I send?",
  "",
  "❯ 1. [ ] alpha (Recommended)",
  "     The close step passes matters on by mail.",
  "  2. [ ] beta",
  "     A short close step.",
  "  3. [ ] Type something",
  "     Submit",
  "────────────────────────────────────────────────────────────",
  "  4. Chat about this",
  "",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
];

describe("B86 - a tool call between the message and the question", () => {
  it("recovers the message above the tool call", () => {
    const menu = parseAuqMenu(SCREEN);
    expect(menu).not.toBeNull();
    const text = menu!.pendingText;
    expect(text, "the message must reach the card").toBeTruthy();
    expect(text).toContain("The review is done.");
    expect(text).toContain("beta: no close step and no handoff.");
    expect(text).toContain("I ask in the window what to send.");
  });

  it("leaves the tool call and its result out of the message", () => {
    const text = parseAuqMenu(SCREEN)!.pendingText!;
    expect(text).not.toContain("Bash(");
    expect(text).not.toContain("## main");
  });

  it("walks past several tool calls", () => {
    const top = SCREEN.indexOf("────────────────────────────────────────────────────────────");
    const twoTools = [
      ...SCREEN.slice(0, top),
      "● Read(notes/alpha.md)",
      "  ⎿  Read 40 lines",
      "",
      ...SCREEN.slice(top),
    ];
    const text = parseAuqMenu(twoTools)!.pendingText!;
    expect(text).toContain("The review is done.");
    expect(text).not.toContain("Read(");
  });

  it("never crosses into the previous turn: a tool call right after the prompt has no message", () => {
    const rows = [
      "● An older reply, from the turn before.",
      "  It has two lines.",
      "",
      "❯ check the branch",
      "",
      "● Bash(git status -sb)",
      "  ⎿  ## main",
      "",
      "Pick one",
      "",
      "❯ 1. Alpha",
    ];
    expect(parsePendingAssistantText(rows, 8)).toBeNull();
  });

  it("still says nothing when the nearest marker is the echo of the previous answer (T1755)", () => {
    const rows = [
      "● A message from before the first question.",
      "  Second line.",
      "",
      "● User answered Claude's questions:",
      "  ⎿  · Which fruit? → Apple",
      "",
      "Which colour?",
      "",
      "❯ 1. Red",
    ];
    expect(parsePendingAssistantText(rows, 6)).toBeNull();
  });
});
