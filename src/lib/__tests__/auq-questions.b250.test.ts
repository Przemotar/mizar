// B250 A5 / A8 / A19 (QA run 2026-10-19 against real Claude Code 2.1.303, cases C06, C09, C15, C17).
//
// A5: the message read off the screen above a waiting card was drawn again when the transcript
// already had it (C06), and Claude Code's own status block `● Entered plan mode` plus a bare
// `Thought for 3s` were read as Claude's message (C15).
// A8: the review step of a multi-question form lists the answers it will submit; the card did not
// read them (and read the list as Claude's message instead).
// A19: "Tab to amend" is offered only where Claude Code's footer offers it.
//
// The screens are Claude Code's own, as the run captured them; paths and session links neutralised.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu, parseReviewAnswers } from "../pty-auq";
import { assistantTextSinceLastPrompt, pendingTextAlreadyShown } from "../pending-text-shown";
import type { RenderedMessage } from "../claude-session";

function fixture(name: string): string[] {
  const raw = readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8");
  return raw.slice(raw.indexOf("\n---\n") + 5).replace(/\n$/, "").split("\n");
}

const RULE = "─".repeat(60);
const DASH = "╌".repeat(60);

/** C15 07-after: plan mode entered, the plan approved, then the Write permission. */
const C15 = [
  "",
  "❯ Call the EnterPlanMode tool. Then, without reading any file, call ExitPlanMode with this plan: '1. Create plan-out.txt containing the word done.'",
  "",
  "● Entered plan mode",
  "  Claude is now exploring and designing an implementation approach.",
  "",
  "  Thought for 3s",
  "",
  "● Updated plan",
  "  ⎿  /plan to preview",
  "",
  "● User approved Claude's plan",
  "  ⎿  Plan saved to: /mock/plans/alpha.md · /plan to edit",
  "     1. Create plan-out.txt containing the word done.",
  "",
  "  Thought for 3s",
  "",
  "● Write(plan-out.txt)",
  "",
  RULE,
  " Create file",
  " plan-out.txt",
  DASH,
  "  1 done",
  DASH,
  " Do you want to create plan-out.txt?",
  " ❯ 1. Yes",
  "   2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)",
  "   3. No",
  "",
  " Esc to cancel · Tab to amend",
];

/** C06 04-after: Claude's message, then a subagent's permission prompt while both agents run. */
const C06_MESSAGE =
  "I started two general-purpose subagents in parallel. One runs echo one > one.txt and the other runs echo two > two.txt, each with the Bash tool and nothing else. They're still running, and I'll";
const C06 = [
  "❯ In ONE message, call the Agent tool twice in parallel to start two general-purpose subagents.",
  "",
  "● 2 background agents launched (↓ to manage)",
  "   ├ Write one.txt",
  "   └ Write two.txt",
  "",
  `● ${C06_MESSAGE}`,
  "  report back when both finish.",
  "",
  "✻ Waiting for 2 background agents to finish",
  "",
  RULE,
  " Bash command · from the general-purpose agent                                   1 of 2",
  " Tip: auto mode handles these prompts for you — choose \"switch to auto mode\" below",
  " Write one to one.txt",
  DASH,
  " echo one > one.txt",
  DASH,
  " Do you want to proceed?",
  "   1. Yes",
  "   2. Yes, and always allow access to /mock/qa-run/C06 from this project",
  " ❯ 3. Yes, and switch to auto mode · auto mode handles these prompts for you",
  "   4. No",
  "",
  " Esc to cancel · ctrl+x ctrl+k twice to stop background agents",
];

describe("B250 A5 - screen chrome is never Claude's message", () => {
  it("C15: `Entered plan mode` and `Thought for 3s` above a permission are not a message", () => {
    const m = parseAuqMenu(C15)!;
    expect(m.source).toBe("permission");
    expect(m.pendingText).toBeUndefined();
  });

  it("a real message keeps its words, the thinking row between its paragraphs drops out", () => {
    const m = parseAuqMenu([
      "❯ pick one",
      "",
      "● First paragraph of the reply.",
      "",
      "  Thought for 2s",
      "",
      "  Second paragraph of the reply.",
      "",
      RULE,
      " Which fruit?",
      "",
      " ❯ 1. Apple",
      "   2. Pear",
      "",
      " Enter to select · ↑/↓ to navigate · Esc to cancel",
    ])!;
    expect(m.pendingText).toBe("First paragraph of the reply.\n\n\nSecond paragraph of the reply.");
  });
});

describe("B250 A5 - the screen's message is shown once", () => {
  it("C06: the message the transcript already holds counts as shown (wrapped, markdown, cut)", () => {
    const m = parseAuqMenu(C06)!;
    expect(m.pendingText).toContain("I started two general-purpose subagents");
    const transcript =
      "I started two general-purpose subagents in parallel. One runs `echo one > one.txt` and the other runs `echo two > two.txt`, each with the Bash tool and nothing else. They're still running, and I'll report back when both finish.";
    expect(pendingTextAlreadyShown(m.pendingText!, transcript)).toBe(true);
    expect(pendingTextAlreadyShown(m.pendingText!, "Something else entirely, written before.")).toBe(false);
    expect(pendingTextAlreadyShown(m.pendingText!, "")).toBe(false);
  });

  it("only the assistant text since his last own prompt counts", () => {
    const msg = (role: RenderedMessage["role"], text: string, originLabel?: string): RenderedMessage => ({
      id: `${role}-${text}`,
      role,
      contentBlocks: [{ type: "text", text }],
      timestamp: 0,
      finalized: true,
      ...(originLabel ? { originLabel } : {}),
    });
    const text = assistantTextSinceLastPrompt([
      msg("assistant", "old reply"),
      msg("user", "new prompt"),
      msg("assistant", "new reply"),
      msg("user", "a task notification", "task"),
      msg("assistant", "after the notification"),
    ]);
    expect(text).toBe("new reply\nafter the notification");
  });
});

describe("B250 A8 - the review step's answers", () => {
  const REVIEW = fixture("auq-review-2.1.284.txt");

  it("reads every question with its answer, and no message", () => {
    const m = parseAuqMenu(REVIEW)!;
    expect(m.header).toBe("Ready to submit your answers?");
    expect(m.review).toEqual([
      { question: "Which colour for the header?", answer: "Blue" },
      { question: "How big is the font?", answer: "Small" },
      { question: "Which extras do we add?", answer: "Icons, Shadows" },
    ]);
    expect(m.pendingText).toBeUndefined();
    // The tab bar sits above the list, further up than a question's own block.
    expect(m.tabTitles).toEqual(["Colour", "Size", "Extras"]);
  });

  it("joins a question or an answer Claude Code wrapped", () => {
    const rows = ["Review your answers", "", " ● Which one", "   of these?", "   → A long", "     answer", "", "Ready to submit your answers?", "", "❯ 1. Submit answers"];
    expect(parseReviewAnswers(rows, 9).answers).toEqual([{ question: "Which one of these?", answer: "A long answer" }]);
  });
});

describe("B250 A19 - Tab to amend only where Claude Code offers it", () => {
  it("a footer with `Tab to amend` marks the permission; 2.1.303's Bash prompt does not", () => {
    expect(parseAuqMenu(C15)!.permission?.amend).toBe(true);
    expect(parseAuqMenu(fixture("permission-bash-2.1.303.txt"))!.permission?.amend).toBeUndefined();
    expect(parseAuqMenu(C06)!.permission?.amend).toBeUndefined();
  });
});
