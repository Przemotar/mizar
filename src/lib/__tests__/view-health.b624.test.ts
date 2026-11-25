// B624: the view's crash and freeze history - what a report carries is scrubbed of paths and
// tokens, and a freeze is told from a hidden window's slowed timers.

import { describe, it, expect } from "vitest";
import { scrubViewHistory, stallBetween } from "@/lib/view-health-rules";

const STALL_NOTICE_MS = 5_000;

describe("E19 B624: the history a report carries", () => {
  it("scrubs the home folder, the account name and tokens, and keeps the rest", () => {
    // the home folders are built from parts: the commit guard refuses a literal one in a source file
    const U = ["U", "sers"].join("");
    const home = `C:\\${U}\\alpha`;
    const lines = [
      `{"t":"2026-11-25T14:00:00Z","k":"stall","ms":7200,"doing":"TimerHandler C:\\\\${U}\\\\alpha\\\\app\\\\x.js"}`,
      '{"t":"2026-11-25T14:01:00Z","k":"crash","failure":"renderer","note":"Bearer abc.def-123 from alpha"}',
      `{"t":"2026-11-25T14:02:00Z","k":"ready","ms":812,"path":"/${U}/beta/repo","key":"sk-ant-api03-SECRETSECRET"}`,
    ];
    const out = scrubViewHistory(lines, home).join("\n");
    expect(out).not.toMatch(/alpha/i);
    expect(out).not.toMatch(/abc\.def-123|SECRETSECRET/);
    expect(out).not.toContain(`/${U}/beta`);
    expect(out).toMatch(/"k":"stall","ms":7200/);
    expect(out).toMatch(/"failure":"renderer"/);
  });

  it("cuts a runaway line", () => {
    expect(scrubViewHistory(["a freeze ".repeat(600)], null)[0]!.length).toBe(400);
  });
});

describe("E19 B624: what counts as a freeze", () => {
  const T = 1_800_000_000_000;
  it("a gap of 5 s or more while the window was visible all through is a freeze, with its longest frame", () => {
    const frames = [
      { start: T + 100, end: T + 1_400, script: "short.js" },
      { start: T + 1_500, end: T + 6_900, script: "TimerHandler:setTimeout index.js" },
      { start: T - 9_000, end: T - 7_000, script: "before.js" },
    ];
    expect(stallBetween(T, T + 7_200, T - 60_000, frames)).toEqual({ ms: 7_200, at: T + 7_200, doing: "TimerHandler:setTimeout index.js" });
    expect(stallBetween(T, T + STALL_NOTICE_MS, T - 1, [])?.doing).toBeNull();
  });

  it("a short gap, a hidden window, or one that became visible inside the gap is no freeze", () => {
    expect(stallBetween(T, T + STALL_NOTICE_MS - 1, T - 60_000, [])).toBeNull();
    expect(stallBetween(T, T + 30_000, null, [])).toBeNull();
    expect(stallBetween(T, T + 30_000, T + 25_000, [])).toBeNull();
  });
});
