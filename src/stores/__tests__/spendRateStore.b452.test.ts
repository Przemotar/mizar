// @vitest-environment jsdom
//
// B452 (report 2026-11-02-0954): the rate counts every Claude Code session on the machine - each API
// call's usage from the transcripts - not only the sessions Mizar runs (their statusline cost).
import { describe, it, expect, beforeEach, vi } from "vitest";
import { ALERT_IDLE, MINUTE_MS, usdOfUsage } from "@/lib/spend-rate";
import { spendSnapshot, useSpendRateStore } from "../spendRateStore";
import { withTabNames } from "@/lib/spend-rate-driver";
import { startMachineUsageFeed } from "@/lib/machine-usage-feed";
import type { MachineUsageRecord } from "@/lib/ipc/machine-usage";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";

const T0 = Date.parse("2026-11-02T10:00:00Z");
const min = (n: number) => T0 + n * MINUTE_MS;
const utcHour = (ms: number) => new Date(ms).getUTCHours();

const call = (session: string, id: string, atMs: number, out: number, extra: Partial<MachineUsageRecord> = {}): MachineUsageRecord => ({
  session_id: session,
  project: "gamma",
  api_call_id: id,
  at_ms: atMs,
  model: "claude-opus-5-5",
  input_tokens: 10,
  output_tokens: out,
  cache_read_tokens: 20_000,
  cache_creation_tokens: 1_000,
  cache_creation_1h: 0,
  subagent: false,
  ...extra,
});
const usd = (c: MachineUsageRecord) =>
  usdOfUsage({ input_tokens: c.input_tokens, output_tokens: c.output_tokens, cache_read_tokens: c.cache_read_tokens, cache_creation_tokens: c.cache_creation_tokens, cache_creation_1h: c.cache_creation_1h }, c.model);

const reading = (uuid: string, atMs: number, cost: number): StatuslineReading =>
  ({ session_uuid: uuid, at: new Date(atMs).toISOString(), stale: false, cost_usd: cost, session_name: null, model: { id: "claude-opus-5-5", display_name: "Opus 5.5" } }) as unknown as StatuslineReading;

beforeEach(() => {
  window.localStorage.clear();
  useSpendRateStore.setState({ marks: {}, usageSeen: {}, minutes: {}, longSteps: {}, hours: [], info: {}, alert: ALERT_IDLE, lastAlert: null, saved: { atMs: 0, hourMs: 0 }, machineFeed: false });
});

describe("B452 the machine-wide rate", () => {
  it("THE CASE: sessions Mizar does not run - and their subagents - count; each call once", () => {
    const a = call("outside-1", "m1:r1", min(1), 2_000);
    const sub = call("outside-1", "m2:r2", min(2), 4_000, { subagent: true });
    const b = call("outside-2", "m3:r3", min(3), 1_000, { project: "delta", model: "claude-sonnet-5-5" });
    useSpendRateStore.getState().ingestMachineUsage([a, sub, b, a], min(3));
    const snap = spendSnapshot(useSpendRateStore.getState(), min(4), utcHour);
    expect(snap.ratePerH).toBeCloseTo((usd(a) + usd(sub) + usd(b)) * 4, 6);
    expect(snap.top[0]).toMatchObject({ sessionUuid: "outside-1", project: "gamma", model: "Opus 5.5" });
    expect(snap.top.find((t) => t.sessionUuid === "outside-2")).toMatchObject({ project: "delta", model: "Sonnet 5.5" });
  });

  it("the switch: the statusline steps of Mizar's sessions are taken back out, nothing counts twice", () => {
    const st = useSpendRateStore.getState();
    st.ingestReadings([reading("pane-1", min(0), 10)], min(0));
    st.ingestReadings([reading("pane-1", min(2), 12)], min(2)); // $2 from the statusline step
    expect(spendSnapshot(useSpendRateStore.getState(), min(3), utcHour).ratePerH).toBeCloseTo(8);
    const c = call("pane-1", "m1:r1", min(2), 3_000);
    useSpendRateStore.getState().ingestMachineUsage([c], min(3));
    const s = useSpendRateStore.getState();
    expect(spendSnapshot(s, min(3), utcHour).ratePerH).toBeCloseTo(usd(c) * 4, 6);
    expect(s.hours.reduce((x, h) => x + h.usd, 0)).toBeCloseTo(usd(c), 6);
    // later readings only name the session; the transcripts count
    useSpendRateStore.getState().ingestReadings([reading("pane-1", min(4), 20)], min(4));
    expect(spendSnapshot(useSpendRateStore.getState(), min(4), utcHour).ratePerH).toBeCloseTo(usd(c) * 4, 6);
  });

  it("an empty first answer still switches the source (the feed is there, nothing ran)", () => {
    useSpendRateStore.getState().ingestMachineUsage([], min(0));
    expect(useSpendRateStore.getState().machineFeed).toBe(true);
  });

  it("the hover names a pane by its tab, any other session by its project folder", () => {
    useSpendRateStore.getState().ingestMachineUsage([call("pane-1", "a", min(1), 500), call("outside-1", "b", min(1), 900)], min(1));
    const snap = withTabNames(spendSnapshot(useSpendRateStore.getState(), min(2), utcHour), { "pane-1": "alpha" });
    expect(snap.top.map((t) => [t.sessionUuid, t.name])).toEqual([
      ["outside-1", "gamma"],
      ["pane-1", "alpha"],
    ]);
  });

  it("the feed ingests the window at once and each pushed batch; stop unlistens", async () => {
    const ingest = vi.fn();
    let push: ((rs: MachineUsageRecord[]) => void) | null = null;
    const unlisten = vi.fn();
    const stop = startMachineUsageFeed({
      ingest,
      read: async () => [call("s", "x", min(0), 1)],
      listen: async (cb) => {
        push = cb;
        return unlisten;
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(ingest).toHaveBeenCalledWith([expect.objectContaining({ api_call_id: "x" })]);
    push!([call("s", "y", min(1), 1)]);
    expect(ingest).toHaveBeenLastCalledWith([expect.objectContaining({ api_call_id: "y" })]);
    stop();
    expect(unlisten).toHaveBeenCalled();
    push!([call("s", "z", min(2), 1)]);
    expect(ingest).toHaveBeenCalledTimes(2);
  });
});
