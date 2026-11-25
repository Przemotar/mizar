// B389 (report 2026-10-29-0028, owner: "a line appears and disappears, so the whole session window
// jumps - unacceptable"). MEASURED on Claude Code 2.1.316 (`tui-fixtures/b389-turn-frames-2.1.316.jsonl`,
// one turn of thinking + three Bash calls, a screen every ~110 ms) through the parser StreamView uses:
//
//   1. Claude Code's own tool row `⎿  Running…` was read as an activity summary ("Running"), so a
//      line came above the spinner whenever a command started and went when the row grew its timer
//      (`Running… (3s)`): the footer grew and shrank by a line per command.
//   2. Its spinner cycles `· ✢ * ✶ ✻ ✽`; `·` and `*` are not Dingbats, so in the first seconds of a
//      turn (no `(Ns · …)` yet) two frames in six read as "no status" and the row flickered.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractActivity, extractBareStatus, extractStatusFromLines, mergeStatusFrame, type PtyStatus } from "@/lib/pty-activity";

const frames: { t: number; lines: string[] }[] = readFileSync(
  join(__dirname, "..", "tui-fixtures", "b389-turn-frames-2.1.316.jsonl"),
  "utf8",
)
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));

const working = (lines: string[]) => lines.some((l) => /^\S\s+\p{Lu}\p{L}+…/u.test(l));

describe("B389 - the spinner block keeps its height through a turn", () => {
  it("every spinner glyph Claude Code draws reads as the status, the bare shape included", () => {
    for (const g of ["·", "✢", "*", "✶", "✻", "✽"]) expect(extractBareStatus(`${g} Galloping… `)).toBe("Galloping");
    // prose is never a spinner: indented, or a word before the glyph
    expect(extractBareStatus("  ● Reading the plan…")).toBeNull();
    expect(extractBareStatus("note * Something…")).toBeNull();
  });

  it("a tool's own row (`⎿  Running…`) is not the activity summary", () => {
    expect(extractActivity(["  Bash(sleep 4)", "  ⎿  Running…", "✻ Levitating… (4s · ↓ 50 tokens)"])).toBeNull();
    expect(extractActivity(["● Reading 3 files…", "✻ Levitating… (4s · ↓ 50 tokens)"])?.summary).toBe("Reading 3 files");
  });

  it("THE CAPTURE: while Claude Code works, the row never loses its status nor gains/loses a line", () => {
    let s: PtyStatus | null = null;
    const shapes = new Set<string>();
    let busyFrames = 0;
    for (const f of frames) {
      s = mergeStatusFrame(s, extractStatusFromLines(f.lines), f.t);
      if (!working(f.lines)) continue;
      busyFrames++;
      shapes.add(s ? [s.verb ? "verb" : "-", s.activity ? "work" : "-", s.activityDetail ? "detail" : "-", s.action ? "action" : "-"].join(" ") : "null");
    }
    expect(busyFrames).toBeGreaterThan(100);
    expect([...shapes]).toEqual(["verb - - -"]);
  });
});
