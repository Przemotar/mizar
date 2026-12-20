// B297: the feed store - one reading per session, a limits history across sessions.
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  appendSamples,
  mergeReading,
  accountLimits,
  useStatuslineFeedStore,
  HISTORY_WINDOW_MS,
} from "@/stores/statuslineFeedStore";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";

export const reading = (over: Partial<StatuslineReading> & { session_uuid: string; at: string }): StatuslineReading => ({
  age_seconds: 1,
  stale: false,
  model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
  context_window: { used_pct: 41, size: 1_000_000, total_input: 410_000, total_output: 1200, measured: true },
  cost_usd: 3.42,
  effort: "high",
  fast_mode: false,
  thinking: true,
  prompt_cache: { warm: true, caching_observed: true, expires_at: null, hit_ratio: 0.9 },
  session_name: null,
  exceeds_200k: true,
  rate_limits: { five_hour: { pct: 62, resets_at: "2026-10-23T13:00:00+00:00" }, seven_day: { pct: 30, resets_at: null } },
  cc_version: "2.1.309",
  ...over,
});

const NOW = Date.parse("2026-10-23T10:00:00Z");

describe("statuslineFeedStore", () => {
  beforeEach(() => useStatuslineFeedStore.setState({ bySession: {}, limitsHistory: [] }));

  it("keeps the newest reading per session and never lets an older one overwrite it", () => {
    let by = mergeReading({}, reading({ session_uuid: "a", at: "2026-10-23T09:00:00+00:00" }));
    by = mergeReading(by, reading({ session_uuid: "a", at: "2026-10-23T09:05:00+00:00", cost_usd: 4 }));
    expect(by.a.cost_usd).toBe(4);
    by = mergeReading(by, reading({ session_uuid: "a", at: "2026-10-23T08:00:00+00:00", cost_usd: 1 }));
    expect(by.a.cost_usd).toBe(4);
  });

  it("B299 (6): the same instant again keeps the previous object unless it turned stale", () => {
    const first = mergeReading({}, reading({ session_uuid: "a", at: "2026-10-23T09:00:00+00:00" }));
    const again = mergeReading(first, reading({ session_uuid: "a", at: "2026-10-23T09:00:00+00:00", age_seconds: 40 }));
    expect(again).toBe(first);
    const stale = mergeReading(first, reading({ session_uuid: "a", at: "2026-10-23T09:00:00+00:00", stale: true }));
    expect(stale).not.toBe(first);
    expect(stale.a.stale).toBe(true);
  });

  it("the limits history dedups by instant, drops samples older than a day and stays sorted", () => {
    const old = reading({ session_uuid: "z", at: new Date(NOW - HISTORY_WINDOW_MS - 1000).toISOString() });
    let h = appendSamples([], [old], NOW);
    expect(h).toHaveLength(0);
    const a = reading({ session_uuid: "a", at: "2026-10-23T09:50:00+00:00" });
    const b = reading({ session_uuid: "b", at: "2026-10-23T09:40:00+00:00" });
    h = appendSamples(h, [a], NOW);
    h = appendSamples(h, [b], NOW);
    h = appendSamples(h, [a], NOW);
    expect(h.map((s) => s.atMs)).toEqual([Date.parse(b.at), Date.parse(a.at)]);
    expect(h[0].five).toBe(62);
    // a reading without limits adds no sample
    const none = reading({ session_uuid: "c", at: "2026-10-23T09:55:00+00:00", rate_limits: { five_hour: { pct: null, resets_at: null }, seven_day: { pct: null, resets_at: null } } });
    expect(appendSamples(h, [none], NOW)).toBe(h);
  });

  it("the account's limits come from whichever session's reading knows them (B370: not the newest file)", () => {
    const by = {
      a: reading({ session_uuid: "a", at: "2026-10-23T09:00:00+00:00", rate_limits: { five_hour: { pct: 10, resets_at: null }, seven_day: { pct: null, resets_at: null } } }),
      b: reading({ session_uuid: "b", at: "2026-10-23T09:30:00+00:00", rate_limits: { five_hour: { pct: null, resets_at: null }, seven_day: { pct: null, resets_at: null } } }),
      c: reading({ session_uuid: "c", at: "2026-10-23T09:20:00+00:00", rate_limits: { five_hour: { pct: 20, resets_at: "2026-10-23T13:00:00+00:00" }, seven_day: { pct: 30, resets_at: null } } }),
    };
    const rl = accountLimits(by, NOW);
    expect(rl).toEqual({
      at: "2026-10-23T09:20:00+00:00",
      age_seconds: 1,
      stale: false,
      five_hour_pct: 20,
      five_hour_resets_at: "2026-10-23T13:00:00+00:00",
      seven_day_pct: 30,
      seven_day_resets_at: null,
      session_uuid: "c",
    });
    expect(accountLimits({}, NOW)).toBeNull();
  });

  it("ingestAll folds a list into both maps", () => {
    useStatuslineFeedStore.getState().ingestAll(
      [reading({ session_uuid: "a", at: "2026-10-23T09:50:00+00:00" }), reading({ session_uuid: "b", at: "2026-10-23T09:55:00+00:00" })],
      NOW,
    );
    const s = useStatuslineFeedStore.getState();
    expect(Object.keys(s.bySession).sort()).toEqual(["a", "b"]);
    expect(s.limitsHistory).toHaveLength(2);
  });

  it("a poll over hundreds of days-old session files leaves the day's history as it is (the once-a-minute freeze)", () => {
    const history = Array.from({ length: 5000 }, (_, i) => ({ atMs: NOW - 6_000_000 + i * 1000, five: 10, seven: 5 }));
    const files = Array.from({ length: 300 }, (_, i) =>
      reading({ session_uuid: `old-${i}`, at: new Date(NOW - HISTORY_WINDOW_MS - 1000 * (i + 1)).toISOString(), stale: true }),
    );
    useStatuslineFeedStore.setState({ bySession: {}, limitsHistory: history });
    const sort = vi.spyOn(Array.prototype, "sort");
    useStatuslineFeedStore.getState().ingestAll(files, NOW);
    const sorts = sort.mock.calls.length;
    sort.mockRestore();
    expect(useStatuslineFeedStore.getState().limitsHistory).toBe(history);
    expect(sorts).toBe(0);
  });

  it("late and new readings of one poll land in order, and what left the window goes", () => {
    const at = (ms: number) => new Date(NOW + ms).toISOString();
    const gone = { atMs: NOW - HISTORY_WINDOW_MS - 1, five: 1, seven: 1 };
    const kept = { atMs: NOW - 60_000, five: 2, seven: 1 };
    const h = appendSamples([gone, kept], [reading({ session_uuid: "a", at: at(-1000) }), reading({ session_uuid: "b", at: at(-90_000) }), reading({ session_uuid: "c", at: at(-60_000) })], NOW);
    expect(h.map((s) => s.atMs - NOW)).toEqual([-90_000, -60_000, -1000]);
    expect(h[1]).toBe(kept);
  });
});
