// @vitest-environment jsdom
//
// B398 Stage 1: the spend-rate store - fed by statusline readings (each session's cumulative cost),
// a priced-usage path for sessions without one, the local hourly history and the alert.
import { describe, it, expect, beforeEach } from "vitest";
import { ALERT_IDLE, HOUR_MS, MINUTE_MS } from "@/lib/spend-rate";
import { SAVE_EVERY_MS, STORAGE_KEY, loadHours, saveDue, spendSnapshot, useSpendRateStore } from "../spendRateStore";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";

const T0 = Date.parse("2026-11-01T10:00:00Z");
const min = (n: number) => T0 + n * MINUTE_MS;
const utcHour = (ms: number) => new Date(ms).getUTCHours();

const reading = (uuid: string, atMs: number, cost: number | null, model = "Opus 5.5", name: string | null = uuid): StatuslineReading =>
  ({
    session_uuid: uuid,
    at: new Date(atMs).toISOString(),
    stale: false,
    cost_usd: cost,
    session_name: name,
    model: { id: "claude-opus-5-5", display_name: model },
  }) as unknown as StatuslineReading;

const reset = () =>
  useSpendRateStore.setState({ marks: {}, usageSeen: {}, minutes: {}, longSteps: {}, hours: [], info: {}, alert: ALERT_IDLE, lastAlert: null, saved: { atMs: 0, hourMs: 0 } });

beforeEach(() => {
  window.localStorage.clear();
  reset();
});

describe("spendRateStore.ingestReadings", () => {
  it("THE CASE: at Mizar's start every session's file carries its old total; none of it reads as spend", () => {
    useSpendRateStore.getState().ingestReadings([reading("alpha", min(0), 120), reading("beta", min(0), 80)], min(0));
    expect(spendSnapshot(useSpendRateStore.getState(), min(1), utcHour).ratePerH).toBe(0);
  });
  it("the next readings' steps make the rate; the hover names the top session with its model", () => {
    const st = useSpendRateStore.getState();
    st.ingestReadings([reading("alpha", min(0), 10), reading("beta", min(0), 5)], min(0));
    st.ingestReadings([reading("alpha", min(5), 10.5)], min(5));
    st.ingestReadings([reading("beta", min(5), 6.5)], min(5));
    const snap = spendSnapshot(useSpendRateStore.getState(), min(5), utcHour);
    expect(snap.ratePerH).toBeCloseTo(2 * 4); // $2 in the last 15 min
    expect(snap.top[0]).toMatchObject({ sessionUuid: "beta", name: "beta", model: "Opus 5.5" });
    expect(snap.top[0]!.share).toBeCloseTo(0.75);
  });
  it("the poll re-reading an unchanged file does not count the step twice", () => {
    const st = useSpendRateStore.getState();
    st.ingestReadings([reading("alpha", min(0), 1)], min(0));
    st.ingestReadings([reading("alpha", min(2), 2)], min(2));
    st.ingestReadings([reading("alpha", min(2), 2)], min(3));
    expect(spendSnapshot(useSpendRateStore.getState(), min(3), utcHour).ratePerH).toBeCloseTo(4);
  });
  it("a reading without a cost is not a zero: it neither spends nor sets a baseline", () => {
    const st = useSpendRateStore.getState();
    st.ingestReadings([reading("alpha", min(0), null)], min(0));
    expect(useSpendRateStore.getState().marks).toEqual({});
  });
  it("spend lands in the hourly history and is written to localStorage", () => {
    const st = useSpendRateStore.getState();
    st.ingestReadings([reading("alpha", min(0), 1)], min(0));
    st.ingestReadings([reading("alpha", min(1), 3)], min(1));
    expect(useSpendRateStore.getState().hours).toEqual([{ hourMs: T0, usd: 2, activeMinutes: 1 }]);
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)).toEqual([{ hourMs: T0, usd: 2, activeMinutes: 1 }]);
  });
});

describe("spendRateStore.ingestUsage (a session without a statusline reading)", () => {
  it("prices one API call once, however many records repeat it", () => {
    const st = useSpendRateStore.getState();
    const usage = { input_tokens: 0, output_tokens: 50_000 }; // opus 5.5 output $20/MTok -> $1
    st.ingestUsage("gamma", "call-1", min(1), usage, "claude-opus-5-5", min(1));
    st.ingestUsage("gamma", "call-1", min(1), usage, "claude-opus-5-5", min(1));
    expect(spendSnapshot(useSpendRateStore.getState(), min(1), utcHour).ratePerH).toBeCloseTo(4);
  });
  it("a session whose readings carry its cost is not counted a second time from its usage", () => {
    const st = useSpendRateStore.getState();
    st.ingestReadings([reading("alpha", min(0), 1)], min(0));
    st.ingestUsage("alpha", "call-1", min(1), { output_tokens: 50_000 }, "claude-opus-5-5", min(1));
    expect(spendSnapshot(useSpendRateStore.getState(), min(1), utcHour).ratePerH).toBe(0);
  });
});

describe("spendRateStore.evaluate", () => {
  it("fires one alert after 5 minutes at 3x the usual pace, naming the top session", () => {
    // usual pace: $2/h over the last 24 h
    useSpendRateStore.setState({ hours: [{ hourMs: T0 - HOUR_MS, usd: 2, activeMinutes: 60 }] });
    const st = useSpendRateStore.getState();
    st.ingestReadings([reading("alpha", min(0), 0), reading("beta", min(0), 0)], min(0));
    // $2 in 15 min = $8/h = 4x
    st.ingestReadings([reading("beta", min(1), 2), reading("alpha", min(1), 0.1)], min(1));
    expect(useSpendRateStore.getState().evaluate(min(1)).multiple).toBeCloseTo(4.2);
    expect(useSpendRateStore.getState().lastAlert).toBeNull();
    useSpendRateStore.getState().evaluate(min(6));
    expect(useSpendRateStore.getState().lastAlert).toMatchObject({ atMs: min(6), sessionUuid: "beta" });
    useSpendRateStore.getState().evaluate(min(7));
    expect(useSpendRateStore.getState().lastAlert!.atMs).toBe(min(6));
  });
});

describe("loadHours", () => {
  it("reads the kept history back, and a corrupt entry costs the history, not the app", () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([{ hourMs: T0, usd: 3, activeMinutes: 12 }]));
    expect(loadHours(T0)).toEqual([{ hourMs: T0, usd: 3, activeMinutes: 12 }]);
    window.localStorage.setItem(STORAGE_KEY, "{not json");
    expect(loadHours(T0)).toEqual([]);
  });
});

describe("saveDue", () => {
  it("writes at most once a minute within one hour, and at once when a new hour starts", () => {
    const hours = [{ hourMs: T0, usd: 1, activeMinutes: 1 }];
    expect(saveDue({ atMs: min(1), hourMs: T0 }, hours, min(1) + SAVE_EVERY_MS - 1)).toBe(false);
    expect(saveDue({ atMs: min(1), hourMs: T0 }, hours, min(1) + SAVE_EVERY_MS)).toBe(true);
    expect(saveDue({ atMs: min(1), hourMs: T0 - HOUR_MS }, hours, min(1) + 1)).toBe(true);
  });
});

describe("review fixes", () => {
  it("two shims of one session racing (a slightly lower total, newer `at`) count the session's spend once", () => {
    const st = useSpendRateStore.getState();
    st.ingestReadings([reading("alpha", min(0), 10)], min(0));
    st.ingestReadings([reading("alpha", min(1), 9.8)], min(1));
    st.ingestReadings([reading("alpha", min(2), 10.2)], min(2));
    expect(spendSnapshot(useSpendRateStore.getState(), min(2), utcHour).ratePerH).toBeCloseTo(0.2 * 4);
  });
  it("a long silent gap feeds the rate and the sparkline but never starts an alert", () => {
    useSpendRateStore.setState({ hours: [{ hourMs: T0 - HOUR_MS, usd: 2, activeMinutes: 60 }] });
    const st = useSpendRateStore.getState();
    st.ingestReadings([reading("beta", min(0), 0)], min(0));
    st.ingestReadings([reading("beta", min(40), 8)], min(40)); // $8 over 40 min, no redraw between
    const first = useSpendRateStore.getState().evaluate(min(40));
    // spread over the gap at $0.2 a minute: the window holds minutes 26-39, $11.2/h, not the $32/h of a 15-min squeeze
    expect(first.ratePerH).toBeCloseTo(0.2 * 14 * 4);
    expect(first.spark.some((v) => v > 0)).toBe(true);
    expect(first.alertMultiple).toBe(0);
    useSpendRateStore.getState().evaluate(min(46));
    expect(useSpendRateStore.getState().lastAlert).toBeNull();
  });
  it("ingestUsage remembers recent call ids per key: A, B, A counts A once", () => {
    const st = useSpendRateStore.getState();
    const usage = { output_tokens: 50_000 }; // $1 at opus 5.5
    st.ingestUsage("gamma", "A", min(1), usage, "claude-opus-5-5", min(1));
    st.ingestUsage("gamma", "B", min(1), usage, "claude-opus-5-5", min(1));
    st.ingestUsage("gamma", "A", min(1), usage, "claude-opus-5-5", min(1));
    expect(spendSnapshot(useSpendRateStore.getState(), min(1), utcHour).ratePerH).toBeCloseTo(2 * 4);
    expect(useSpendRateStore.getState().usageSeen.gamma).toEqual(["A", "B"]);
  });
  it("the alert names the top session with its model and subagents", () => {
    useSpendRateStore.setState({ hours: [{ hourMs: T0 - HOUR_MS, usd: 2, activeMinutes: 60 }] });
    const st = useSpendRateStore.getState();
    st.ingestReadings([reading("beta", min(0), 0)], min(0));
    st.noteSubagents("beta", 6);
    st.ingestReadings([reading("beta", min(1), 2)], min(1));
    useSpendRateStore.getState().evaluate(min(1));
    useSpendRateStore.getState().evaluate(min(6));
    expect(useSpendRateStore.getState().lastAlert).toMatchObject({ sessionUuid: "beta", name: "beta", model: "Opus 5.5", subagents: 6 });
  });
});
