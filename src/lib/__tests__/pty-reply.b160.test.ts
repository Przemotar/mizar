// B160 (owner report 2026-10-13 15:03, with a clip): a long reply in a working pane showed and hid
// as a whole, several times in five seconds, until the transcript caught up. Measured on 2.1.296
// with a timeline probe: Claude Code writes a text block to the transcript only together with the
// tool call after it, seconds after the text is on screen; meanwhile the running tool under the
// text blinks its bullet (and swaps between the folded `⏺ Running 1 shell command…` row and its
// description over a `⎿  $` row). With the bullet lit the tool was the newest block, and the
// parser gave up instead of reading the reply above it.
//
// FAILS BEFORE: both fixtures parsed to null (the frames with the bullet off parsed to the plan).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { extractLiveReply } from "../pty-reply";

const FIXTURES = join(__dirname, "..", "tui-fixtures");
const screen = (name: string) => parseFixtureFile(readFileSync(join(FIXTURES, name), "utf8"), name).lines;

describe("B160 - the reply stays while the tool under it runs", () => {
  it("under the folded summary row, the plan above is the live reply", () => {
    const text = extractLiveReply(screen("stream-reply-tool-summary-row-2.1.296.txt"));
    expect(text).toMatch(/^Publishing an Open-Source Desktop App: Plan/);
    expect(text).not.toMatch(/Running 1 shell command/);
  });

  it("under the description with its bullet lit, the plan above is the live reply", () => {
    const text = extractLiveReply(screen("stream-reply-tool-description-2.1.296.txt"));
    expect(text).toMatch(/^Publishing an Open-Source Desktop App: Plan/);
    expect(text).not.toMatch(/Running the 8-second|python3/);
  });

  it("a reply above a thinking row is still read", () => {
    const lines = ["❯ q", "", "● First part of the answer.", "", "● Thinking for 2s", "", "✻ Percolating… (3s)"];
    expect(extractLiveReply(lines)).toBe("First part of the answer.");
  });

  it("nothing above the tool but the prompt echo: still no reply", () => {
    const lines = ["❯ q", "", "● Running 1 shell command…", "", "✻ Percolating… (3s)"];
    expect(extractLiveReply(lines)).toBeNull();
  });

  it("the previous turn's answer above the prompt echo is never read", () => {
    const lines = ["● The old answer.", "", "❯ q", "", "● Running 1 shell command…", "", "✻ Percolating… (3s)"];
    expect(extractLiveReply(lines)).toBeNull();
  });
});
