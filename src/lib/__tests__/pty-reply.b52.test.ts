// B52 (owner reports 2026-10-03 00:06 and 2026-10-05 06:57): the live reply "appears and vanishes"
// while Claude Code works. The shot shows the mirrored "reply" was a tool summary row,
// `● Reading 1 file… (ctrl+o to expand)`. Claude Code 2.1.28x folds a run of tool calls into one
// such row and BLINKS its bullet while the tools run, so the row was a reply in one frame and
// nothing in the next. A summary row is never reply text, bullet on or off.
//
// FAILS BEFORE: the summary rows were mirrored as replies; with the bullet off the row was glued
// onto the previous reply.
import { describe, it, expect } from "vitest";
import { extractLiveReply } from "../pty-reply";

const screen = (row: string) => ["❯ Check the tidy tests", "", row, "", "✻ Recombobulating… (12s · esc to interrupt)"];

describe("B52 - a tool summary row is not the live reply", () => {
  it.each([
    "● Reading 1 file… (ctrl+o to expand)",
    "● Read 4 files (ctrl+o to expand)",
    "● Reading 2 files, searching for 1 pattern… (ctrl+o to expa",
    "● Searched for 1 pattern, ran 1 shell command",
    "● Thought for 8s, searched for 1 pattern, ran 1 shell command",
    "● Running 1 shell command…",
  ])("%s", (row) => {
    expect(extractLiveReply(screen(row))).toBeNull();
  });

  // B522 (reports 2026-11-16, Claude Code 2.1.326): the advisor's live row is the step, not a reply.
  it("the advisor's 'Advising using <model>' row is not a reply", () => {
    expect(extractLiveReply(screen("● Advising using Opus 5.5"))).toBeNull();
    expect(extractLiveReply(screen("● Advising using the advisor is my plan."))).toMatch(/^Advising using the advisor/);
  });

  it("a reply that merely starts with a verb and a number is still mirrored", () => {
    expect(extractLiveReply(screen("● Read 4 files and found the cause: the config path was wrong."))).toMatch(/^Read 4 files and found/);
    expect(extractLiveReply(screen("● Ran 3 tests, all green. Next I commit."))).toMatch(/^Ran 3 tests/);
  });

  it("with its bullet blinked off, the summary row does not join the reply above it", () => {
    const lines = [
      "❯ Check the tidy tests",
      "",
      "● First I look at the test file.",
      "",
      "  Reading 1 file… (ctrl+o to expand)",
      "",
      "✻ Recombobulating… (12s · esc to interrupt)",
    ];
    expect(extractLiveReply(lines)).toBe("First I look at the test file.");
  });

  it("a real reply still runs over its blank lines", () => {
    const lines = ["❯ q", "", "● One.", "", "  Two, with 3 files named.", "", "✻ Working… (2s)"];
    expect(extractLiveReply(lines)).toBe("One.\n\nTwo, with 3 files named.");
  });
});
