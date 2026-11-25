// s836 point E — a finished worker shown as RUNNING with a four-hour clock.
//
// What the owner saw at 20:18: "1 RUNNING · Queue watcher loop f… 4:05:42" for a subagent that had
// filed its report at 16:55. The row's liveness was derived from the ABSENCE of a completion report
// in the CURRENT launcher process - he had restarted Claude Code, the report belonged to the
// previous one, and nothing else ever contradicted "running".
//
// The rule these tests pin: "running" is positive evidence (a recent transcript write). Silence
// past the stale window is "stopped / unknown", never a ticking clock.

import { describe, it, expect } from "vitest";
import {
  subagentDot,
  dotIsRunning,
  subagentHeader,
  DOT_GLYPH,
  DOT_TITLE,
  STALE_WINDOW_MS,
  WRITING_WINDOW_MS,
} from "../subagent-row";

const NOW = Date.UTC(2026, 8, 14, 20, 18, 0);
const HOURS = 3_600_000;

describe("a subagent whose transcript went silent is not running", () => {
  it("THE CASE: last write four hours ago, no report in this process", () => {
    const dot = subagentDot({ finished: false, lastActivityMs: NOW - 4 * HOURS, now: NOW });
    expect(dot).toBe("stale");
    expect(dotIsRunning(dot)).toBe(false);
    expect(DOT_GLYPH[dot]).toBe("⊘");
    expect(DOT_TITLE[dot]).toContain("NOT running");
  });

  it("the boundary is the owner's ten minutes", () => {
    expect(subagentDot({ lastActivityMs: NOW - STALE_WINDOW_MS, now: NOW })).toBe("idle");
    expect(subagentDot({ lastActivityMs: NOW - STALE_WINDOW_MS - 1, now: NOW })).toBe("stale");
  });

  it("a live agent is unaffected", () => {
    expect(subagentDot({ lastActivityMs: NOW - 5_000, now: NOW })).toBe("working");
    expect(subagentDot({ lastActivityMs: NOW - WRITING_WINDOW_MS - 1_000, now: NOW })).toBe("idle");
    expect(dotIsRunning(subagentDot({ lastActivityMs: NOW - 5_000, now: NOW }))).toBe(true);
  });

  it("a filed report still wins over any age", () => {
    expect(subagentDot({ finished: true, lastActivityMs: NOW - 4 * HOURS, now: NOW })).toBe("finished");
    expect(subagentDot({ failed: true, lastActivityMs: NOW - 4 * HOURS, now: NOW })).toBe("failed");
  });

  it("the header counts stale rows apart instead of calling them running", () => {
    expect(subagentHeader(0, 2, 1)).toBe("SUBAGENTS · 0 running · 1 stopped / unknown · 2 finished");
    expect(subagentHeader(1, 0, 0)).toBe("SUBAGENTS · 1 running");
  });
});
