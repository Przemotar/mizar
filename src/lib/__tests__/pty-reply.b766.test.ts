// B766 (report 2026-12-02-0025, with a clip; reported before too): in a working pane the line
// "Calling magnific, running 1 shell command…" kept appearing and vanishing. Claude Code folds a
// running MCP call and a shell into one summary row under a blinking bullet (B52, B653's class);
// the row's MCP clause carries no count ("Calling magnific"), so the summary test refused the row
// and, with the bullet lit, it was mirrored as the live reply; with the bullet off it was not.
//
// FAILS BEFORE: the bullet-on frame mirrored "Calling magnific, running 1 shell command…".
import { describe, it, expect } from "vitest";
import { extractLiveReply } from "../pty-reply";

const reply = "● I will render the frames and check the output.";
const frame = (row: string) => ["❯ Render it", "", reply, "", row, "", "✻ Determining… (48s · ↓ 1.2k tokens)"];

describe("B766 - an MCP call folded with other tools is a summary row, not the reply", () => {
  it.each([
    "● Calling magnific, running 1 shell command…",
    "● Calling magnific, running 1 shell command… (ctrl+o to expand)",
    "● Calling claude.ai Gmail, read 2 files…",
    "● Ran 1 shell command, calling magnific…",
  ])("%s: both blink phases mirror the same reply", (row) => {
    const on = extractLiveReply(frame(row));
    const off = extractLiveReply(frame(row.replace(/^● /, "  ")));
    expect(on).toBe("I will render the frames and check the output.");
    expect(off).toBe(on);
  });

  it("the row alone is no reply", () => {
    expect(extractLiveReply(["❯ q", "", "● Calling magnific, running 1 shell command…", "", "✻ Working… (3s)"])).toBeNull();
  });

  it("prose that starts with 'Calling' and has a comma is still a reply", () => {
    expect(extractLiveReply(["❯ q", "", "● Calling the API twice was the bug, so I fixed the retry.", "", "✻ Working… (3s)"])).toMatch(/^Calling the API twice/);
  });
});
