// s839 obs 15 (owner, 17:47) — "`/compact` should show that progress and 'Compacting conversation…'
// with the time, the way Claude Code does."
//
// The pane drew its own synthetic spinner (`✻ Osmosing… (21s)`) while the terminal two inches below
// drew CC's real row with a bar. Every screen below is VERBATIM from one live capture: interactive
// `claude` 2.1.272 on a 200x50 pty, one model turn, then `/compact`, the raw byte log recorded with
// timestamps and replayed through @xterm/headless at the same grid (`src/lib/tui-fixtures/`).
//
// The fact the first test pins is the one that would have made a stricter parser useless: for the
// first 16.2 s of that compaction CC printed the row with NO elapsed at all.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { extractCompactProgress, extractStatusFromLines } from "../pty-activity";
import { parseFixtureFile } from "../tui-drift";

const fixture = (name: string) =>
  parseFixtureFile(readFileSync(resolve(__dirname, "../tui-fixtures", name), "utf8"), name).lines;

describe("the /compact progress row (s839 obs 15)", () => {
  it("parses the first seconds, where CC prints no elapsed at all", () => {
    const p = extractCompactProgress(fixture("compact-progress-start.txt"));
    expect(p).not.toBeNull();
    expect(p!.label).toBe("Compacting conversation");
    expect(p!.elapsed, "CC did not start printing `(Ns)` until 16.2 s in — measured").toBeNull();
    expect(p!.percent).toBe(0);
    expect(p!.filled).toBe(0);
    expect(p!.total).toBeGreaterThan(10);
  });

  it("parses the running row: label, elapsed, percent and CC's own bar fill", () => {
    const p = extractCompactProgress(fixture("compact-progress.txt"));
    expect(p).not.toBeNull();
    expect(p!.label).toBe("Compacting conversation");
    expect(p!.elapsed).toBe("17s");
    expect(p!.percent).toBe(17);
    expect(p!.filled).toBe(7);
    expect(p!.total).toBe(40);
  });

  it("returns null once the compaction is done — a finished bar must not linger", () => {
    expect(extractCompactProgress(fixture("compact-done.txt"))).toBeNull();
  });

  it("gives the progress row to the pane as the session's status, ahead of any spinner verb", () => {
    const status = extractStatusFromLines(fixture("compact-progress.txt"));
    expect(status?.compact?.percent).toBe(17);
    expect(status?.verb).toBe("Compacting conversation");
    expect(status?.detail).toBe("17s");
  });

  it("refuses a bare progress bar with no label above it (someone else's meter)", () => {
    expect(extractCompactProgress(["   ▰▰▱▱▱▱▱▱ 25%"])).toBeNull();
    expect(extractCompactProgress(["$ pip install foo", "   ▰▰▱▱▱▱▱▱ 25%"])).toBeNull();
  });
});
