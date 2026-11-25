// @vitest-environment jsdom
// B381 (B370 review, item 2): after a switch to another account the old account's statusline files
// kept winning the gauge until their window reset (up to 7 days): each session's file carries the
// figures of ITS last API response (B370), so a session idle since the switch still wrote the old
// account's 7d figure. The usage poll now names the signed-in account; on a change every session's
// figures are snapshotted, and a reading still carrying them does not count until it changes.
import { describe, it, expect, beforeEach } from "vitest";
import { accountLimits, fromBeforeSwitch, limitSignature, useStatuslineFeedStore } from "../statuslineFeedStore";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";

const NOW = Date.parse("2026-10-27T01:00:00Z");
const reset7 = new Date(NOW + 3 * 86_400_000).toISOString();
const reset5 = new Date(NOW + 2 * 3_600_000).toISOString();
const reading = (uuid: string, seven: number, five: number, atMinAgo: number): StatuslineReading =>
  ({
    session_uuid: uuid,
    at: new Date(NOW - atMinAgo * 60_000).toISOString(),
    stale: false,
    rate_limits: { five_hour: { pct: five, resets_at: reset5 }, seven_day: { pct: seven, resets_at: reset7 } },
  }) as unknown as StatuslineReading;

beforeEach(() => {
  window.localStorage.clear();
  useStatuslineFeedStore.setState({ bySession: {}, limitsHistory: [], accountId: null, switchSnapshot: null, switchLazyUntil: null });
});

describe("B381: an account switch", () => {
  it("THE CASE: the idle session of the old account stops winning; a session that answered since counts", () => {
    const st = useStatuslineFeedStore.getState();
    st.noteAccount("acct-old");
    st.ingestAll([reading("idle-old", 62, 40, 30), reading("busy", 55, 30, 20)], NOW);
    expect(accountLimits(useStatuslineFeedStore.getState().bySession, NOW)?.seven_day_pct).toBe(62);
    useStatuslineFeedStore.getState().noteAccount("acct-new");
    // the busy session makes a call under the new account; the idle one rewrites its old figures
    useStatuslineFeedStore.getState().ingestAll([reading("busy", 8, 3, 0), reading("idle-old", 62, 40, 0)], NOW);
    const s = useStatuslineFeedStore.getState();
    const limits = accountLimits(s.bySession, NOW, s.switchSnapshot);
    expect(limits?.seven_day_pct).toBe(8);
    expect(limits?.five_hour_pct).toBe(3);
  });

  it("the pace history starts again and takes no old-account sample", () => {
    const st = useStatuslineFeedStore.getState();
    st.noteAccount("acct-old");
    st.ingest(reading("idle-old", 62, 40, 30), NOW);
    expect(useStatuslineFeedStore.getState().limitsHistory).toHaveLength(1);
    useStatuslineFeedStore.getState().noteAccount("acct-new");
    expect(useStatuslineFeedStore.getState().limitsHistory).toHaveLength(0);
    useStatuslineFeedStore.getState().ingest(reading("idle-old", 62, 40, 0), NOW);
    expect(useStatuslineFeedStore.getState().limitsHistory).toHaveLength(0);
  });

  it("the first account seen is no switch, and the same id again changes nothing", () => {
    const st = useStatuslineFeedStore.getState();
    st.ingest(reading("a", 10, 5, 5), NOW);
    st.noteAccount("acct-1");
    expect(useStatuslineFeedStore.getState().switchSnapshot).toBeNull();
    const before = useStatuslineFeedStore.getState();
    useStatuslineFeedStore.getState().noteAccount("acct-1");
    useStatuslineFeedStore.getState().noteAccount(null);
    expect(useStatuslineFeedStore.getState()).toBe(before);
  });

  it("a reading counts again once its figures change", () => {
    const r = reading("x", 62, 40, 0);
    const snap = { x: limitSignature(r) };
    expect(fromBeforeSwitch(snap, r)).toBe(true);
    expect(fromBeforeSwitch(snap, reading("x", 63, 40, 0))).toBe(false);
    expect(fromBeforeSwitch(null, r)).toBe(false);
  });
});
