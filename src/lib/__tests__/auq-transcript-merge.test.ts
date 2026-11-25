// s836 pt.1 — the AskUserQuestion card's TEXT comes from the transcript payload, the LIVE state
// (caret, checkboxes, preamble, the TUI's own extra rows) from the terminal buffer.
//
// The scar: on a two-question menu the owner's card showed two repaint frames smeared into one
// line ("<- T[]oTerminal 5[]sBash-edits f(tick)rSubmitte->n"), the option descriptions were
// shredded, and a click on the SECOND question sent keys that cancelled the whole tool. The payload
// that produced that screen was never ambiguous.

import { describe, it, expect } from "vitest";
import { auqMenusFromToolUse, mergeAuqMenus, type AuqMenu } from "../pty-auq";

// The real payload of the s836 smoke (two questions, headers "Terminal" / "Bash-edits"), trimmed.
const TWO_QUESTIONS = {
  questions: [
    {
      question: "Raw terminal: should the PTY size follow the window?",
      header: "Terminal",
      multiSelect: false,
      options: [
        { label: "Terminal = window size + replay (Recommended)", description: "Full history." },
        { label: "Replay history only, 200x50 stays", description: "Font still small." },
      ],
    },
    {
      question: "File edits from Bash - detect them?",
      header: "Bash-edits",
      multiSelect: false,
      options: [
        { label: "Follow known patterns", description: "sed -i, tee, redirections." },
        { label: "Leave it as is", description: "Zero false-positive risk." },
      ],
    },
  ],
};

describe("auqMenusFromToolUse", () => {
  it("returns one menu per question, each carrying the full tab-title list", () => {
    const menus = auqMenusFromToolUse(TWO_QUESTIONS);
    expect(menus).toHaveLength(2);
    expect(menus[0]!.header).toBe("Raw terminal: should the PTY size follow the window?");
    expect(menus[1]!.header).toBe("File edits from Bash - detect them?");
    expect(menus[0]!.tabTitles).toEqual(["Terminal", "Bash-edits"]);
    expect(menus[0]!.options.map((o) => o.index)).toEqual([1, 2]);
    expect(menus[0]!.options[0]!.desc).toBe("Full history.");
  });

  it("a single question gets no tab titles", () => {
    const menus = auqMenusFromToolUse({ questions: [TWO_QUESTIONS.questions[0]] });
    expect(menus).toHaveLength(1);
    expect(menus[0]!.tabTitles).toBeNull();
  });

  it("junk in, nothing out (never a half-built card)", () => {
    expect(auqMenusFromToolUse(null)).toEqual([]);
    expect(auqMenusFromToolUse({ questions: [] })).toEqual([]);
    expect(auqMenusFromToolUse({ questions: [{ question: "q", options: [] }] })).toEqual([]);
  });
});

describe("mergeAuqMenus", () => {
  const menus = auqMenusFromToolUse(TWO_QUESTIONS);

  /** what the buffer parser produces for the SECOND question: truncated labels, shredded
   *  descriptions, plus the TUI's own extra rows — and the caret on row 2. */
  const bufferQ2: AuqMenu = {
    header: "File edits from Bas",
    options: [
      { index: 1, label: "Follow known patte", selected: false, desc: "sed -i, tee, red" },
      { index: 2, label: "Leave it as i", selected: true },
      { index: 3, label: "Type something", selected: false },
      { index: 4, label: "Chat about this", selected: false },
    ],
    tabTitles: ["T[]oTerminal 5[]sBash-edits"],
    preamble: "Before we go on:",
    multiSelect: false,
  };

  it("picks the question the buffer is SHOWING, not the first one", () => {
    const merged = mergeAuqMenus(menus, bufferQ2)!;
    expect(merged.header).toBe("File edits from Bash - detect them?");
  });

  it("labels and descriptions come from the payload, whole", () => {
    const merged = mergeAuqMenus(menus, bufferQ2)!;
    expect(merged.options[0]!.label).toBe("Follow known patterns");
    expect(merged.options[0]!.desc).toBe("sed -i, tee, redirections.");
    expect(merged.tabTitles).toEqual(["Terminal", "Bash-edits"]);
  });

  it("the caret comes from the buffer — the click path computes a RELATIVE move from it", () => {
    const merged = mergeAuqMenus(menus, bufferQ2)!;
    expect(merged.options.findIndex((o) => o.selected)).toBe(1);
  });

  it("keeps the TUI's own rows (Other / Chat about this), renumbered in order", () => {
    const merged = mergeAuqMenus(menus, bufferQ2)!;
    expect(merged.options.map((o) => o.label)).toEqual([
      "Follow known patterns",
      "Leave it as is",
      "Type something",
      "Chat about this",
    ]);
    expect(merged.options.map((o) => o.index)).toEqual([1, 2, 3, 4]);
  });

  it("carries the buffer's preamble (it is not in the JSONL while the turn is paused)", () => {
    expect(mergeAuqMenus(menus, bufferQ2)!.preamble).toBe("Before we go on:");
  });

  it("multi-select checkboxes survive the merge", () => {
    const buf: AuqMenu = {
      header: "",
      options: [
        { index: 1, label: "Follow known patte", selected: false, checked: true },
        { index: 2, label: "Leave it as i", selected: true, checked: false },
      ],
      tabTitles: null,
      multiSelect: true,
    };
    const merged = mergeAuqMenus(menus, buf)!;
    expect(merged.options.map((o) => o.checked)).toEqual([true, false]);
  });

  it("a menu that is NOT this question (resume dialog, unrelated prompt) refuses to merge", () => {
    const resume: AuqMenu = {
      header: "Resume this session?",
      options: [{ index: 1, label: "Resume from summary", selected: true }],
      tabTitles: null,
      multiSelect: false,
      source: "resume-dialog",
    };
    expect(mergeAuqMenus(menus, resume)).toBeNull();
    const unrelated: AuqMenu = {
      header: "Switch model?",
      options: [
        { index: 1, label: "Yes", selected: true },
        { index: 2, label: "No", selected: false },
      ],
      tabTitles: null,
      multiSelect: false,
    };
    expect(mergeAuqMenus(menus, unrelated)).toBeNull();
    expect(mergeAuqMenus([], bufferQ2)).toBeNull();
  });

  it("always leaves exactly one caret — an undrivable card is worse than a mispositioned one", () => {
    const noCaret: AuqMenu = { ...bufferQ2, options: bufferQ2.options.map((o) => ({ ...o, selected: false })) };
    const merged = mergeAuqMenus(menus, noCaret)!;
    expect(merged.options.filter((o) => o.selected)).toHaveLength(1);
    expect(merged.options[0]!.selected).toBe(true);
  });
});
