// B221: the gate ends with its slowest states.
import { describe, expect, it } from "vitest";
import { slowest, slowestTable } from "../gate/timing.mjs";

describe("gate timing (B221)", () => {
  const log = [{ name: "a", ms: 1000 }, { name: "b", ms: 6000 }, { name: "c", ms: 3000 }, { name: "d" }];
  it("lists the slowest first with their share", () => {
    expect(slowest(log, 2)).toEqual([{ name: "b", ms: 6000, share: 0.6 }, { name: "c", ms: 3000, share: 0.3 }]);
  });
  it("prints a table", () => {
    const t = slowestTable(log, 2);
    expect(t).toMatch(/the 2 slowest states \(of 4, 10 s/);
    expect(t.split("\n")[1]).toMatch(/6\.0 s\s+60\.0 %\s+b/);
  });
});
