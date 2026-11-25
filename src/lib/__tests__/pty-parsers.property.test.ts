// B10 (s813-batch) — PROPERTY tests for the four TUI screen parsers.
//
// WHY PROPERTIES AND NOT MORE EXAMPLES
//
// These parsers run on a 100ms poll against whatever claude happens to be drawing: half-repainted
// frames, box-drawing chrome, ANSI fragments, the operator's own pasted text, and — on a resume —
// several screens of REPLAYED CONVERSATION. Example tests can only cover screens someone thought
// of. The dangerous inputs are precisely the ones nobody thought of, and two of them have already
// cost incidents:
//
//   * s792 — an AUQ menu was on screen and `parseAuqMenu` returned null. The session waited for an
//     answer the operator had no way to give.
//   * s813 — CC's resume dialog was auto-answered by a blind CR and the session ran `/compact`.
//
// The second is the one these properties are really about. A menu returned by these parsers becomes
// CLICKABLE UI, and a click sends real keystrokes into a live TUI. So the load-bearing property is
// not "does it parse" — it is **a menu must never be invented**. Everything else can degrade to
// null; a false-positive menu steers the session.
//
// The Rust twin of this property lives in `pty_transcript::looks_like_trust_prompt` (B4), whose
// blind `\r` had exactly the same "a substring is enough" defect.

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { parseAuqMenu, parseResumeDialog, auqSelectKeys, auqMenuFromToolUse } from "@/lib/pty-auq";
import { extractStatusFromLines, extractComposerText } from "@/lib/pty-activity";
import { findPermissionMode } from "@/lib/cc-statusline";

/** The characters a real terminal screen is actually made of -- chrome, ANSI, prose, accented Latin. */
const SCREEN_CHAR = fc.constantFrom(
  ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,:;!?()[]{}<>/\\|-_=+*#$%&@'\"`~".split(""),
  ...["ä", "ö", "ü", "ß", "é", "è", "ç", "ñ", "å", "😀", "—", "…"],
  // box drawing + the TUI's own glyph vocabulary — the parts most likely to fool a matcher
  ...["─", "│", "┌", "┐", "└", "┘", "├", "┤", "╭", "╮", "╯", "╰", "▐", "▛", "█", "▜", "▝", "▘"],
  ...["❯", ">", "●", "✻", "√", "→", "›", "⧉", "∴", "\u001b", "[", "m"],
);

// fast-check v4: `string({ unit })` replaced the v3 `stringOf`.
const screenLine = fc.string({ unit: SCREEN_CHAR, maxLength: 120 });
const screen = fc.array(screenLine, { maxLength: 60 });

/** Fragments lifted from the real corpus — noise that LOOKS structural but is conversation. */
const CONVERSATION_NOISE = fc.constantFrom(
  "● Hi there! 👋",
  "  Thought for 46s, read 4 files",
  "❯ Hi",
  "> 1. This is a quoted line from a transcript",
  "  1. first bullet of a numbered list in an answer",
  "  2. second bullet of a numbered list in an answer",
  "Enter to select is a phrase I am writing about in prose",
  "│ the model explained: Ready to submit means the menu is done │",
  " ▐▛███▜▌   Claude Code v2.1.220",
  "  ctx: 41% | 5h: 23% →3:07 | 7d: 48%/57% | msg 12m | opus-5 @high",
  "",
);

const noisyScreen = fc.array(fc.oneof(CONVERSATION_NOISE, screenLine), { maxLength: 60 });

const ALL_PARSERS: Array<[string, (l: string[]) => unknown]> = [
  ["parseAuqMenu", parseAuqMenu],
  ["parseResumeDialog", parseResumeDialog],
  ["extractStatusFromLines", extractStatusFromLines],
  ["extractComposerText", extractComposerText],
  ["findPermissionMode", findPermissionMode],
];

describe("property: no screen parser ever throws", () => {
  // These run inside a 100ms polling effect. An exception does not degrade one reading — it kills
  // the effect, and the live status / menu detection goes dark for the rest of the session.
  it.each(ALL_PARSERS)("%s survives arbitrary screen content", (_name, parse) => {
    fc.assert(
      fc.property(fc.oneof(screen, noisyScreen), (lines) => {
        parse(lines);
        return true;
      }),
      { numRuns: 400 },
    );
  });

  it.each(ALL_PARSERS)("%s survives degenerate inputs", (_name, parse) => {
    const degenerate: string[][] = [
      [],
      [""],
      ["", "", ""],
      ["\u0000"],
      ["x".repeat(50_000)],
      Array.from({ length: 5000 }, () => "─"),
      ["\u001b[31m\u001b[1m\u001b["], // truncated ANSI
      ["😀".repeat(2000)],
    ];
    for (const d of degenerate) expect(() => parse(d)).not.toThrow();
  });
});

describe("property: a menu is never INVENTED (the blind-keystroke guard)", () => {
  // The AUQ parser's own documented gate: the footer, the submit screen, or the tight confirm-menu
  // shape. Random text that carries none of those markers must produce NOTHING — because whatever
  // it produced would be rendered as answer buttons over a session that was never asked anything.
  const MARKERS = /Enter to select|Ready to submit|Submit answers/i;

  it("random screens without a menu marker produce no AUQ menu", () => {
    fc.assert(
      fc.property(
        fc.array(screenLine, { maxLength: 60 }).filter((ls) => !MARKERS.test(ls.join("\n"))),
        (lines) => {
          const m = parseAuqMenu(lines);
          // The confirm-menu route is allowed to fire without a footer, but only under its stated
          // gate: a "?" header plus contiguously numbered options with a live caret. If it fires
          // here, that gate has to have been genuinely satisfied.
          if (m === null) return true;
          const contiguous = m.options.every((o, i) => o.index === i + 1);
          return m.header.trim().endsWith("?") && contiguous && m.options.length >= 2;
        },
      ),
      { numRuns: 600 },
    );
  });

  it("conversation-shaped noise produces no AUQ menu", () => {
    fc.assert(
      fc.property(
        fc.array(CONVERSATION_NOISE, { maxLength: 40 }).filter((ls) => !MARKERS.test(ls.join("\n"))),
        (lines) => parseAuqMenu(lines) === null,
      ),
      { numRuns: 400 },
    );
  });

  it("a numbered list inside an answer is not a menu", () => {
    // The single most common false-positive shape in this app's own transcripts.
    const answer = [
      "● Here is the plan:",
      "",
      "  1. Fix the resume path",
      "  2. Add the gate",
      "  3. Ship it",
      "",
      "  Tell me which to start with.",
    ];
    expect(parseAuqMenu(answer)).toBeNull();
    expect(parseResumeDialog(answer)).toBeNull();
  });
});

describe("property: any menu that IS returned can be driven safely", () => {
  // A half-parsed menu is worse than none: the UI computes a RELATIVE caret move
  // (`auqSelectKeys(target - current)`), so duplicate/again-numbered options steer to the wrong row
  // and submit the wrong answer.
  // s829 — THE COUNTEREXAMPLE THIS PROPERTY ACTUALLY CAUGHT (seed 887598350, shrunk 4×). A screen
  // that carries the model's own numbered prose plus a "Ready to submit" line made the footer /
  // Submit-screen routes emit options `[1, 2, 2]`. Pinned as an `examples` entry so it is exercised
  // on EVERY run: an unseeded property test finds a bug once and then plays dice with it, which is
  // how this suite was green in one checkout and red in a copy of the same commit.
  const DUPLICATE_INDEX_SCREEN = [
    "> 1. This is a quoted line from a transcript",
    "  2. second bullet of a numbered list in an answer",
    "│ the model explained: Ready to submit means the menu is done │",
    "  2. second bullet of a numbered list in an answer",
  ];

  it("options are uniquely indexed with at most one caret", () => {
    fc.assert(
      fc.property(fc.oneof(screen, noisyScreen), (lines) => {
        const m = parseAuqMenu(lines) ?? parseResumeDialog(lines);
        if (!m) return true;
        const idxs = m.options.map((o) => o.index);
        return (
          m.options.length > 0 &&
          new Set(idxs).size === idxs.length &&
          m.options.filter((o) => o.selected).length <= 1 &&
          m.options.every((o) => o.label.trim().length > 0)
        );
      }),
      { numRuns: 600, examples: [[DUPLICATE_INDEX_SCREEN]] },
    );
  });

  it("a screen whose numbered lines are not 1..N in order yields no menu at all", () => {
    // The same counterexample, stated as the verdict a reader can check by eye: this is not a
    // menu with a repaired index list, it is NOT A MENU. `auqSelectKeys` has no safe move on it.
    expect(parseAuqMenu(DUPLICATE_INDEX_SCREEN)).toBeNull();
    // A menu whose first rows were cut off by a repaint is the same class (gappy, no `1.`).
    expect(
      parseAuqMenu([
        "  3. keep going",
        "> 4. stop here",
        "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
      ]),
    ).toBeNull();
  });

  it("auqSelectKeys(delta) moves |delta| rows in the right direction and submits EXACTLY once", () => {
    // The keystroke string is written straight into a live TUI. Two CRs would answer this menu and
    // then whatever appears next (the s813 blind-CR class); a wrong-direction arrow answers the
    // wrong option. Both are silent — the TUI just does something else.
    fc.assert(
      fc.property(fc.integer({ min: -40, max: 40 }), (delta) => {
        const keys = auqSelectKeys(delta);
        const down = keys.split("\x1b[B").length - 1;
        const up = keys.split("\x1b[A").length - 1;
        const submits = keys.split("\r").length - 1;
        if (submits !== 1 || !keys.endsWith("\r")) return false;
        if (keys.includes("\n")) return false;
        return delta >= 0 ? down === delta && up === 0 : up === -delta && down === 0;
      }),
      { numRuns: 200 },
    );
  });
});

// s835: the property "percentages are null or within 0..100" went with the parser that
// produced them — the custom statusline is no longer read. The equivalent guard for what IS
// read lives in the corpus suite: a permission-mode read is either absent or one of the four
// modes Claude Code actually draws.

describe("property: extractStatusFromLines never returns an empty status", () => {
  // An all-null status costs a render and CLEARS the previous one, so it is strictly worse than
  // null for the SpinnerRow — the pane blinks to blank mid-turn.
  it("a returned status always carries a verb, a detail, or an activity", () => {
    fc.assert(
      fc.property(fc.oneof(screen, noisyScreen), (lines) => {
        const st = extractStatusFromLines(lines);
        if (!st) return true;
        return st.verb !== null || st.detail !== "" || Boolean(st.activity);
      }),
      { numRuns: 600 },
    );
  });
});

describe("property: auqMenuFromToolUse rejects anything that is not a question payload", () => {
  // The transcript-side fallback (s792). It builds a menu from tool input, i.e. from data that has
  // already been through the model — it must decline junk rather than render half a question.
  it("arbitrary JSON values never yield a menu", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        const m = auqMenuFromToolUse(v);
        if (m === null) return true;
        // If it DID build one, it must be complete enough to answer.
        return m.options.length > 0 && m.options.every((o) => o.label.trim().length > 0);
      }),
      { numRuns: 800 },
    );
  });

  it("null/undefined/primitives decline cleanly", () => {
    for (const v of [null, undefined, 0, "", "questions", [], {}, { questions: [] }]) {
      expect(auqMenuFromToolUse(v)).toBeNull();
    }
  });
});
