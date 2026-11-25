// B162 (owner report 2026-10-13 17:35, with a clip): a "Background command "…" completed (exit code
// 0)" block above the spinner showed, faded and hid, pushing the pane's content up and down.
// Measured on 2.1.296 (timeline probe, and the reported session's transcript): a task notification
// Claude Code delivers is drawn under the reply bullet and opens a turn the way a prompt echo does;
// the pane already draws it from the transcript. Mirrored as the live reply it showed twice, and it
// came and went with the running tool's bullet under it.
//
// FAILS BEFORE: the fixture and the first two cases parsed to the notification.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { extractLiveReply } from "../pty-reply";

const FIXTURES = join(__dirname, "..", "tui-fixtures");
const screen = (name: string) => parseFixtureFile(readFileSync(join(FIXTURES, name), "utf8"), name).lines;
const SPINNER = "✻ Considering… (19s · ↓ 1.3k tokens)";

describe("B162 - a task notification is never the live reply", () => {
  it("the measured screen: the notification under the bullet reads null", () => {
    expect(extractLiveReply(screen("stream-reply-notice-2.1.296.txt"))).toBeNull();
  });

  it("a notification over a running tool whose bullet is off: null, not the notification", () => {
    const lines = [
      "❯ an older message",
      "",
      "● The older answer.",
      "",
      '● Background command "Wait for the test release build" completed (exit code 0)',
      "",
      "  Checking the release artifacts",
      "  ⎿  $ ls dist",
      "",
      SPINNER,
    ];
    expect(extractLiveReply(lines)).toBeNull();
  });

  it("the previous answer above a notification is not this turn's reply", () => {
    const lines = ["❯ q", "", "● The older answer.", "", '● Agent "reviewer" finished', "", SPINNER];
    expect(extractLiveReply(lines)).toBeNull();
  });

  it("a reply the notification's turn writes under it is mirrored", () => {
    const lines = [
      "❯ q",
      "",
      '● Background command "Wait for the probe build" completed (exit code 0)',
      "",
      "● The build finished, so I check the artifacts next.",
      "",
      SPINNER,
    ];
    expect(extractLiveReply(lines)).toBe("The build finished, so I check the artifacts next.");
  });

  it("prose that merely mentions a background command is still a reply", () => {
    const lines = ["❯ q", "", "● Background commands are listed in the panel.", "", SPINNER];
    expect(extractLiveReply(lines)).toBe("Background commands are listed in the panel.");
  });
});
