// B117 (owner report 2026-10-12 00:00: "we have no UI for feedback"). Claude Code 2.1.296's
// `/feedback` is three screens - the drafts picker, a draft's review, a new report's text box. The
// rows below keep the measured layout (columns, glyphs, footers; cc-update drive 2026-10-12) with
// neutral words: the live picker listed the owner's own drafts.
//
// FAILS BEFORE: there was no parser; the pane only said "a command the launcher has no UI for".
import { describe, it, expect } from "vitest";
import { parseFeedbackTui, feedbackSelectPlan, feedbackDiscardPlan, feedbackTypePlan } from "../pty-feedback-tui";
import { parseAuqMenu } from "../pty-auq";

const RULE = "▔".repeat(100);

const DRAFTS = [
  RULE,
  "   Feedback drafts",
  "",
  "     This session",
  "   ❯ Pane title flickers when a subagent finishes            idea · 19m",
  "",
  "     Other sessions",
  "     Release script kept going after a refused commit…   bug · 12d · C:\\work\\alpha",
  "     Subagents launched on the parent's model …           bug · 14d",
  "",
  "     + Write new feedback",
  "",
  "   Drafts live only on this machine and are never sent without you. Unsent drafts expire after 30 days.",
  "",
  "   Enter to review · d to discard · Esc to close",
];

const REVIEW = [
  RULE,
  "   Feedback drafts",
  "",
  "     Type: bug",
  "     Title:",
  "       Release script kept going after a refused commit",
  "     Area:",
  "     Failure mode: stopping short",
  "     Task: shell",
  "     Details:",
  "       │ - What happened: the chained script ran the tag step after the commit hook refused.",
  "       │ - Repro: a commit hook that fails, then `a; b; c`.",
  "",
  "     Send transcript: yes · sends this conversation to Anthropic",
  "       from C:\\work\\alpha · session 00000000-0000-0000-0000-000000000000",
  "",
  "     Environment info (win32 x64, v2.1.285, claude-opus-5-5, effort high, thinking adaptive, turn 12/40,",
  "     drafted 12d ago) and 3 API request ids are always attached.",
  "",
  "   ❯ Send feedback",
  "",
  "   We may use these reports to debug related issues and improve Claude Code. Turn off Claude-drafted feedback anytime",
  "   in /config.",
  "",
  "   ↑/↓ to move · Enter to send · d to discard · Esc to later",
];

const NEW = [RULE, "   Submit feedback / bug report", "", "   Describe the issue below:", "", "", "   Enter to continue · Esc to cancel"];

describe("B117 - /feedback screens", () => {
  it("the drafts picker: drafts with their group, then the new-feedback row", () => {
    const s = parseFeedbackTui(DRAFTS);
    expect(s?.kind).toBe("drafts");
    if (s?.kind !== "drafts") return;
    expect(s.rows.map((r) => [r.label, r.meta, r.group, r.selected, r.isNew])).toEqual([
      ["Pane title flickers when a subagent finishes", "idea · 19m", "This session", true, false],
      ["Release script kept going after a refused commit…", "bug · 12d · C:\\work\\alpha", "Other sessions", false, false],
      ["Subagents launched on the parent's model …", "bug · 14d", "Other sessions", false, false],
      ["Write new feedback", "", "Other sessions", false, true],
    ]);
    expect(s.note).toMatch(/^Drafts live only on this machine/);
  });

  it("a draft's review: the fields, the details, the notes, the caret on Send", () => {
    const s = parseFeedbackTui(REVIEW);
    expect(s?.kind).toBe("review");
    if (s?.kind !== "review") return;
    expect(s.fields).toEqual([
      { name: "Type", value: "bug" },
      { name: "Title", value: "Release script kept going after a refused commit" },
      { name: "Area", value: "" },
      { name: "Failure mode", value: "stopping short" },
      { name: "Task", value: "shell" },
      { name: "Send transcript", value: "yes · sends this conversation to Anthropic from C:\\work\\alpha · session 00000000-0000-0000-0000-000000000000" },
    ]);
    expect(s.details).toBe("- What happened: the chained script ran the tag step after the commit hook refused.\n- Repro: a commit hook that fails, then `a; b; c`.");
    expect(s.notes[0]).toMatch(/^Environment info .* are always attached\.$/);
    expect(s.notes[1]).toMatch(/^We may use these reports .* in \/config\.$/);
    expect(s.sendSelected).toBe(true);
  });

  it("a new report's text box, empty and typed into", () => {
    expect(parseFeedbackTui(NEW)).toEqual({ kind: "new", typed: "" });
    const typed = [...NEW.slice(0, 4), "   The tray keeps a sent message", ...NEW.slice(5)];
    expect(parseFeedbackTui(typed)).toEqual({ kind: "new", typed: "The tray keeps a sent message" });
  });

  it("is not a question menu, and prose is not the screen", () => {
    expect(parseAuqMenu(DRAFTS)).toBeNull();
    expect(parseFeedbackTui(["● Feedback drafts live on this machine.", "", "❯ "])).toBeNull();
  });

  it("key plans: move then Enter (two writes), move then d, text then Enter", () => {
    expect(feedbackSelectPlan(3)).toEqual([{ keys: "\x1b[B\x1b[B\x1b[B", delayMs: 0 }, { keys: "\r", delayMs: 150 }]);
    expect(feedbackSelectPlan(0)).toEqual([{ keys: "\r", delayMs: 0 }]);
    expect(feedbackDiscardPlan(-1)).toEqual([{ keys: "\x1b[A", delayMs: 0 }, { keys: "d", delayMs: 150 }]);
    expect(feedbackTypePlan("a\nb")).toEqual([{ keys: "a b", delayMs: 0 }, { keys: "\r", delayMs: 150 }]);
  });
});
