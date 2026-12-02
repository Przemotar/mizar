// B766 (report 2026-12-02-0025, with a clip; reported before too): the activity line "Calling
// magnific, running 1 shell command" appeared and vanished while the session worked. Claude Code
// blinks the bullet of its live summary row; with the bullet off the row was read as B463's sentence
// (column 2, a `⎿` row under it), with it lit the counter did not know the verb "Calling" - so every
// other frame had no activity at all.
//
// FAILS BEFORE: the bullet-lit frame gave null.
import { describe, it, expect } from "vitest";
import { extractActivity } from "../pty-activity";

const frame = (row: string) => [
  "❯ Render the frames",
  "",
  "● I will render the frames and check the output.",
  "",
  row,
  "  ⎿  $ ffmpeg -i in.mov -vf fps=2 out/%03d.png",
  "",
  "✻ Determining… (48s · ↓ 1.2k tokens)",
];

describe("B766 - a running MCP call's summary row is the activity in both blink phases", () => {
  it.each(["Calling magnific, running 1 shell command…", "Calling magnific…", "Calling claude.ai Gmail, read 2 files…"])("%s", (row) => {
    const lit = extractActivity(frame(`● ${row}`));
    const dark = extractActivity(frame(`  ${row}`));
    expect(lit?.summary).toBe(row.replace(/…$/, ""));
    expect(dark?.summary).toBe(lit?.summary);
    expect(lit?.detail).toBe("$ ffmpeg -i in.mov -vf fps=2 out/%03d.png");
  });

  it("a finished reply that starts with 'Calling' is no activity", () => {
    expect(extractActivity(["❯ q", "", "● Calling the API twice was the bug; I fixed it.", "", "✻ Worked for 4s"])).toBeNull();
  });
});
