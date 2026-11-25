// @vitest-environment jsdom
// B386 (night review of B381, item 7): an account switch made while Mizar was closed was not
// noticed - the first account id of a run was never a switch, so a session still writing the old
// account's figures could win the gauge until its window reset. The last id is stored; the first id
// of a run is compared with it, and the sessions whose readings arrive in the first polls join the
// snapshot with their first reading.
// FAILS BEFORE: noteAccount ignored the stored id (no LAST_ACCOUNT_KEY) and the old figures won.
import { describe, it, expect, beforeEach } from "vitest";
import { accountLimits, LAST_ACCOUNT_KEY, START_SWITCH_LAZY_MS, useStatuslineFeedStore } from "../statuslineFeedStore";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";

const NOW = Date.parse("2026-11-01T20:00:00Z");
const reset7 = new Date(NOW + 3 * 86_400_000).toISOString();
const reset5 = new Date(NOW + 2 * 3_600_000).toISOString();
const reading = (uuid: string, seven: number, five: number, atMinAgo = 0): StatuslineReading =>
  ({
    session_uuid: uuid,
    at: new Date(NOW - atMinAgo * 60_000).toISOString(),
    stale: false,
    rate_limits: { five_hour: { pct: five, resets_at: reset5 }, seven_day: { pct: seven, resets_at: reset7 } },
  }) as unknown as StatuslineReading;
const gauge = () => {
  const s = useStatuslineFeedStore.getState();
  return accountLimits(s.bySession, NOW, s.switchSnapshot);
};

beforeEach(() => {
  window.localStorage.clear();
  useStatuslineFeedStore.setState({ bySession: {}, limitsHistory: [], accountId: null, switchSnapshot: null, switchLazyUntil: null });
});

describe("B386 - a switch made while Mizar was closed", () => {
  it("THE CASE: the id differs from the stored one; the idle old-account session stops winning", () => {
    window.localStorage.setItem(LAST_ACCOUNT_KEY, "acct-old");
    useStatuslineFeedStore.getState().noteAccount("acct-new", NOW);
    expect(window.localStorage.getItem(LAST_ACCOUNT_KEY)).toBe("acct-new");
    // the first polls: an idle session still carrying the old figures, a busy one that will answer
    useStatuslineFeedStore.getState().ingestAll([reading("idle-old", 62, 40), reading("busy", 61, 39)], NOW + 1_000);
    expect(gauge()).toBeNull();
    // the busy session makes a call under the new account; the idle one rewrites its old figures
    useStatuslineFeedStore.getState().ingestAll([reading("busy", 8, 3, -0.5), reading("idle-old", 62, 40, -0.5)], NOW + 30_000);
    expect(gauge()?.seven_day_pct).toBe(8);
    expect(gauge()?.five_hour_pct).toBe(3);
    expect(useStatuslineFeedStore.getState().limitsHistory.every((h) => h.seven === 8)).toBe(true);
  });

  it("readings first seen after the window are this account's", () => {
    window.localStorage.setItem(LAST_ACCOUNT_KEY, "acct-old");
    useStatuslineFeedStore.getState().noteAccount("acct-new", NOW);
    useStatuslineFeedStore.getState().ingest(reading("later", 9, 4), NOW + START_SWITCH_LAZY_MS + 1);
    expect(gauge()?.seven_day_pct).toBe(9);
  });

  it("the same id as stored, or none stored: no switch", () => {
    window.localStorage.setItem(LAST_ACCOUNT_KEY, "acct-1");
    useStatuslineFeedStore.getState().noteAccount("acct-1", NOW);
    expect(useStatuslineFeedStore.getState().switchSnapshot).toBeNull();
    window.localStorage.clear();
    useStatuslineFeedStore.setState({ accountId: null });
    useStatuslineFeedStore.getState().noteAccount("acct-2", NOW);
    expect(useStatuslineFeedStore.getState().switchSnapshot).toBeNull();
    expect(window.localStorage.getItem(LAST_ACCOUNT_KEY)).toBe("acct-2");
  });

  it("a switch during the run has no lazy window (every session's figures are known then)", () => {
    useStatuslineFeedStore.getState().noteAccount("acct-a", NOW);
    useStatuslineFeedStore.getState().ingest(reading("s", 50, 20), NOW);
    useStatuslineFeedStore.getState().noteAccount("acct-b", NOW + 5_000);
    expect(useStatuslineFeedStore.getState().switchLazyUntil).toBeNull();
    useStatuslineFeedStore.getState().ingest(reading("fresh", 7, 2), NOW + 6_000);
    expect(gauge()?.seven_day_pct).toBe(7);
  });
});
