import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { auqMenusFromToolUse, auqToolUsePayloadError, parseAuqMenu } from "@/lib/pty-auq";

// T1755 - 14 AskUserQuestion calls back to back, one per turn. One of them rendered as the
// fallback banner ("the launcher cannot read this menu") with the raw TUI below it: the previous
// question's answer echo, then option rows of the next question smeared into it.
//
// Two instruments, because the card has two sources:
//   1. the PAYLOAD path - AskUserQuestion tool_use blocks replayed through the transcript reader. A
//      menu per block with questions, and a NAMED error for a block Claude Code itself rejected
//      (`__unparsedToolInput`), never a silent zero. The blocks below have the shapes the original
//      session carried (several questions per call, multi-line descriptions, one rejected call).
//   2. the SCREEN path - the back-to-back frame captured live off a 200x50 pty (CC 2.1.273): an
//      answered question's echo sits directly above the new menu.

interface Block {
  id: string;
  name: string;
  input: unknown;
}
const blocks: Block[] = [
  {
    id: "toolu_a",
    name: "AskUserQuestion",
    input: {
      questions: [
        {
          question: "Which release form comes first?",
          header: "Release",
          multiSelect: false,
          options: [
            { label: "Private repository (Recommended)", description: "CI runs, nothing is public yet." },
            { label: "Public repository", description: "Visible to everyone from day one.\nNeeds the stranger test first." },
          ],
        },
        {
          question: "Which platform is built first?",
          header: "Platform",
          multiSelect: false,
          options: [{ label: "Windows" }, { label: "macOS", description: "Later, through CI." }],
        },
      ],
    },
  },
  {
    id: "toolu_b",
    name: "AskUserQuestion",
    input: {
      questions: [
        {
          question: "What should the report contain?",
          header: "Report",
          multiSelect: true,
          options: [
            { label: "Screenshot", description: "The window as the user saw it." },
            { label: "Last reply", description: "" },
            { label: "Session id" },
          ],
        },
      ],
    },
  },
  {
    id: "toolu_rejected",
    name: "AskUserQuestion",
    input: { __unparsedToolInput: '{"questions": [{"question": "Unterminated' },
  },
];

describe("T1755 - AskUserQuestion payloads replayed", () => {
  it("has every block, all but the rejected one answerable", () => {
    expect(blocks.length).toBe(3);
    expect(blocks.filter((b) => auqToolUsePayloadError(b.input) === null).length).toBe(2);
  });

  it("renders a menu per answerable block, with the payload's option order and descriptions", () => {
    let menus = 0;
    let fallbacks = 0;
    for (const b of blocks) {
      const built = auqMenusFromToolUse(b.input);
      const questions = ((b.input as { questions?: unknown[] })?.questions ?? []) as {
        options?: { label: string; description?: string }[];
      }[];
      if (!built.length) {
        fallbacks++;
        continue;
      }
      expect(built.length, `block ${b.id} question count`).toBe(questions.length);
      built.forEach((m, qi) => {
        const opts = questions[qi]!.options ?? [];
        expect(m.options.map((o) => o.label), `block ${b.id} q${qi} order`).toEqual(
          opts.map((o) => o.label),
        );
        // the description is what the owner reads to choose - it may never be dropped
        opts.forEach((o, oi) => {
          if (o.description?.trim()) expect(m.options[oi]!.desc, `block ${b.id} q${qi} o${oi}`).toBe(o.description);
        });
        expect(m.header.length, `block ${b.id} q${qi} header`).toBeGreaterThan(0);
        expect(m.options.some((o) => o.selected), "a card must have a caret to drive from").toBe(true);
      });
      menus++;
    }
    expect(menus, "menus built from the payload").toBe(2);
    expect(fallbacks, "payloads that produced nothing").toBe(1);
  });

  it("names the reason for the one payload Claude Code rejected (EARS: log the parse error)", () => {
    const bad = blocks.filter((b) => auqToolUsePayloadError(b.input) !== null);
    expect(bad.length).toBe(1);
    expect(bad[0]!.id).toBe("toolu_rejected");
    expect(auqToolUsePayloadError(bad[0]!.input)).toBe("unparsed-tool-input");
    // and it is not a card: Claude Code answered that call itself with an InputValidationError, so
    // there is no question waiting for the user.
    expect(auqMenusFromToolUse(bad[0]!.input)).toEqual([]);
  });

  it("classifies the shapes a payload can be wrong in", () => {
    expect(auqToolUsePayloadError(null)).toBe("no-input");
    expect(auqToolUsePayloadError({})).toBe("no-questions");
    expect(auqToolUsePayloadError({ questions: [] })).toBe("no-questions");
    expect(auqToolUsePayloadError({ questions: [{ question: "Q?", options: [] }] })).toBe("no-options");
    expect(auqToolUsePayloadError({ questions: [{ question: "Q?", options: [{ label: "A" }] }] })).toBeNull();
  });
});

describe("T1755 — back to back on the screen path", () => {
  const screen = parseFixtureFile(
    readFileSync(resolve(__dirname, "../tui-fixtures", "auq-back-to-back.txt"), "utf8"),
    "auq-back-to-back.txt",
  ).lines;

  it("parses the SECOND question cleanly", () => {
    const menu = parseAuqMenu(screen);
    expect(menu).not.toBeNull();
    expect(menu!.header).toBe("Which colour?");
    expect(menu!.options.map((o) => o.label)).toEqual([
      "Red",
      "Green",
      "Blue",
      "Type something.",
      "Chat about this",
    ]);
    expect(menu!.options[0]!.selected).toBe(true);
  });

  it("carries zero rows from the question that was already answered", () => {
    const menu = parseAuqMenu(screen)!;
    const body = [menu.header, menu.preamble ?? "", menu.pendingText ?? ""].join("\n");
    // Claude Code's own echo of the PREVIOUS answer, and the answer itself
    expect(body).not.toContain("User answered");
    expect(body).not.toContain("Which fruit?");
    expect(body).not.toContain("Apple");
    expect(body).not.toContain("⎿");
  });
});
