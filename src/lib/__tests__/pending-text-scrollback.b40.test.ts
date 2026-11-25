// B40 (owner report 2026-09-30 20:14): the message Claude wrote right before an AskUserQuestion was
// missing from the pane. MEASURED on 2.1.287 (fixture auq-long-reply-viewport-2.1.287): while the
// question waits the transcript holds no assistant record, so the card's copy from the screen is
// the only one - and a reply longer than the pane starts in the scrollback, where the viewport-only
// read never looked.
//
// FAILS BEFORE: there was no scrollback read for the message (withPendingTextFromScrollback).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu, withPendingTextFromScrollback } from "../pty-auq";

const VIEWPORT = readFileSync(join(__dirname, "..", "tui-fixtures", "auq-long-reply-viewport-2.1.287.txt"), "utf8")
  .split("\n---\n")[1]!
  .split("\n");
// The rows the viewport scrolled past: the reply's start (shape as Claude Code draws it).
const ABOVE = [
  "● Fruits, one per line:",
  "",
  "  1. Apple - Red sweet crisp orchard fruit",
  "  2. Banana - Yellow curved soft tropical fruit",
  "  3. Orange - Round juicy citrus vitamin fruit",
  "  4. Mango - Sweet golden tropical stone fruit",
];

describe("B40 - the message above a question, from the scrollback", () => {
  it("the viewport alone has the menu but not the message", () => {
    const m = parseAuqMenu(VIEWPORT);
    expect(m?.header).toBeTruthy();
    expect(m?.pendingText).toBeUndefined();
  });

  it("THE CASE: the rows above complete the message, start to end", () => {
    const m = withPendingTextFromScrollback(parseAuqMenu(VIEWPORT), VIEWPORT, ABOVE);
    expect(m?.pendingText).toMatch(/^Fruits, one per line:/);
    expect(m?.pendingText).toContain("4. Mango");
    expect(m?.pendingText).toContain("30. Date - Brown sweet sticky palm fruit");
    expect(m?.pendingText).not.toContain("Which fruit?");
    // the menu itself is the viewport's, unchanged
    expect(m?.options.map((o) => o.label)).toEqual(parseAuqMenu(VIEWPORT)!.options.map((o) => o.label));
  });

  it("no marker in the scrollback either: no invented message", () => {
    const m = withPendingTextFromScrollback(parseAuqMenu(VIEWPORT), VIEWPORT, ["  1. Apple - Red", "  2. Banana - Yellow"]);
    expect(m?.pendingText).toBeUndefined();
  });

  it("the previous question's answer echo above is not this turn's message", () => {
    const m = withPendingTextFromScrollback(parseAuqMenu(VIEWPORT), VIEWPORT, [
      "● User answered Claude's questions:",
      "  ⎿  · Which colour? → Blue",
    ]);
    expect(m?.pendingText ?? "").not.toContain("User answered");
  });
});
