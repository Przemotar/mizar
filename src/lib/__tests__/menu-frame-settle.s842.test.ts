import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { menuFrameKey, parseAuqMenu, unreadableMenuFromScreen } from "@/lib/pty-auq";

// s842 obs 25 — a menu must only be parsed from a frame that has stopped moving, and "stopped
// moving" must not mean the WHOLE screen.
//
// Both halves were measured live on the audit instance (CC 2.1.273, two-question AskUserQuestion):
//   * parsing a mid-repaint frame produced options reading "Apred or green fruit" / "Bayall w f uit"
//     with no tab bar at all, so a 2-question card rendered as ONE question and the second answer
//     was never sent;
//   * a first version of the rule compared the whole screen — and Claude Code ticks an elapsed
//     counter in its activity row (`✽ Razzle-dazzling… (10s · thinking)`) the whole time a question
//     is open, so the screen never settled and the card stayed on the PREVIOUS question for 36 s
//     while the TUI had already moved to the next one.
const lines = (name: string) =>
  parseFixtureFile(readFileSync(resolve(__dirname, "../tui-fixtures", name), "utf8"), name).lines;

describe("obs 25 — the settle key ignores what moves on its own", () => {
  const menu = lines("auq-multi-question.txt");

  it("is unchanged when only the activity row's counter ticks", () => {
    const a = [...menu, "✽ Razzle-dazzling… (10s · thinking)"];
    const b = [...menu, "✽ Razzle-dazzling… (11s · thinking)"];
    const c = [...menu, "✻ Simmering… (2m 4s · esc to interrupt)"];
    expect(menuFrameKey(a)).toBe(menuFrameKey(b));
    expect(menuFrameKey(a)).toBe(menuFrameKey(c));
    expect(menuFrameKey(a)).toBe(menuFrameKey(menu));
  });

  // B573 (b) (audit QA C06 on 2.1.329): on a screen shifted one column (B571 part 2) the spinner's
  // glyph sits alone at the end of the row above its words - measured in the audit instance's
  // capture: `<199 spaces>✻` / ` Waiting for 2 background agents to finish`.
  it("is unchanged when a spinner glyph shifted to the end of the row above ticks", () => {
    const shifted = (g: string) => [...menu, `${" ".repeat(199)}${g}`, " Waiting for 2 background agents to finish"];
    expect(menuFrameKey(shifted("✻"))).toBe(menuFrameKey(shifted("✢")));
    expect(menuFrameKey(shifted("●"))).toBe(menuFrameKey(shifted(" ")));
  });

  it("DOES change when the menu itself changes — otherwise nothing would ever be re-parsed", () => {
    const moved = menu.map((l) => l.replace("Write new code", "Pick a colour"));
    expect(menuFrameKey(moved)).not.toBe(menuFrameKey(menu));
  });

  it("treats a half-repainted menu row as a different frame", () => {
    const smeared = menu.map((l) => l.replace("Write new code", "Wrie nw cde"));
    expect(menuFrameKey(smeared)).not.toBe(menuFrameKey(menu));
  });

  it("is stable on the same screen", () => {
    expect(menuFrameKey(menu)).toBe(menuFrameKey([...menu]));
    expect(menuFrameKey([])).toBe("");
  });
});

// s842 obs 25, the last step — the multi-question SUBMIT screen, verbatim from CC 2.1.273 (audit
// instance, both answers already taken). Its highlighted row carries NO dot after the index, which
// `OPTION_RE` required: the indices ran [2] instead of [1,2], the continuity check failed, and the
// card vanished exactly when the operator needed the button that sends the answers.
describe("obs 25 — the submit screen is a menu the card can draw", () => {
  const SUBMIT_SCREEN = [
    "\u2190  \u2612 Fruit  \u2612 Colour  \u2714 Submit  \u2192",
    "",
    "Review your answers",
    "",
    " \u25cf Pick a fruit",
    "   \u2192 Apple",
    " \u25cf Pick a colour",
    "   \u2192 Red",
    "",
    "Ready to submit your answers?",
    "",
    "\u276f 1  Submit answers",
    "  2. Cancel",
    "",
    "Enter to select \u00b7 Tab/Arrow keys to navigate \u00b7 Esc to cancel",
  ];

  it("reads both rows, in order, with the caret where the TUI drew it", () => {
    const m = parseAuqMenu(SUBMIT_SCREEN);
    expect(m, "the submit screen must reach the card").not.toBeNull();
    expect(m!.options.map((o) => o.index)).toEqual([1, 2]);
    expect(m!.options[0]).toMatchObject({ label: "Submit answers", selected: true });
    expect(m!.options[1]!.label).toBe("Cancel");
  });

  it("does not turn numbered prose into a menu — the dot is optional only behind a caret", () => {
    const prose = [
      "In 2026 we shipped three things",
      "1 the launcher",
      "2 the harness",
      "Enter to select \u00b7 Esc to cancel",
    ];
    const m = parseAuqMenu(prose);
    expect(m?.options.length ?? 0).toBe(0);
  });
});

// s842 obs 25, the last measurement of the night: on CC 2.1.273 the review screen can reach the
// hidden emulator with its footer overwritten INTO the option row
// (`❯n1.rSubmitlanswersab/Arrow keys to navigate · Esc to cancel`). No row parses; the pane went
// blank at the one step that SENDS both answers. Never a frozen pane — it is shown as drawn.
describe("obs 25 — a review screen too smeared to parse is still shown", () => {
  const SMEARED = [
    "\u2190  \u2612 Fruit  \u2612 Colour  \u2714 Submit  \u2192",
    "",
    "Review your answers",
    "",
    " \u25cf Pick a fruit",
    "   \u2192 Apple",
    " \u25cf Pick a colour",
    "   \u2192 Red",
    "\u2500",
    "ReadyCtotsubmit your answers?",
    "",
    "\u276fn1.rSubmitlanswersab/Arrow keys to navigate \u00b7 Esc to cancel",
    "  2. Cancel",
  ];

  it("no parser can read it", () => {
    expect(parseAuqMenu(SMEARED)).toBeNull();
  });

  it("but the fallback shows the block, with no option it cannot aim a key at", () => {
    const m = unreadableMenuFromScreen(SMEARED)!;
    expect(m, "a screen asking to submit is never nothing to show").toBeTruthy();
    expect(m.source).toBe("unreadable");
    expect(m.options).toEqual([]);
    expect(m.header).toContain("submit your answers?");
    expect(m.header).toContain("Cancel");
  });
});
