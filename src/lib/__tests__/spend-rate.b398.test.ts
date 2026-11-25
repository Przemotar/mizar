// B398 Stage 1: the spend rate's arithmetic (lib/spend-rate.ts). Each test names the case it guards.
import { describe, it, expect, vi } from "vitest";
import {
  ALERT_IDLE,
  HOUR_MS,
  HOURS_KEPT_MS,
  MINUTE_MS,
  MINUTES_KEPT_MS,
  addToHours,
  addToMinutes,
  alertStep,
  costStep,
  hourOf,
  localHourOfDay,
  minuteOf,
  paceMultiple,
  ratePerHour,
  rateTone,
  sanitizeHours,
  sparkline,
  spendBySession,
  spreadOverMinutes,
  topSessions,
  usdOfUsage,
  usualPace,
  type HourEntry,
  type MinuteBuckets,
} from "../spend-rate";

const T0 = Date.parse("2026-11-01T10:00:00Z");
const min = (n: number) => T0 + n * MINUTE_MS;
const utcHour = (ms: number) => new Date(ms).getUTCHours();

describe("costStep", () => {
  it("a session's first reading is a baseline, never spend (a resumed session carries its old total)", () => {
    const s = costStep(undefined, { atMs: min(0), usd: 42 });
    expect(s.usd).toBe(0);
    expect(s.mark).toEqual({ atMs: min(0), usd: 42 });
  });
  it("a newer, higher reading spends the difference from the previous reading's time", () => {
    const s = costStep({ atMs: min(0), usd: 1 }, { atMs: min(2), usd: 1.5 });
    expect(s.usd).toBeCloseTo(0.5);
    expect(s.fromMs).toBe(min(0));
  });
  it("a late or repeated reading (the poll re-reading the file) is ignored and keeps the mark", () => {
    const prev = { atMs: min(5), usd: 3 };
    expect(costStep(prev, { atMs: min(5), usd: 3 })).toEqual({ mark: prev, usd: 0, fromMs: min(5), long: false });
    expect(costStep(prev, { atMs: min(4), usd: 2 }).mark).toBe(prev);
  });
  it("a figure under half the mark is a reset: a new baseline, no negative spend", () => {
    const s = costStep({ atMs: min(0), usd: 9 }, { atMs: min(1), usd: 4 });
    expect(s.usd).toBe(0);
    expect(s.mark).toEqual({ atMs: min(1), usd: 4 });
  });
  it("a figure near zero is a reset even from a small mark", () => {
    expect(costStep({ atMs: min(0), usd: 0.08 }, { atMs: min(1), usd: 0.04 }).mark).toEqual({ atMs: min(1), usd: 0.04 });
  });
  it("two shims of one session racing: a slightly lower total with a newer `at` is stale, the mark kept, nothing counted twice", () => {
    const prev = { atMs: min(0), usd: 10 };
    const stale = costStep(prev, { atMs: min(1), usd: 9.8 });
    expect(stale).toMatchObject({ mark: prev, usd: 0 });
    // Taken as a reset, the next reading would have counted 10.2 - 9.8 on top of the 9.8 -> 10 already counted.
    expect(costStep(stale.mark, { atMs: min(2), usd: 10.2 }).usd).toBeCloseTo(0.2);
  });
  it("a step after 40 silent minutes spreads over the whole gap and is marked long (no false spike)", () => {
    const s = costStep({ atMs: min(0), usd: 0 }, { atMs: min(40), usd: 8 });
    expect(s.fromMs).toBe(min(0));
    expect(s.long).toBe(true);
  });
  it("a gap over an hour spreads over its last 60 minutes", () => {
    expect(costStep({ atMs: min(0), usd: 0 }, { atMs: min(90), usd: 3 }).fromMs).toBe(min(30));
  });
  it("a step of 15 minutes or less is alert-eligible", () => {
    expect(costStep({ atMs: min(0), usd: 0 }, { atMs: min(15), usd: 1 }).long).toBe(false);
  });
});

describe("spreadOverMinutes", () => {
  it("splits a step by each minute's share of the span", () => {
    const parts = spreadOverMinutes(3, min(0) + 30_000, min(2) + 30_000);
    expect(parts.map((p) => p.minuteMs)).toEqual([min(0), min(1), min(2)]);
    expect(parts.map((p) => p.usd)).toEqual([0.75, 1.5, 0.75]);
  });
  it("an empty span lands whole in the minute of its end", () => {
    expect(spreadOverMinutes(2, min(3) + 10, min(3) + 10)).toEqual([{ minuteMs: min(3), usd: 2 }]);
  });
  it("no spend, no parts", () => {
    expect(spreadOverMinutes(0, min(0), min(2))).toEqual([]);
  });
});

describe("minute buckets", () => {
  it("add per session and sum per session inside the window", () => {
    let b = addToMinutes({}, "alpha", [{ minuteMs: min(0), usd: 1 }], min(1));
    b = addToMinutes(b, "alpha", [{ minuteMs: min(0), usd: 2 }], min(1));
    b = addToMinutes(b, "beta", [{ minuteMs: min(1), usd: 4 }], min(1));
    expect(b[min(0)]).toEqual({ alpha: 3 });
    expect(spendBySession(b, min(1), 15 * MINUTE_MS)).toEqual({ alpha: 3, beta: 4 });
  });
  it("buckets older than the kept span are dropped, so the store stays bounded", () => {
    const now = min(200);
    const b = addToMinutes({ [min(0)]: { alpha: 1 } }, "beta", [{ minuteMs: now - MINUTES_KEPT_MS, usd: 1 }], now);
    expect(Object.keys(b)).toEqual([]);
  });
  it("a minute in the future (a clock ahead) is not counted in the window", () => {
    const b = { [min(20)]: { alpha: 5 } };
    expect(spendBySession(b, min(10), 15 * MINUTE_MS)).toEqual({});
  });
});

describe("ratePerHour", () => {
  it("is the last 15 minutes' spend scaled to an hour", () => {
    const b: MinuteBuckets = { [min(10)]: { alpha: 0.5 }, [min(14)]: { beta: 0.5 } };
    expect(ratePerHour(b, min(14) + 30_000)).toBeCloseTo(4);
  });
  it("spend older than 15 minutes does not count", () => {
    expect(ratePerHour({ [min(0)]: { alpha: 10 } }, min(20))).toBe(0);
  });
});

describe("sparkline", () => {
  it("is 30 points of 2 minutes, oldest first, the last holding the current minute", () => {
    const now = min(60) + 5_000;
    const b: MinuteBuckets = { [min(60)]: { alpha: 0.1 }, [min(2)]: { beta: 0.2 } };
    const s = sparkline(b, now);
    expect(s).toHaveLength(30);
    expect(s[29]).toBeCloseTo(3); // 0.1 in 2 minutes = $3/h
    expect(s[0]).toBeCloseTo(6); // minute 2 is the oldest step (minutes 1-2)
    expect(s.slice(1, 29).every((v) => v === 0)).toBe(true);
  });
});

describe("topSessions", () => {
  it("names the biggest spenders first with their share, at most the limit", () => {
    const b: MinuteBuckets = { [min(5)]: { alpha: 1, beta: 3 }, [min(6)]: { gamma: 0.5, beta: 0.5 } };
    const top = topSessions(b, min(6), 15 * MINUTE_MS, 2);
    expect(top.map((t) => t.sessionUuid)).toEqual(["beta", "alpha"]);
    expect(top[0]!.share).toBeCloseTo(3.5 / 5);
  });
  it("is empty when nothing was spent", () => {
    expect(topSessions({}, min(0))).toEqual([]);
  });
});

describe("hourly history", () => {
  it("sums minute parts into their hours, and counts each newly active minute once", () => {
    const h = addToHours(
      [{ hourMs: T0 - HOUR_MS, usd: 2, activeMinutes: 10 }],
      [
        { minuteMs: min(1), usd: 1 },
        { minuteMs: min(59), usd: 1 },
        { minuteMs: min(61), usd: 3 },
      ],
      min(61),
      [min(1), min(59), min(61)],
    );
    expect(h).toEqual([
      { hourMs: T0 - HOUR_MS, usd: 2, activeMinutes: 10 },
      { hourMs: T0, usd: 2, activeMinutes: 2 },
      { hourMs: T0 + HOUR_MS, usd: 3, activeMinutes: 1 },
    ]);
  });
  it("an hour never holds more than 60 active minutes", () => {
    const minutes = Array.from({ length: 5 }, (_, i) => min(i));
    expect(addToHours([{ hourMs: T0, usd: 1, activeMinutes: 58 }], [], T0, minutes)[0]!.activeMinutes).toBe(60);
  });
  it("keeps 14 days at most, so localStorage stays bounded", () => {
    const old = { hourMs: hourOf(T0 - HOURS_KEPT_MS), usd: 1, activeMinutes: 9 };
    expect(addToHours([old, { hourMs: T0, usd: 1, activeMinutes: 9 }], [], T0)).toEqual([{ hourMs: T0, usd: 1, activeMinutes: 9 }]);
  });
  it("a stored history read back drops malformed rows (and rows without active minutes) and snaps to hours", () => {
    const raw = [
      { hourMs: T0 + 5, usd: 1, activeMinutes: 7 },
      { hourMs: "x", usd: 1, activeMinutes: 7 },
      null,
      { hourMs: T0, usd: -1, activeMinutes: 7 },
      { hourMs: T0, usd: NaN, activeMinutes: 7 },
      { hourMs: T0, usd: 4 },
    ];
    expect(sanitizeHours(raw, T0)).toEqual([{ hourMs: T0, usd: 1, activeMinutes: 7 }]);
    expect(sanitizeHours("garbage", T0)).toEqual([]);
  });
});

describe("usualPace", () => {
  const day = 24 * HOUR_MS;
  const h = (hourMs: number, usd: number, activeMinutes = 60): HourEntry => ({ hourMs, usd, activeMinutes });
  it("with nothing finished there is no usual pace", () => {
    expect(usualPace([h(T0, 5)], T0 + 10 * MINUTE_MS, utcHour)).toEqual({ usdPerHour: null, basis: "none", n: 0 });
  });
  it("THE CASE: 20 minutes of work per hour at $9/h is a $9/h usual pace, so the same work now reads ~1x", () => {
    const history = [h(T0 - 3 * HOUR_MS, 3, 20), h(T0 - 2 * HOUR_MS, 3, 20), h(T0 - HOUR_MS, 3, 20)];
    const usual = usualPace(history, T0 + MINUTE_MS, utcHour);
    expect(usual.usdPerHour).toBeCloseTo(9);
    // the last 15 minutes at $9/h of work: $2.25 spent
    expect(paceMultiple(2.25 * 4, usual.usdPerHour)).toBeCloseTo(1);
  });
  it("until 3 days of this hour exist: the median of the last 24 h's finished active hours", () => {
    const history = [
      h(T0 - 3 * HOUR_MS, 1),
      h(T0 - 2 * HOUR_MS, 0), // an idle hour is not a pace
      h(T0 - HOUR_MS, 5),
      h(T0 - 30 * HOUR_MS, 100), // older than 24 h
    ];
    expect(usualPace(history, T0 + MINUTE_MS, utcHour)).toEqual({ usdPerHour: 3, basis: "last-24h", n: 2 });
  });
  it("an hour with under 5 active minutes says too little to count", () => {
    expect(usualPace([h(T0 - HOUR_MS, 1, 4)], T0 + MINUTE_MS, utcHour).basis).toBe("none");
  });
  it("with 3 days of this hour of day: their median, whatever the last 24 h say", () => {
    const history = [h(T0 - 3 * day, 2), h(T0 - 2 * day, 4), h(T0 - day, 9), h(T0 - HOUR_MS, 50)];
    expect(usualPace(history, T0 + 20 * MINUTE_MS, utcHour)).toEqual({ usdPerHour: 4, basis: "hour-of-day", n: 3 });
  });
  it("the current, unfinished hour never counts", () => {
    expect(usualPace([h(T0 - HOUR_MS, 2), h(T0, 0.01)], T0 + 59 * MINUTE_MS, utcHour).usdPerHour).toBe(2);
  });
  it("in a half-hour time zone the current bucket's label matches the stored buckets' (no off-by-one)", () => {
    // UTC+5:30: the bucket starting 10:00 UTC is labelled 15 (15:30 local); at 10:45 UTC it is 16:15
    // local, so labelling NOW rather than its bucket found no same-hour days.
    const plus530 = (ms: number) => new Date(ms + 5.5 * HOUR_MS).getUTCHours();
    const history = [h(T0 - 3 * day, 2), h(T0 - 2 * day, 4), h(T0 - day, 9), h(T0 - HOUR_MS, 50)];
    expect(usualPace(history, T0 + 45 * MINUTE_MS, plus530)).toMatchObject({ usdPerHour: 4, basis: "hour-of-day" });
  });
  it("the default local labelling, under a mocked half-hour offset, also matches its own buckets", () => {
    const spy = vi.spyOn(Date.prototype, "getHours").mockImplementation(function (this: Date) {
      return new Date(this.getTime() + 5.5 * HOUR_MS).getUTCHours();
    });
    try {
      expect(localHourOfDay(T0 + 45 * MINUTE_MS)).toBe(16);
      const history = [h(T0 - 3 * day, 2), h(T0 - 2 * day, 4), h(T0 - day, 9)];
      expect(usualPace(history, T0 + 45 * MINUTE_MS)).toMatchObject({ usdPerHour: 4, basis: "hour-of-day" });
    } finally {
      spy.mockRestore();
    }
  });
});

describe("paceMultiple and rateTone", () => {
  it("is the rate over the usual pace; null without one", () => {
    expect(paceMultiple(6, 2)).toBe(3);
    expect(paceMultiple(6, null)).toBeNull();
  });
  it("a near-zero usual pace is floored, so one quiet hour does not read as 400x", () => {
    expect(paceMultiple(2, 0.01)).toBe(4);
  });
  it("muted below 2x, amber from 2x, red from 3x, muted without a multiple", () => {
    expect(rateTone(1.9)).toBe("muted");
    expect(rateTone(2)).toBe("amber");
    expect(rateTone(3)).toBe("red");
    expect(rateTone(null)).toBe("muted");
  });
});

describe("alertStep", () => {
  const run = (steps: Array<[number | null, number]>) => {
    let s = ALERT_IDLE;
    const fires: number[] = [];
    for (const [m, at] of steps) {
      const r = alertStep(s, m, at);
      s = r.state;
      if (r.fire) fires.push(at);
    }
    return { fires, state: s };
  };
  it("fires once the rate has held at 3x or more for 5 minutes, not before", () => {
    expect(run([[3.2, min(0)], [3.5, min(4)], [3.4, min(5)], [3.6, min(6)]]).fires).toEqual([min(5)]);
  });
  it("a dip below 3x restarts the hold", () => {
    expect(run([[3.2, min(0)], [2.5, min(3)], [3.2, min(4)], [3.2, min(8)], [3.2, min(9)]]).fires).toEqual([min(9)]);
  });
  it("one alert per episode: wavering between 2x and 3x does not fire again", () => {
    const r = run([[3.2, min(0)], [3.2, min(5)], [2.5, min(6)], [3.2, min(7)], [3.2, min(13)]]);
    expect(r.fires).toEqual([min(5)]);
  });
  it("below 2x the episode ends and a new one can fire", () => {
    const r = run([[3.2, min(0)], [3.2, min(5)], [1.5, min(6)], [3.2, min(7)], [3.2, min(12)]]);
    expect(r.fires).toEqual([min(5), min(12)]);
  });
  it("no usual pace yet (null) holds nothing", () => {
    expect(run([[3.2, min(0)], [null, min(3)], [3.2, min(4)], [3.2, min(6)]]).fires).toEqual([]);
  });
});

describe("usdOfUsage", () => {
  it("prices a call at the manifest's tier: input, 5-minute and 1-hour cache writes, reads, output", () => {
    // claude-opus-5-5: tier_4_20_cache_read_0_20
    const usd = usdOfUsage(
      { input_tokens: 1_000_000, cache_creation_tokens: 2_000_000, cache_creation_1h: 1_000_000, cache_read_tokens: 1_000_000, output_tokens: 1_000_000 },
      "claude-opus-5-5",
    );
    expect(usd).toBeCloseTo(4 + 4 * 1.25 + 4 * 2 + 0.2 + 20);
  });
  it("above the long-prompt line the long rate applies, its own cache read included", () => {
    // claude-haiku-5-5: 0.1 / 0.5 below 100K, 0.5 / 2.5 (read 0.05) above
    const usd = usdOfUsage({ input_tokens: 100_000, cache_read_tokens: 100_000, output_tokens: 1_000_000 }, "claude-haiku-5-5");
    expect(usd).toBeCloseTo(0.1 * 0.5 + 0.1 * 0.05 + 2.5);
  });
  it("a model the manifest does not describe falls back to its family price and 0.1x reads", () => {
    const usd = usdOfUsage({ input_tokens: 1_000_000, cache_read_tokens: 1_000_000 }, "claude-opus-99-mock");
    expect(usd).toBeCloseTo(5 + 0.5);
  });
});

describe("minuteOf / hourOf", () => {
  it("floor to the minute and the hour", () => {
    expect(minuteOf(min(3) + 59_999)).toBe(min(3));
    expect(hourOf(T0 + 59 * MINUTE_MS)).toBe(T0);
  });
});
