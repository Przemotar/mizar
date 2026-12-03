// B453 + B434 (the maintainer's pick A, docs/redesign/b453/mockups.html): the rate card per agent, the reference
// pace from Settings, and the one forecast sentence.
import { describe, it, expect } from "vitest";
import type { SpendSnapshot } from "@/stores/spendRateStore";
import { agentGroups, cardRows, drawRate } from "@/lib/spend-rate-view";
import { withTabNames, sessionTabs } from "@/lib/spend-rate-driver";
import { invalidFields, parseFigure, parseReference, referenceLine, referencePerHour, referenceTone, shownReference } from "@/lib/spend-reference";
import { fiveHourCardFoot } from "@/lib/app-quota";
import { fiveHourForecast, weekForecast, weekHours } from "@/lib/rate-forecast";
import type { FiveHourPace } from "@/lib/limits-pace";

const SNAP = (top: SpendSnapshot["top"], ratePerH = 30): SpendSnapshot => ({
  ratePerH,
  spark: new Array(30).fill(ratePerH),
  usual: { usdPerHour: 29, basis: "hour-of-day", n: 5 },
  multiple: ratePerH / 29,
  alertMultiple: ratePerH / 29,
  tone: "muted",
  top,
});

const HIS = { weeklyUsd: 2000, days: 7, hoursPerDay: 8 };

describe("per-agent rows", () => {
  const top: SpendSnapshot["top"] = [
    { sessionUuid: "s1", usd: 4, share: 0.4, name: "work", model: "Opus 5.5", agentId: "alpha", agentName: "alpha" },
    { sessionUuid: "s2", usd: 3, share: 0.3, name: "beta work", model: "Opus 5.5", subagents: 6, agentId: "beta", agentName: "beta" },
    { sessionUuid: "s3", usd: 1, share: 0.1, name: "other", model: "Haiku 5.5", subagents: 1, agentId: "alpha", agentName: "alpha" },
    { sessionUuid: "s4", usd: 1.5, share: 0.15, name: "delta", project: "delta", model: "Opus 5.5", outside: true },
    { sessionUuid: "abcdef0123", usd: 0.5, share: 0.05, name: null, model: null },
  ];

  it("groups a pane's sessions by agent, an outside one by its folder; each row is share x total, the rows sum to the total", () => {
    const g = agentGroups(SNAP(top));
    expect(g.map((x) => [x.name, x.sessions, x.subagents, x.outside, x.model])).toEqual([
      ["alpha", 2, 1, false, "Opus 5.5"],
      ["beta", 1, 6, false, "Opus 5.5"],
      ["delta", 1, 0, true, "Opus 5.5"],
      ["abcdef01", 1, 0, false, null],
    ]);
    expect(g[0]!.usdPerH).toBeCloseTo(15);
    expect(g.reduce((a, x) => a + x.usdPerH, 0)).toBeCloseTo(30);
    expect(agentGroups(null)).toEqual([]);
  });

  it("draws outside, subagents, sessions and the model muted; past five rows the last sums the rest", () => {
    const rows = cardRows(SNAP(top));
    expect(rows.map((r) => [r.name, r.meta, r.usd, r.dot])).toEqual([
      ["alpha", "1 subagent · 2 sessions · Opus 5.5", "$15.0/h", "agent"],
      // B651: a group of one session says that session's own name
      ["beta", '6 subagents · "beta work" · Opus 5.5', "$9.0/h", "agent"],
      ["delta", "outside · Opus 5.5", "$4.5/h", "outside"],
      ["abcdef01", "", "$1.5/h", "none"],
    ]);
    const many = Array.from({ length: 7 }, (_, i) => ({ sessionUuid: `x${i}`, usd: 1, share: 1 / 7, name: `p${i}`, model: null, agentId: `p${i}`, agentName: `p${i}` }));
    const r = cardRows(SNAP(many, 7));
    expect(r).toHaveLength(5);
    expect(r[4]).toMatchObject({ name: "3 more", usd: "$3.0/h" });
  });

  it("the drawn view carries the total and the rate at the drawn precision", () => {
    const d = drawRate({ snap: SNAP(top, 36.04), known: true });
    expect(d.total).toBe("$36.0/h");
    expect(d.ratePerH).toBe(36);
    expect(drawRate({ snap: SNAP(top), known: false })).toMatchObject({ card: [], total: "", ratePerH: null });
  });

  it("the driver joins each pane's agent; a session no pane shows and no reading named is outside", () => {
    const tabs = sessionTabs(
      [
        { tabId: "t1", agentId: "alpha", label: "alpha", session: { session_id: "s1" } },
        { tabId: "t2", agentId: "beta", label: "beta", session: { session_id: "s2" } },
      ],
      {},
      { alpha: "Alpha project" },
    );
    expect(tabs.agents).toEqual({ s1: { id: "alpha", name: "Alpha project" }, s2: { id: "beta", name: "beta" } });
    const snap = SNAP([
      { sessionUuid: "s1", usd: 1, share: 0.5, name: "a title", model: null },
      { sessionUuid: "o1", usd: 1, share: 0.3, name: null, model: null, project: "delta" },
      { sessionUuid: "r1", usd: 1, share: 0.2, name: "closed pane", model: null, project: "gamma" },
    ]);
    const out = withTabNames(snap, tabs.labels, tabs.agents).top;
    expect(out[0]).toMatchObject({ agentId: "alpha", agentName: "Alpha project", name: "a title" });
    expect(out[0]!.outside).toBeUndefined();
    expect(out[1]).toMatchObject({ name: "delta", outside: true });
    expect(out[2]!.outside).toBeUndefined();
  });
});

describe("the reference", () => {
  it("his figures: $2000 over 7 days x 8 h = ~$36/h; nothing stored = no reference", () => {
    expect(referencePerHour(HIS)).toBeCloseTo(35.71, 2);
    expect(referencePerHour(null)).toBeNull();
    expect(parseReference(HIS)).toEqual(HIS);
    expect(parseReference({ weeklyUsd: 0, days: 7, hoursPerDay: 8 })).toBeNull();
    expect(parseReference({ weeklyUsd: 100, days: 8, hoursPerDay: 8 })).toBeNull();
    expect(parseReference("2000")).toBeNull();
  });

  it("the multiple, how far above or below, and the scale (twice the reference, the tick mid-way)", () => {
    const ref = referencePerHour(HIS)!;
    expect(referenceLine(85, ref)).toMatchObject({ above: true, fillPct: 100 });
    expect(referenceLine(85, ref).multiple).toBeCloseTo(2.38, 2);
    expect(referenceLine(85, ref).diffUsd).toBeCloseTo(49.29, 2);
    const low = referenceLine(18, ref);
    expect(low.above).toBe(false);
    expect(low.fillPct).toBeCloseTo(25.2, 1);
  });
});

describe("the Settings field and the printed reference", () => {
  it("figures typed with a comma decimal count; anything else is marked, empty dollars is no reference", () => {
    expect(parseFigure("2000,5")).toBe(2000.5);
    expect(parseFigure(" 36 ")).toBe(36);
    expect(parseFigure("2k")).toBeNaN();
    expect(parseFigure("")).toBeNaN();
    expect(invalidFields("", "7", "8")).toEqual({ usd: false, days: false, hours: false });
    expect(invalidFields("0", "7", "8").usd).toBe(true);
    expect(invalidFields("2000,5", "0", "25")).toEqual({ usd: false, days: true, hours: true });
  });

  it("the reference as printed (whole dollars from $10/h) and its own tone: amber from 2x, red from 3x", () => {
    expect(shownReference(35.71)).toBe(36);
    expect(shownReference(4.26)).toBe(4.3);
    expect(referenceLine(85, 36).diffUsd).toBe(49);
    expect(referenceTone(0.5)).toBeNull();
    expect(referenceTone(2.4)).toBe("amber");
    expect(referenceTone(3)).toBe("red");
  });

  it("the 5h card's foot: why there is no figure, a disagreement, a stale reading's note; else nothing", () => {
    expect(fiveHourCardFoot({ pct: 40, title: "40% of the 5-hour window used." }, null)).toBeNull();
    expect(fiveHourCardFoot({ pct: null, title: "No figure to show. The usage API has not answered yet." }, null)).toBe("No figure to show. The usage API has not answered yet.");
    expect(fiveHourCardFoot({ pct: 40, title: "40% used. The usage API says 52% for this window - the two sources disagree." }, "Read 23m ago - x.")).toMatch(/disagree\. Read 23m ago/);
    expect(fiveHourCardFoot({ pct: 40, title: "40% used." }, "Read 23m ago - x.")).toBe("Read 23m ago - x.");
  });
});

describe("the forecast", () => {
  const NOW = Date.parse("2026-11-02T13:25:00Z");
  const RESET = new Date(NOW + 4.1 * 24 * 3600000).toISOString();

  it("hours of work left: the money the week has left over the rate, against the working hours to the reset", () => {
    const w = weekHours({ sevenPct: 38, resetsAtMs: Date.parse(RESET), ratePerH: 85, ref: HIS, nowMs: NOW });
    expect(w.hoursLeft).toBeCloseTo((2000 * 0.62) / 85, 5);
    expect(w.workHoursToReset).toBeCloseTo(4.1 * 8, 5);
    const five = weekHours({ sevenPct: 38, resetsAtMs: Date.parse(RESET), ratePerH: 85, ref: { ...HIS, days: 5 }, nowMs: NOW });
    expect(five.workHoursToReset).toBeCloseTo((4.1 * 5 * 8) / 7, 5);
    expect(weekHours({ sevenPct: 38, resetsAtMs: Date.parse(RESET), ratePerH: 0, ref: HIS, nowMs: NOW }).hoursLeft).toBe(Infinity);
  });

  it("the week's sentence: the limit after ~N h of work, or the week lasting; no reference = the gauge's own projection", () => {
    const base = { sevenPct: 38, resetsAt: RESET, projectedPct: 71, nowMs: NOW };
    expect(weekForecast({ ...base, ratePerH: 85, ref: HIS })).toEqual({ text: "At this pace the 7d limit comes after ~15 h of work (~2 working days).", tone: "amber" });
    expect(weekForecast({ ...base, sevenPct: 95, ratePerH: 85, ref: HIS })).toEqual({ text: "At this pace the 7d limit comes after ~1 h of work (~1 working day).", tone: "red" });
    expect(weekForecast({ ...base, ratePerH: 30, ref: HIS })?.text).toMatch(/^At this pace the week lasts to the reset \(\w{3} \d\d:\d\d\)\.$/);
    expect(weekForecast({ ...base, ratePerH: 30, ref: HIS })?.tone).toBe("");
    expect(weekForecast({ ...base, sevenPct: 100, ratePerH: 30, ref: HIS })).toEqual({ text: "The 7-day limit is reached.", tone: "red" });
    expect(weekForecast({ ...base, ratePerH: 85, ref: null })).toEqual({ text: "At this pace the week ends at ~71%.", tone: "" });
    expect(weekForecast({ ...base, projectedPct: null, ratePerH: 85, ref: null })).toBeNull();
    // a reset already past: no "lasts to the reset (Mon 10:00)" in the past, no stale projection
    const past = new Date(NOW - 3600000).toISOString();
    expect(weekForecast({ ...base, resetsAt: past, ratePerH: 30, ref: HIS })).toBeNull();
    expect(weekForecast({ ...base, resetsAt: past, ratePerH: 30, ref: null })).toBeNull();
  });

  it("the 5-hour sentence: when the limit hits (amber; red within 30 min), or the window lasting to its reset", () => {
    const at = (h: number, m: number) => new Date(2026, 10, 2, h, m).getTime();
    const pace = (over: Partial<FiveHourPace>): FiveHourPace => ({ pctPerHour: 20, hitsAtMs: at(14, 40), resetsAtMs: at(16, 0), beforeReset: true, minutesToHit: 75, samples: 8, ...over });
    const now = at(13, 25);
    expect(fiveHourForecast(pace({}), now)).toEqual({ text: "At this pace the 5-hour limit hits at 14:40 (resets 16:00).", tone: "amber" });
    expect(fiveHourForecast(pace({ minutesToHit: 27 }), now)?.tone).toBe("red");
    expect(fiveHourForecast(pace({ beforeReset: false, hitsAtMs: null, minutesToHit: null }), now)).toEqual({ text: "At this pace the 5-hour window lasts to its reset (16:00).", tone: "" });
    expect(fiveHourForecast(null, now)).toBeNull();
    // the window it was fitted on has reset: nothing to say
    expect(fiveHourForecast(pace({ beforeReset: false, hitsAtMs: null, minutesToHit: null }), at(16, 5))).toBeNull();
  });
});
