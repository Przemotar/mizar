import { describe, expect, it } from "vitest";
import { createRecordTally } from "@/lib/record-tally";

describe("B765: the page's record tally", () => {
  it("writes once a minute, with the count, and the rest at stop", () => {
    let t = 0;
    const lines: string[] = [];
    const tally = createRecordTally("abc", (l) => lines.push(l), { now: () => t });
    tally.note();
    t = 30_000;
    tally.note();
    expect(lines).toEqual([]);
    t = 60_000;
    tally.note();
    expect(lines).toEqual(["B765 pane abc: 3 record(s) reached the page in 60 s"]);
    t = 70_000;
    tally.note();
    tally.stop();
    expect(lines[1]).toBe("B765 pane abc: 1 record(s) reached the page in 10 s");
  });
  it("says nothing for a pane that received nothing", () => {
    const lines: string[] = [];
    createRecordTally("abc", (l) => lines.push(l)).stop();
    expect(lines).toEqual([]);
  });
});
