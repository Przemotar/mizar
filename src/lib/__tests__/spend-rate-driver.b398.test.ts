// @vitest-environment jsdom
//
// B398 Stage 2 + 3: the spend-rate driver - the beat (once at start, every 30 s, 1 s after new
// spend, never twice for a burst), the subagent counts handed to the store before each run, the tab
// labels joined where a reading named no session, and a fired alert handed on exactly once.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { ALERT_IDLE, HOUR_MS, MINUTE_MS } from "@/lib/spend-rate";
import { useSpendRateStore, type SpendAlert, type SpendSnapshot } from "@/stores/spendRateStore";
import {
  SPEND_EVAL_AFTER_INGEST_MS,
  SPEND_EVAL_EVERY_MS,
  sessionTabs,
  startSpendRateDriver,
  withTabNames,
  type SessionTabs,
  type SpendDriverDeps,
} from "../spend-rate-driver";
import type { StatuslineReading } from "@/lib/ipc/statusline-feed";

const SNAP = (top: SpendSnapshot["top"] = []): SpendSnapshot => ({
  ratePerH: 4,
  spark: new Array(30).fill(4),
  usual: { usdPerHour: 4, basis: "last-24h", n: 10 },
  multiple: 1,
  alertMultiple: 1,
  tone: "muted",
  top,
});

const NO_TABS: SessionTabs = { labels: {}, tabIds: {}, subagents: {}, agents: {} };

/** A hand-run clock: intervals and timeouts fire only when the test says so. */
function fakeTimers() {
  let t = 0;
  let nextId = 1;
  const intervals = new Map<number, { fn: () => void; ms: number; at: number }>();
  const timeouts = new Map<number, { fn: () => void; at: number }>();
  return {
    now: () => t,
    setInterval: (fn: () => void, ms: number) => {
      const id = nextId++;
      intervals.set(id, { fn, ms, at: t + ms });
      return id;
    },
    clearInterval: (id: unknown) => void intervals.delete(id as number),
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextId++;
      timeouts.set(id, { fn, at: t + ms });
      return id;
    },
    clearTimeout: (id: unknown) => void timeouts.delete(id as number),
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        const due = [
          ...[...intervals.entries()].map(([id, x]) => ({ id, at: x.at, kind: "i" as const })),
          ...[...timeouts.entries()].map(([id, x]) => ({ id, at: x.at, kind: "t" as const })),
        ]
          .filter((d) => d.at <= end)
          .sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        t = due.at;
        if (due.kind === "i") {
          const x = intervals.get(due.id)!;
          x.at += x.ms;
          x.fn();
        } else {
          const x = timeouts.get(due.id)!;
          timeouts.delete(due.id);
          x.fn();
        }
      }
      t = end;
    },
    pending: () => intervals.size + timeouts.size,
  };
}

function deps(over: Partial<SpendDriverDeps> = {}) {
  const clock = fakeTimers();
  let spendCb: (() => void) | null = null;
  const d: SpendDriverDeps & { calls: string[] } = {
    calls: [],
    evaluate: vi.fn(() => SNAP()),
    noteSubagents: vi.fn(),
    lastAlert: () => null,
    sessions: () => NO_TABS,
    onSnapshot: vi.fn(),
    onAlert: vi.fn(),
    onSpend: (cb) => {
      spendCb = cb;
      return () => {
        spendCb = null;
      };
    },
    ...clock,
    ...over,
  };
  return { d, clock, spend: () => spendCb?.() };
}

describe("sessionTabs / withTabNames", () => {
  it("joins tabs by session uuid, counts background subagents, and skips terminal tiles", () => {
    const tabs = [
      { tabId: "t1", label: "alpha", session: { session_id: "u1" } },
      { tabId: "t2", label: "beta", sessionTitle: "beta work", session: { session_id: "u2" } },
      { tabId: "t3", label: "term", kind: "terminal" as const, session: { session_id: "u1" } },
      { tabId: "t4", label: "spawning", session: null },
    ];
    const byTab = { t2: { lastActivityTs: 0, lastEndTurnTs: 0, lastUserInputTs: 0, backgroundAgents: 6 } };
    expect(sessionTabs(tabs, byTab)).toEqual({
      labels: { u1: "alpha", u2: "beta work" },
      tabIds: { u1: "t1", u2: "t2" },
      subagents: { u1: 0, u2: 6 },
      agents: {},
    });
  });

  it("names a session by its tab only where the reading gave no name", () => {
    const snap = SNAP([
      { sessionUuid: "u1", usd: 2, share: 0.6, name: null, model: "Opus 5.5" },
      { sessionUuid: "u2", usd: 1, share: 0.4, name: "named", model: null },
    ]);
    const out = withTabNames(snap, { u1: "alpha", u2: "beta" });
    expect(out.top.map((t) => t.name)).toEqual(["alpha", "named"]);
    // nothing to join: the same object (no re-render key churn)
    expect(withTabNames(snap, {})).toBe(snap);
  });
});

describe("startSpendRateDriver", () => {
  it("evaluates once at start, then every 30 s; stop clears everything", () => {
    const { d, clock } = deps();
    const stop = startSpendRateDriver(d);
    expect(d.evaluate).toHaveBeenCalledTimes(1);
    clock.advance(SPEND_EVAL_EVERY_MS - 1);
    expect(d.evaluate).toHaveBeenCalledTimes(1);
    clock.advance(1);
    expect(d.evaluate).toHaveBeenCalledTimes(2);
    clock.advance(SPEND_EVAL_EVERY_MS * 2);
    expect(d.evaluate).toHaveBeenCalledTimes(4);
    stop();
    expect(clock.pending()).toBe(0);
    clock.advance(SPEND_EVAL_EVERY_MS * 3);
    expect(d.evaluate).toHaveBeenCalledTimes(4);
  });

  it("new spend is drawn 1 s after it lands, once for a burst", () => {
    const { d, clock, spend } = deps();
    startSpendRateDriver(d);
    spend();
    spend();
    spend();
    clock.advance(SPEND_EVAL_AFTER_INGEST_MS - 1);
    expect(d.evaluate).toHaveBeenCalledTimes(1);
    clock.advance(1);
    expect(d.evaluate).toHaveBeenCalledTimes(2);
    spend();
    clock.advance(SPEND_EVAL_AFTER_INGEST_MS);
    expect(d.evaluate).toHaveBeenCalledTimes(3);
  });

  it("hands each tab's background subagents to the store before evaluating", () => {
    const order: string[] = [];
    const { d } = deps({
      sessions: () => ({ labels: { u1: "alpha" }, tabIds: { u1: "t1" }, subagents: { u1: 6 }, agents: {} }),
      noteSubagents: vi.fn((u: string, n: number) => void order.push(`note ${u} ${n}`)),
      evaluate: vi.fn(() => {
        order.push("evaluate");
        return SNAP();
      }),
    });
    startSpendRateDriver(d);
    expect(order).toEqual(["note u1 6", "evaluate"]);
  });

  it("hands a fired alert on once, named by its tab, with the tab to raise", () => {
    let last: SpendAlert | null = null;
    const fired: SpendAlert = { atMs: 1, sessionUuid: "u2", multiple: 3.4, name: null, model: "Opus 5.5", subagents: 6 };
    const { d, clock } = deps({
      lastAlert: () => last,
      sessions: () => ({ labels: { u2: "beta" }, tabIds: { u2: "t2" }, subagents: { u2: 6 }, agents: {} }),
      evaluate: vi.fn(() => {
        if (clock.now() >= SPEND_EVAL_EVERY_MS) last = fired;
        return SNAP();
      }),
    });
    startSpendRateDriver(d);
    expect(d.onAlert).not.toHaveBeenCalled();
    clock.advance(SPEND_EVAL_EVERY_MS);
    expect(d.onAlert).toHaveBeenCalledTimes(1);
    expect(d.onAlert).toHaveBeenCalledWith({ ...fired, name: "beta" }, "t2");
    clock.advance(SPEND_EVAL_EVERY_MS * 4);
    expect(d.onAlert).toHaveBeenCalledTimes(1);
  });

  it("an alert that fired before the driver started is not said again", () => {
    const old: SpendAlert = { atMs: 1, sessionUuid: null, multiple: 4 };
    const { d, clock } = deps({ lastAlert: () => old });
    startSpendRateDriver(d);
    clock.advance(SPEND_EVAL_EVERY_MS * 2);
    expect(d.onAlert).not.toHaveBeenCalled();
  });
});

describe("the driver on the real store: one alert per episode", () => {
  const T0 = Date.parse("2026-11-01T10:00:00Z");
  const reading = (uuid: string, atMs: number, cost: number): StatuslineReading =>
    ({
      session_uuid: uuid,
      at: new Date(atMs).toISOString(),
      stale: false,
      cost_usd: cost,
      session_name: null,
      model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
    }) as unknown as StatuslineReading;

  beforeEach(() => {
    window.localStorage.clear();
    // a usual pace of $1/h: 24 finished hours, $1 each over 60 active minutes
    const hours = Array.from({ length: 24 }, (_, i) => ({ hourMs: T0 - (i + 1) * HOUR_MS, usd: 1, activeMinutes: 60 }));
    useSpendRateStore.setState({ marks: {}, usageSeen: {}, minutes: {}, longSteps: {}, hours, info: {}, alert: ALERT_IDLE, lastAlert: null, saved: { atMs: 0, hourMs: 0 } });
  });

  it("a session spending ~6x for 12 minutes fires once, naming its tab and subagents", () => {
    const store = useSpendRateStore;
    const clock = fakeTimers();
    clock.advance(T0);
    const onAlert = vi.fn();
    const stop = startSpendRateDriver({
      evaluate: (n) => store.getState().evaluate(n),
      noteSubagents: (u, n) => store.getState().noteSubagents(u, n),
      lastAlert: () => store.getState().lastAlert,
      sessions: () => ({ labels: { "u-beta": "beta" }, tabIds: { "u-beta": "t-beta" }, subagents: { "u-beta": 6 }, agents: {} }),
      onSnapshot: () => {},
      onAlert,
      onSpend: (cb) => store.subscribe((s, p) => {
        if (s.minutes !== p.minutes) cb();
      }),
      ...clock,
    });
    let cost = 10;
    store.getState().ingestReadings([reading("u-beta", clock.now(), cost)], clock.now());
    for (let m = 1; m <= 12; m++) {
      clock.advance(MINUTE_MS);
      cost += 0.1; // $6/h
      store.getState().ingestReadings([reading("u-beta", clock.now(), cost)], clock.now());
    }
    clock.advance(SPEND_EVAL_EVERY_MS * 4);
    stop();
    expect(onAlert).toHaveBeenCalledTimes(1);
    const [alert, tabId] = onAlert.mock.calls[0]!;
    expect(tabId).toBe("t-beta");
    expect(alert).toMatchObject({ sessionUuid: "u-beta", name: "beta", model: "Opus 5.5", subagents: 6 });
    expect(alert.multiple).toBeGreaterThanOrEqual(3);
  });
});
