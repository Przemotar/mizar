// B123 (owner report 2026-10-12 09:32, with a clip): a faded line ("Checking what ... know about
// paths") appeared above the spinner and vanished, again and again, while the raw terminal kept it
// steady. Claude Code 2.1.296 draws a running tool as its DESCRIPTION under the bullet, with the
// command on a `⎿` row below (`● Writing "probe" into probe-note.txt` / `⎿  $ echo probe > ...`,
// the cc-update probe's permission screen), and blinks that bullet while the tool runs. The row
// names no tool, so it was mirrored as the live reply in one frame and gone in the next.
//
// FAILS BEFORE: the description was returned as the reply; with the bullet off it was glued onto
// the reply above it.
import { describe, it, expect } from "vitest";
import { extractLiveReply } from "../pty-reply";

const SPINNER = "✻ Percolating… (52s · ↓ 4.0k tokens)";

describe("B123 - a running tool's description is not the live reply", () => {
  it("the 2.1.296 shape: description under the bullet, the command on a ⎿ row", () => {
    const lines = [
      "❯ Run exactly this shell command with the Bash tool and nothing else: echo probe > probe-note.txt",
      "",
      '● Writing "probe" into probe-note.txt in the working directory',
      "  ⎿  $ echo probe > probe-note.txt",
      "",
      SPINNER,
    ];
    expect(extractLiveReply(lines)).toBeNull();
  });

  it("a description that wraps onto a second row is still a tool", () => {
    const lines = [
      "❯ q",
      "",
      "● Checking what the foreground and apps modules know about paths before the profile",
      "  module is written",
      "  ⎿  $ sed -n 55,80p engine/foreground.rs",
      "",
      SPINNER,
    ];
    expect(extractLiveReply(lines)).toBeNull();
  });

  it("with its bullet blinked off, the description does not join the reply above it", () => {
    const lines = [
      "❯ q",
      "",
      "● First I look at the module.",
      "",
      "  Checking what foreground and apps modules know about paths",
      "  ⎿  $ sed -n 55,80p engine/foreground.rs",
      "",
      SPINNER,
    ];
    expect(extractLiveReply(lines)).toBe("First I look at the module.");
  });

  it("a reply with no ⎿ row under it is still mirrored, over its blank lines", () => {
    const lines = ["❯ q", "", "● One.", "", "  Two, still the reply.", "", SPINNER];
    expect(extractLiveReply(lines)).toBe("One.\n\nTwo, still the reply.");
  });
});
