// B252 (owner 2026-10-19): a finished turn's spinner row left in the hidden buffer re-armed the turn
// ("Creating… (7m 49s · esc to interrupt)" and the long-turn banner under a turn done at 12:03).
// FAILS BEFORE: lib/stale-status did not exist; every status armed a turn.
import { describe, it, expect } from "vitest";
import { isStaleStatus } from "@/lib/stale-status";
import type { PtyStatus } from "@/lib/pty-activity";

const st = (detail: string): PtyStatus => ({ verb: "Creating", detail, activity: null, activityDetail: null, tip: null });
const DONE = Date.parse("2026-10-19T12:03:00");

describe("B252 - a spinner older than the last turn end is the leftover of that turn", () => {
  it("the shot: 7m 49s shown at 12:06 started at 11:58, before the 12:03 end", () => {
    expect(isStaleStatus(st("7m 49s · esc to interrupt"), Date.parse("2026-10-19T12:06:00"), DONE)).toBe(true);
  });
  it("a new turn's spinner (started after the end) is live", () => {
    expect(isStaleStatus(st("12s · esc to interrupt"), Date.parse("2026-10-19T12:06:00"), DONE)).toBe(false);
  });
  it("no clock, no end yet, or no status: judged as before", () => {
    expect(isStaleStatus(st(""), Date.parse("2026-10-19T12:06:00"), DONE)).toBe(false);
    expect(isStaleStatus(st("7m 49s · esc to interrupt"), Date.parse("2026-10-19T12:06:00"), 0)).toBe(false);
    expect(isStaleStatus(null, Date.now(), DONE)).toBe(false);
  });
});
