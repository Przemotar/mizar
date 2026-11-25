// B149 (owner reports 2026-10-13 11:34 + 11:35): after "Continue" on a new report, Claude Code
// 2.1.296's `/feedback` shows three more screens - how much history to attach, the summary to
// submit, and the thank-you screen. The pane drew them as "The launcher cannot read this menu",
// with the PREVIOUS reply quoted as if it were the menu's message. Rows: the owner's shots
// (layout, glyphs, footers) with neutral words; the done screen's wording from the binary's strings
// (reaching it files a report, so it is not probed live).
//
// FAILS BEFORE: `parseFeedbackTui` returned null for all three; `parsePendingAssistantText` quoted
// the finished turn's reply.
import { describe, it, expect } from "vitest";
import { parseFeedbackTui, feedbackKeyPlan, feedbackSelectPlan } from "../pty-feedback-tui";
import { parsePendingAssistantText, unreadableMenuFromScreen } from "../pty-auq";

const RULE = "─".repeat(100);

const REPLY_ABOVE = [
  "⏺ Here is the text to paste into the form:",
  "",
  "  ▎ The pane title flickers when a subagent finishes. Steps: open two panes, start a",
  "  ▎ subagent in one, watch the other.",
  "",
  "  The ids are in the handoff as well.",
  "",
  "✻ Sautéed for 5s · done 11:33 AM",
  RULE,
  RULE,
];

const HISTORY = [
  ...REPLY_ABOVE,
  "",
  "   Submit feedback / bug report",
  "   How much session history should we include?",
  "   ❯ 1. This session only",
  "     2. This session + the last 24 hours",
  "     3. This session + the last 7 days",
  "   Enter to choose · Esc to cancel",
];

const CONFIRM = [
  "✻ Sautéed for 5s · done 11:33 AM",
  RULE,
  "",
  "   Submit feedback / bug report",
  "",
  "   This report will include:",
  "     - Your feedback / bug description: The pane title flickers when a subagent finishes. Steps: open two",
  "       panes, start a subagent in one, watch the other.",
  "     - Environment info: darwin, xterm-256color, v2.1.296",
  "     - Git repo metadata: main, 0000000 @ https://example.com/alpha.git",
  "     - Session transcript: this session only",
  "     - Recent error messages: up to the last 100 since you launched Claude Code (may include file paths)",
  "",
  "   We may use these to debug related issues and improve Claude Code.",
  "",
  "   Enter to submit · ← to change · Esc to cancel",
];

const DONE = [
  RULE,
  "",
  "   Thank you for your report!",
  "   Feedback ID: 00000000-aaaa-bbbb-cccc-000000000000",
  "",
  "   Enter to open GitHub issue · any key to close",
];

const BUNDLE = [
  RULE,
  "   Feedback bundle saved",
  "   Bundle: /tmp/alpha/feedback-bundle.zip",
  "   Reference ID: ref-0001",
  "   Press any key to close",
];

describe("B149 the /feedback screens after Continue", () => {
  it("reads the history choice with the caret", () => {
    const s = parseFeedbackTui(HISTORY);
    expect(s).toEqual({
      kind: "history",
      question: "How much session history should we include?",
      options: [
        { pos: 0, label: "This session only", selected: true },
        { pos: 1, label: "This session + the last 24 hours", selected: false },
        { pos: 2, label: "This session + the last 7 days", selected: false },
      ],
    });
    // Choosing the third row: two downs, then Enter as a second write.
    expect(feedbackSelectPlan(2).map((k) => k.keys)).toEqual(["\x1b[B\x1b[B", "\r"]);
  });

  it("reads the summary, joining a wrapped item", () => {
    const s = parseFeedbackTui(CONFIRM);
    expect(s?.kind).toBe("confirm");
    if (s?.kind !== "confirm") return;
    expect(s.title).toBe("This report will include:");
    expect(s.items.map((i) => i.name)).toEqual([
      "Your feedback / bug description",
      "Environment info",
      "Git repo metadata",
      "Session transcript",
      "Recent error messages",
    ]);
    expect(s.items[0]!.value).toBe(
      "The pane title flickers when a subagent finishes. Steps: open two panes, start a subagent in one, watch the other.",
    );
    expect(s.notes).toEqual(["We may use these to debug related issues and improve Claude Code."]);
    expect(feedbackKeyPlan("left")[0]!.keys).toBe("\x1b[D");
  });

  it("reads the thank-you screen with its id and the issue action", () => {
    expect(parseFeedbackTui(DONE)).toEqual({
      kind: "done",
      title: "Thank you for your report!",
      id: "00000000-aaaa-bbbb-cccc-000000000000",
      notes: [],
      canOpenIssue: true,
    });
    const bundle = parseFeedbackTui(BUNDLE);
    expect(bundle).toMatchObject({ kind: "done", title: "Feedback bundle saved", id: "ref-0001", canOpenIssue: false });
  });

  it("a reply QUOTING these screens above an idle prompt box is not the dialog (B150 class)", () => {
    const quoted = [
      "⏺ After Continue it asks: How much session history should we include?",
      "   ❯ 1. This session only",
      "   Enter to choose · Esc to cancel",
      "   then: Thank you for your report! with any key to close",
      "",
      RULE,
      "❯ ",
      RULE,
      "  ⏵⏵ bypass permissions on (shift+tab to cycle)",
    ];
    expect(parseFeedbackTui(quoted)).toBeNull();
  });

  it("an unknown menu below a FINISHED turn does not quote that turn's reply", () => {
    const menuTop = HISTORY.findIndex((l) => /❯ 1\./.test(l));
    expect(parsePendingAssistantText(HISTORY, menuTop)).toBeNull();
    expect(unreadableMenuFromScreen(HISTORY)?.pendingText).toBeUndefined();
    // Mid-turn (no "done" row), the message above a question is still Claude's.
    const midTurn = HISTORY.filter((l) => !/· done /.test(l));
    expect(parsePendingAssistantText(midTurn, midTurn.findIndex((l) => /❯ 1\./.test(l)))).toContain("Here is the text");
  });
});
