import { describe, it, expect } from "vitest";
import {
  parseAuqMenu,
  auqSelectKeys,
  isFreeTextOption,
  isChatExitOption,
  parseResumeDialog,
} from "./pty-auq";

// Real captured shape (s256, ~/.claude-launcher/captures/latest.txt), raw lines (no NNNN| prefix).
const CAPTURED = [
  "←  [ ] Session start  [ ] Releases  [ ] Testing  √ Submit  →",
  "Where do we actually start this session? (the build is green, CI is quiet - a good moment)",
  "> 1. Quick fix: two lint warnings (Recommended)",
  "     2 messages, ~2 min together. Clears both warnings that have been slipping for 2.5 weeks.",
  "  2. Project retro checkpoint",
  "     17.05 was 10 days ago. Summary: issues + analyses + benchmarks.",
  "  3. Vite vs webpack - decision",
  "  4. Mailbox sweep",
  "  5. Type something.",
  "  6. Chat about this",
  "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
];

describe("parseAuqMenu", () => {
  it("returns null without the AUQ footer", () => {
    expect(parseAuqMenu(["just some", "terminal output", "✻ Hatching… (21s)"])).toBeNull();
  });

  it("parses the captured multi-question menu", () => {
    const menu = parseAuqMenu(CAPTURED);
    expect(menu).not.toBeNull();
    expect(menu!.header).toBe(
      "Where do we actually start this session? (the build is green, CI is quiet - a good moment)",
    );
    expect(menu!.options.map((o) => o.index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(menu!.options[0]).toMatchObject({
      index: 1,
      label: "Quick fix: two lint warnings (Recommended)",
      selected: true,
    });
    expect(menu!.options[0].desc).toContain("2 messages");
    expect(menu!.options[1].selected).toBe(false);
    expect(menu!.options[4].label).toBe("Type something.");
    expect(menu!.options[5].label).toBe("Chat about this");
    expect(menu!.tabTitles).toEqual(["Session start", "Releases", "Testing"]);
  });

  it("does not treat '17.05' or '2 messages' descriptions as options", () => {
    const menu = parseAuqMenu(CAPTURED)!;
    expect(menu.options).toHaveLength(6);
  });

  it("returns null for a normal numbered list (no `>` caret) even if a footer-ish line is present", () => {
    // false-positive guard: claude's prose with a numbered list + 'submit answers' must NOT trigger.
    const prose = [
      "Here's the plan to submit answers:",
      "1. write the draft",
      "2. review it",
      "3. ship it",
    ];
    expect(parseAuqMenu(prose)).toBeNull();
  });

  it("excludes STALE options from a previous question still on screen above the current menu", () => {
    // s256: when a new question appears, the previous question's option lines can linger above it in
    // the buffer. The parser must take only the current menu (footer-anchored, down to option 1).
    const mixed = [
      "The previous question?",
      "  1. stale-a",
      "  2. stale-b",
      "What do we take on this evening?",
      "> 1. Telehealth call",
      "  2. Message",
      "  3. Decision",
      "  4. Retro",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ];
    const menu = parseAuqMenu(mixed)!;
    expect(menu.options.map((o) => o.label)).toEqual(["Telehealth call", "Message", "Decision", "Retro"]);
    expect(menu.options[0].selected).toBe(true);
    expect(menu.header).toBe("What do we take on this evening?");
  });

  it("parses a MULTI-SELECT menu — checkboxes + 2-space descriptions (s256 #12 real capture)", () => {
    const multi = [
      "←  [ ] Session  √ Submit  →",
      "What do you want to cover this session? (you can pick several - it is evening, so 1-2 light ones)",
      "> 1. [ ] Deploy - smoke test",
      "  Overdue (flaky for ~4 weeks).",
      "  2. [ ] Review pair - upstream",
      "  Two pull requests that have been waiting for ~2 weeks.",
      "  3. [ ] Yarn vs pnpm + checkpoint",
      "  Build tooling decision.",
      "  4. [ ] Launch - the day after",
      "  Light debrief.",
      "  5. [ ] Type something",
      "     Submit",
      "────────────────────────────",
      "  6. Chat about this",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ];
    const menu = parseAuqMenu(multi)!;
    expect(menu).not.toBeNull();
    expect(menu.multiSelect).toBe(true);
    expect(menu.options.map((o) => o.index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(menu.options[0]).toMatchObject({
      index: 1,
      label: "Deploy - smoke test",
      selected: true,
      checked: false,
    });
    expect(menu.options[0].desc).toContain("Overdue");
    expect(menu.options[4]).toMatchObject({ label: "Type something", checked: false });
    expect(menu.header).toBe(
      "What do you want to cover this session? (you can pick several - it is evening, so 1-2 light ones)",
    );
  });

  it("detects the multi-question Submit/Review confirmation screen (no footer)", () => {
    const submit = [
      "Review your answers",
      "• Where do you want to start this session?",
      "  → Reviews now + a bigger topic after",
      "• How is the energy and the head right now?",
      "  → Fresh, I have the energy for concrete work",
      "Ready to submit your answers?",
      "> 1. Submit answers",
      "  2. Cancel",
    ];
    const menu = parseAuqMenu(submit);
    expect(menu).not.toBeNull();
    expect(menu!.header).toBe("Ready to submit your answers?");
    expect(menu!.options.map((o) => o.label)).toEqual(["Submit answers", "Cancel"]);
    expect(menu!.options[0].selected).toBe(true);
  });
});

describe("parseAuqMenu — confirm-menu route (s691, 'Switch model?')", () => {
  // B17: measured on 2.1.284, the confirm sits under a rule; the confirm route requires it.
  const SWITCH_MODEL = [
    "────────────────────────────────────────",
    "Switch model?",
    "Your next response will be slower and use more tokens",
    "",
    "This conversation is cached for the current model. Switching to Opus 4.8 means the fu",
    "",
    "> 1. Yes, switch to Opus 4.8",
    "  2. No, go back",
    "",
  ];
  it("detects a footer-less confirm menu (question header + caret + 2 options)", () => {
    const m = parseAuqMenu(SWITCH_MODEL);
    expect(m).not.toBeNull();
    expect(m!.header).toBe("Switch model?");
    expect(m!.options.map((o) => o.label)).toEqual(["Yes, switch to Opus 4.8", "No, go back"]);
    expect(m!.options[0]!.selected).toBe(true);
  });
  it("rejects a caret'd list whose header is not a question (prose)", () => {
    const m = parseAuqMenu([
      "Here are the steps:",
      "> 1. First do this",
      "  2. Then that",
    ]);
    expect(m).toBeNull();
  });
  it("rejects a long caret'd list in route 3 (6+ options = prose/other menu)", () => {
    const m = parseAuqMenu([
      "Which one?",
      "> 1. a", "  2. b", "  3. c", "  4. d", "  5. e", "  6. f",
    ]);
    expect(m).toBeNull();
  });
});

describe("auqSelectKeys (relative caret move)", () => {
  it("delta 0 = just Enter (caret already on target)", () => {
    expect(auqSelectKeys(0)).toBe("\r");
  });
  it("positive delta = arrow-downs then Enter", () => {
    expect(auqSelectKeys(2)).toBe("\x1b[B\x1b[B\r");
  });
  it("negative delta = arrow-ups then Enter", () => {
    expect(auqSelectKeys(-1)).toBe("\x1b[A\r");
  });
});

// s825-fix2 C2 — the two AUQ paths the s825 parity sweep proved broken FROM THE TRANSCRIPT, with
// the buffer it captured while the screen looked right.
describe("the s825 multi-select sweep buffer (the keys are driven by `auq-driver`, T1852)", () => {
  // Verbatim shape from the sweep: two options checked, the caret parked on the last one, and the
  // multi-question tab bar with its `✔ Submit` tab.
  const MULTI_SELECT_BUFFER = [
    "←  ☒ Fruit  ✔ Submit  →",
    "Pick fruits",
    "  1. [✔] Apple",
    "  2. [ ] Banana",
    "❯ 3. [✔] Cherry",
    "Enter to select · ↑/↓ to navigate · Esc to cancel",
  ];

  it("parses the sweep buffer: two checked options, caret on the third", () => {
    const menu = parseAuqMenu(MULTI_SELECT_BUFFER)!;
    expect(menu).not.toBeNull();
    expect(menu.multiSelect).toBe(true);
    expect(menu.options.map((o) => o.checked)).toEqual([true, false, true]);
    expect(menu.options.map((o) => o.selected)).toEqual([false, false, true]);
    expect(menu.tabTitles).toEqual(["Fruit"]);
  });
});

describe("isFreeTextOption", () => {
  it("matches free-text options", () => {
    expect(isFreeTextOption("Type something.")).toBe(true);
    // identity-check: allow polish, polish-word — this pins the LOCALISED branch of the parser.
    expect(isFreeTextOption("Other — wpisz własną odpowiedź…")).toBe(true);
  });
  it("rejects normal options", () => {
    expect(isFreeTextOption("Quick fix: two lint warnings")).toBe(false);
    expect(isFreeTextOption("Submit answers")).toBe(false);
  });
});

describe("isChatExitOption (#14c)", () => {
  it("matches the 'Chat about this' exit option (EN + PL)", () => {
    expect(isChatExitOption("Chat about this")).toBe(true);
    // identity-check: allow polish-word — the localised label the parser must still recognise.
    expect(isChatExitOption("Porozmawiaj o tym")).toBe(true);
    // identity-check: allow polish-word — the localised label the parser must still recognise.
    expect(isChatExitOption("Rozmawiaj o tym")).toBe(true);
  });
  it("rejects normal options and free-text", () => {
    expect(isChatExitOption("Type something.")).toBe(false);
    expect(isChatExitOption("Quick fix: two lint warnings")).toBe(false);
    expect(isChatExitOption("Submit answers")).toBe(false);
  });
});

describe("parseResumeDialog (s813)", () => {
  it("parses the resume dialog (caret list, no numbers, no AUQ footer)", () => {
    const lines = [
      "",
      "This session has a long history. How do you want to resume?",
      " ❯ Resume from summary",
      "   Resume the full session as-is",
      "   Don't ask me again",
      "",
    ];
    const menu = parseResumeDialog(lines);
    expect(menu).not.toBeNull();
    expect(menu!.header).toMatch(/how do you want to resume/i);
    expect(menu!.options).toHaveLength(3);
    expect(menu!.options[0]!.label).toBe("Resume from summary");
    expect(menu!.options[0]!.selected).toBe(true);
    expect(menu!.options[1]!.selected).toBe(false);
  });

  it("parses the LIVE label variant 'Resume at full context' (s813 user screenshot)", () => {
    const lines = [
      "How would you like to resume this session?",
      " ❯ Resume from summary",
      "   Resume at full context",
      "   Don't ask me again",
    ];
    const menu = parseResumeDialog(lines);
    expect(menu).not.toBeNull();
    expect(menu!.source).toBe("resume-dialog");
    expect(menu!.options.map((o) => o.label)).toContain("Resume at full context");
  });

  it("defaults selection to the first option when no caret parsed", () => {
    const lines = ["Resume?", "  Resume from summary", "  Resume the full session as-is"];
    const menu = parseResumeDialog(lines);
    expect(menu).not.toBeNull();
    expect(menu!.options[0]!.selected).toBe(true);
  });

  it("rejects prose that merely mentions one of the labels", () => {
    const lines = [
      "I pressed resume and it started compacting.",
      "The docs say the dialog offers 'Resume from summary' as the default.",
    ];
    expect(parseResumeDialog(lines)).toBeNull();
  });

  it("rejects labels scattered far apart on the screen (not one dialog block)", () => {
    const lines = [
      "Resume from summary",
      ...Array.from({ length: 12 }, () => ""),
      "Don't ask me again",
    ];
    expect(parseResumeDialog(lines)).toBeNull();
  });
});

// s825 — REAL captures from the hidden xterm (50x200) under Claude Code 2.1.263. CC switched the live
// caret from `>` to `❯`; with the old `(>?)` regex both menus below parsed as null and the pane showed
// "Enchanting…" until the 60 s watchdog banner. These lines are verbatim (trailing spaces trimmed).
describe("parseAuqMenu — CC 2.1.263 `❯` caret (s825 live captures)", () => {
  const auq2263 = [
    "▐▛███▛█ Claude Code v2.1.263",
    "▝▜█████▛▘",
    "  ❯ /help for help",
    "",
    "❯ Use the AskUserQuestion tool to ask me one question: do I prefer option Alpha or option Beta?",
    "  Thought for 2s",
    "────────────────────────────────────────────────────────────",
    " ☐ Preference",
    "Do you prefer option Alpha or option Beta?",
    "❯ 1. Alpha",
    "     Choose option Alpha",
    "  2. Beta",
    "     Choose option Beta",
    "  3. Type something.",
    "────────────────────────────────────────────────────────────",
    "  4. Chat about this",
    "Enter to select · ↑/↓ to navigate · Esc to cancel",
  ];
  it("parses the single-select AskUserQuestion menu (❯ caret, 'Type something.' + 'Chat about this' rows)", () => {
    const m = parseAuqMenu(auq2263);
    expect(m).not.toBeNull();
    expect(m!.options.map((o) => o.label)).toEqual(["Alpha", "Beta", "Type something.", "Chat about this"]);
    expect(m!.options.find((o) => o.selected)?.index).toBe(1);
    expect(m!.options[0]!.desc).toBe("Choose option Alpha");
    expect(m!.header).toContain("Do you prefer option Alpha or option Beta?");
  });

  // s825 F9 (audit shots 26/28): the card body reached from option 1 all the way to the top of the
  // screen — CC's start-up banner, the user's own prompt line and "Thought for 2s" were rendered
  // above the question. The header block now ends at the first rule/blank above the options.
  it("F9: the header block stops above the question — no banner, no prompt echo, no 'Thought for'", () => {
    const m = parseAuqMenu(auq2263);
    const body = [m!.header, m!.preamble ?? ""].join("\n");
    expect(m!.header).toContain("Do you prefer option Alpha or option Beta?");
    expect(body).not.toContain("Claude Code v2.1.263");
    expect(body).not.toContain("/help for help");
    expect(body).not.toContain("Thought for");
    // the ☐ tab-title line is the question's eyebrow and stays in the card body
    expect(body).toContain("☐ Preference");
  });

  const permission2263 = [
    "  Writing probe marker file to specified directory",
    '  ⎿  $ echo probe > "C:/tmp/s825-probe.txt"',
    "────────────────────────────────────────────────────────────",
    " Bash command",
    '   │ echo probe > "C:/tmp/s825-probe.txt"',
    "   Write probe marker file to specified directory",
    " Do you want to proceed?",
    " ❯ 1. Yes",
    "   2. Yes, and always allow access to this directory from",
    "      this project",
    "   3. No",
    " Esc to cancel · Tab to amend",
  ];
  it("parses the native PERMISSION prompt (❯ caret, `Esc to cancel · Tab to amend` footer)", () => {
    const m = parseAuqMenu(permission2263);
    expect(m).not.toBeNull();
    expect(m!.options.map((o) => o.index)).toEqual([1, 2, 3]);
    expect(m!.options[0]).toMatchObject({ label: "Yes", selected: true });
    expect(m!.options[2]!.label).toBe("No");
    expect(m!.options[2]!.desc).toBeUndefined(); // the footer must not become option 3's description
    expect(m!.header).toContain("Do you want to proceed?");
  });

  it("F9: the permission card body keeps the tool block but drops the `⎿ $ echo` result line", () => {
    const m = parseAuqMenu(permission2263);
    // T1853: the tool block now travels as the prompt's `permission` context, not as preamble text.
    const p = m!.permission!;
    const body = [m!.header, m!.preamble ?? "", p.tool, p.command, p.description, p.reason].join("\n");
    expect(m!.header).toContain("Do you want to proceed?");
    expect(p.tool).toBe("Bash command");
    expect(body).not.toContain("⎿");
  });

  it("still rejects a plain numbered list that has no caret at all", () => {
    expect(
      parseAuqMenu(["Steps:", "  1. one", "  2. two", "Enter to select · ↑/↓ to navigate · Esc to cancel"]),
    ).toBeNull();
  });
});
